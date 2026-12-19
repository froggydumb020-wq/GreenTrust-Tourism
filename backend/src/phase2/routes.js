import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Hotel, Document, ExtractedData, Claim, ScoreSnapshot, AuditorReview, Credential } from '../models.js';
import { requireAuth, requireAuditor, isAuditor, accountType, sanitizeHotel } from '../auth.js';
import { config } from '../config.js';
import { analyseDocuments, canonicalHash, slugify, CLAIM_STATUS_LABELS, SCORING_VERSION } from './scoring.js';
import { createChainAdapter } from './chain.js';

const chain = createChainAdapter(config);
const id = (prefix) => `${prefix}-${crypto.randomBytes(6).toString('hex')}`;

function canAccessHotel(req, hotelId) {
  return isAuditor(req.hotel) || req.hotel._id.toString() === String(hotelId);
}

async function loadHotelDocuments(hotelId) {
  const documents = await Document.find({ hotel: hotelId, status: 'PROCESSED' }).sort({ uploaded_at: -1 }).lean();
  const enriched = [];
  for (const document of documents) {
    const extracted = await ExtractedData.findOne({ document: document._id }).sort({ processed_at: -1 }).lean();
    enriched.push({
      ...document,
      extracted_text: extracted?.extracted_text || '',
      structured_data: extracted?.structured_data || {},
      metadata: extracted?.metadata || {},
      confidence: extracted?.confidence,
    });
  }
  const ownHashes = new Set(documents.map((d) => d.document_hash).filter(Boolean));
  let otherHotelDocumentHashes = new Set();
  if (ownHashes.size) {
    const others = await Document.find({ hotel: { $ne: hotelId }, document_hash: { $in: [...ownHashes] } }).select('document_hash').lean();
    otherHotelDocumentHashes = new Set(others.map((d) => d.document_hash));
  }
  return { documents: enriched, otherHotelDocumentHashes };
}

async function runAnalysis(hotel) {
  const existingClaims = await Claim.find({ hotel: hotel._id }).lean();
  const auditorDecisions = {};
  for (const claim of existingClaims) {
    if (claim.auditor_decision) auditorDecisions[claim.claim_key] = claim.auditor_decision;
  }
  const { documents, otherHotelDocumentHashes } = await loadHotelDocuments(hotel._id);
  const result = analyseDocuments({ hotel, documents, otherHotelDocumentHashes, auditorDecisions });

  const seenKeys = new Set();
  const savedClaims = [];
  for (const claim of result.claims) {
    seenKeys.add(claim.claim_key);
    const saved = await Claim.findOneAndUpdate(
      { hotel: hotel._id, claim_key: claim.claim_key },
      {
        $set: { ...claim, hotel: hotel._id, active: true, scoring_version: SCORING_VERSION },
        $setOnInsert: { claim_id: id('claim') },
      },
      { upsert: true, new: true },
    );
    savedClaims.push(saved);
  }
  await Claim.updateMany(
    { hotel: hotel._id, claim_key: { $nin: [...seenKeys] } },
    { $set: { active: false } },
  );

  const snapshot = await ScoreSnapshot.create({
    snapshot_id: id('score'),
    hotel: hotel._id,
    ...result.score,
    flags: result.flags,
    cross_document_checks: result.cross_document_checks || [],
    analysed_at: new Date(result.analysed_at),
  });
  return { claims: savedClaims, flags: result.flags, cross_document_checks: result.cross_document_checks || [], mismatches: result.cross_document_checks || [], score: snapshot };
}

function publicClaim(claim) {
  return {
    label: claim.label,
    category: claim.category,
    category_label: claim.category_label,
    status: claim.status,
    status_label: CLAIM_STATUS_LABELS[claim.status] || claim.status,
    plain_language: plainLanguage(claim),
  };
}

function plainLanguage(claim) {
  if (claim.cross_document_mismatch && !claim.auditor_reviewed && claim.status !== 'VERIFIED') {
    return `${claim.label}: documents do not fully agree yet, so this needs auditor checking.`;
  }
  switch (claim.status) {
    case 'VERIFIED': return `${claim.label}: checked against supporting evidence.`;
    case 'SELF_DECLARED': return `${claim.label}: stated by the hotel; independent proof is limited.`;
    case 'EXPIRED': return `${claim.label}: evidence is old or expired and needs renewal.`;
    case 'CONTRADICTED': return `${claim.label}: evidence did not pass auditor review.`;
    default: return `${claim.label}: not enough evidence yet.`;
  }
}

async function publicProfile(credential) {
  const hotel = await Hotel.findById(credential.hotel).lean();
  if (!hotel) return null;
  const claims = await Claim.find({ hotel: hotel._id, active: true }).sort({ category: 1, label: 1 }).lean();
  const status = credential.status === 'active' && credential.expires_at < new Date() ? 'expired' : credential.status;
  return {
    hotel: {
      name: hotel.hotel_name,
      type: hotel.hotel_type || null,
      location: [hotel.city, hotel.state, hotel.country].filter(Boolean).join(', ') || hotel.location || null,
      public_slug: credential.public_slug,
    },
    credential: {
      credential_id: credential.credential_id,
      level: credential.level,
      status,
      performance_score: credential.performance_score,
      trust_score: credential.trust_score,
      coverage_percent: credential.coverage_percent,
      green_trust_index: credential.green_trust_index,
      credential_hash: credential.credential_hash,
      scoring_version: credential.scoring_version,
      issued_at: credential.issued_at,
      expires_at: credential.expires_at,
      last_verified_at: credential.issued_at,
      chain_mode: credential.chain?.mode || 'local-mock',
      tx_hash: credential.chain?.tx_hash || null,
    },
    claims: claims.map(publicClaim),
    disclaimer: 'GreenTrust is an evidence-based trust profile, not an official GSTC or government certification.',
  };
}

export function registerPhase2Routes(app) {
  // Analyse processed documents -> claims + flags + score snapshot.
  app.post('/api/hotels/:hotelId/analyse', requireAuth, async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.hotelId)) return res.status(400).json({ error: 'Invalid hotel id' });
      if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'You can only analyse your own hotel' });
      const hotel = await Hotel.findById(req.params.hotelId);
      if (!hotel) return res.status(404).json({ error: 'Hotel not found' });
      if (accountType(hotel) !== 'hotel') return res.status(400).json({ error: 'Auditor accounts do not have hotel sustainability scores' });
      const result = await runAnalysis(hotel);
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get('/api/hotels/:hotelId/claims', requireAuth, async (req, res) => {
    try {
      if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'Forbidden' });
      const claims = await Claim.find({ hotel: req.params.hotelId, active: true }).sort({ category: 1, label: 1 });
      res.json({ claims });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/hotels/:hotelId/score', requireAuth, async (req, res) => {
    try {
      if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'Forbidden' });
      const score = await ScoreSnapshot.findOne({ hotel: req.params.hotelId }).sort({ analysed_at: -1, created_at: -1 });
      const credential = await Credential.findOne({ hotel: req.params.hotelId }).sort({ issued_at: -1 });
      res.json({ score, credential });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  // Auditor workspace: list hotel accounts only, with latest score and
  // credential, so an auditor can select a hotel and issue its credential
  // without signing in as that hotel.
  app.get('/api/auditor/hotels', requireAuth, requireAuditor, async (_req, res) => {
    try {
      const hotels = await Hotel.find({
        $or: [{ account_type: 'hotel' }, { account_type: { $exists: false } }],
        role: { $nin: ['auditor', 'admin'] },
      }).sort({ hotel_name: 1 });
      const rows = [];
      for (const hotel of hotels) {
        const [score, credential, pendingClaims, totalClaims] = await Promise.all([
          ScoreSnapshot.findOne({ hotel: hotel._id }).sort({ analysed_at: -1, created_at: -1 }),
          Credential.findOne({ hotel: hotel._id }).sort({ issued_at: -1 }),
          Claim.countDocuments({
            hotel: hotel._id,
            active: true,
            auditor_reviewed: { $ne: true },
            $or: [
              { status: { $ne: 'VERIFIED' } },
              { flags: { $exists: true, $ne: [] } },
              { ai_routing: 'auditor_review' },
              { ai_confidence: { $lt: 0.5 } },
            ],
          }),
          Claim.countDocuments({ hotel: hotel._id, active: true }),
        ]);
        rows.push({
          hotel: sanitizeHotel(hotel),
          score,
          credential,
          pending_claims: pendingClaims,
          total_claims: totalClaims,
        });
      }
      res.json({ hotels: rows });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  // Auditor queue: flagged, AI-routed or not-yet-verified active claims.
  app.get('/api/auditor/queue', requireAuth, requireAuditor, async (_req, res) => {
    try {
      const claims = await Claim.find({
        active: true,
        auditor_reviewed: { $ne: true },
        $or: [
          { status: { $ne: 'VERIFIED' } },
          { flags: { $exists: true, $ne: [] } },
          { ai_routing: 'auditor_review' },
          { ai_confidence: { $lt: 0.5 } },
        ],
      }).populate('hotel', 'hotel_name city state country account_type role').sort({ updated_at: -1 }).limit(200);
      res.json({ claims: claims.filter((claim) => accountType(claim.hotel) === 'hotel') });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/claims/:claimId/review', requireAuth, requireAuditor, async (req, res) => {
    try {
      const { decision, note } = req.body || {};
      if (!['approve', 'reject', 'downgrade'].includes(decision)) {
        return res.status(400).json({ error: 'decision must be approve, reject or downgrade' });
      }
      if (note && String(note).length > 1000) return res.status(400).json({ error: 'note is too long' });
      const claim = await Claim.findOne({ claim_id: req.params.claimId });
      if (!claim) return res.status(404).json({ error: 'Claim not found' });
      if (claim.hotel.toString() === req.hotel._id.toString()) {
        return res.status(403).json({ error: 'Auditors cannot review their own account claims' });
      }
      const targetHotel = await Hotel.findById(claim.hotel);
      if (!targetHotel || accountType(targetHotel) !== 'hotel') {
        return res.status(400).json({ error: 'Only hotel claims can be reviewed' });
      }
      claim.auditor_decision = decision;
      claim.auditor_reviewed = true;
      await claim.save();
      await AuditorReview.create({
        review_id: id('review'),
        claim: claim._id,
        hotel: claim.hotel,
        auditor: req.hotel._id,
        auditor_email: req.hotel.email,
        decision,
        note: note ? String(note).slice(0, 1000) : undefined,
      });
      const hotel = await Hotel.findById(claim.hotel);
      const result = await runAnalysis(hotel);
      res.json({ claim: result.claims.find((c) => c.claim_key === claim.claim_key), score: result.score, flags: result.flags, cross_document_checks: result.cross_document_checks || [], mismatches: result.cross_document_checks || [] });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/hotels/:hotelId/credentials/issue', requireAuth, requireAuditor, async (req, res) => {
    try {
      const hotel = await Hotel.findById(req.params.hotelId);
      if (!hotel) return res.status(404).json({ error: 'Hotel not found' });
      if (accountType(hotel) !== 'hotel') return res.status(400).json({ error: 'Credentials can only be issued to hotel accounts' });
      if (hotel._id.toString() === req.hotel._id.toString()) return res.status(403).json({ error: 'Auditors cannot issue a credential to themselves' });
      const { score } = await runAnalysis(hotel);
      if (['Incomplete', 'Provisional'].includes(score.credential_level)) {
        return res.status(422).json({
          error: `Credential gates not met (${score.credential_level}). Bronze needs performance ≥50, trust ≥60 and coverage ≥70%.`,
          score,
        });
      }
      if (!hotel.public_slug) {
        hotel.public_slug = `${slugify(hotel.hotel_name)}-${hotel._id.toString().slice(-6)}`;
        await hotel.save();
      }
      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + 182 * 86400000);
      const credentialId = id('cred');
      const payload = {
        credential_id: credentialId,
        hotel_id_hash: canonicalHash({ hotel_id: hotel._id.toString() }),
        public_slug: hotel.public_slug,
        level: score.credential_level,
        performance_score: score.performance_score,
        trust_score: score.trust_score,
        coverage_percent: score.coverage_percent,
        green_trust_index: score.green_trust_index,
        scoring_version: score.scoring_version,
        verifier: req.hotel.email,
        issued_at: issuedAt.toISOString(),
        expires_at: expiresAt.toISOString(),
      };
      const credentialHash = canonicalHash(payload);
      const chainRecord = await chain.issueCredential({ ...payload, credential_hash: credentialHash });

      const previous = await Credential.find({ hotel: hotel._id, status: 'active' });
      for (const old of previous) {
        old.status = 'superseded';
        old.superseded_by = credentialId;
        await old.save();
        await chain.supersedeCredential({ old_credential_id: old.credential_id, new_credential_id: credentialId });
      }

      const credential = await Credential.create({
        credential_id: credentialId,
        hotel: hotel._id,
        public_slug: hotel.public_slug,
        score_snapshot: score._id,
        level: score.credential_level,
        performance_score: score.performance_score,
        trust_score: score.trust_score,
        coverage_percent: score.coverage_percent,
        green_trust_index: score.green_trust_index,
        credential_hash: credentialHash,
        scoring_version: score.scoring_version,
        verifier: req.hotel.email,
        status: 'active',
        issued_at: issuedAt,
        expires_at: expiresAt,
        chain: chainRecord,
      });
      res.status(201).json({
        credential,
        verify_url: `${config.publicBaseUrl.replace(/\/$/, '')}/verify/${hotel.public_slug}`,
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/credentials/:credentialId/revoke', requireAuth, requireAuditor, async (req, res) => {
    try {
      const credential = await Credential.findOne({ credential_id: req.params.credentialId });
      if (!credential) return res.status(404).json({ error: 'Credential not found' });
      if (credential.status === 'revoked') return res.json({ credential });
      credential.status = 'revoked';
      credential.revoked_at = new Date();
      credential.revoke_reason = String(req.body?.reason || 'Revoked by auditor').slice(0, 500);
      credential.chain = { ...credential.chain, revoke: await chain.revokeCredential({ credential_id: credential.credential_id, reason: credential.revoke_reason }) };
      await credential.save();
      res.json({ credential });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  // Public QR profile. Safe summary only: no document text, no private
  // document hashes, no contact details.
  app.get('/api/public/verify/:slugOrCredentialId', async (req, res) => {
    try {
      const key = String(req.params.slugOrCredentialId).slice(0, 120);
      const credential = await Credential.findOne({
        $or: [{ public_slug: key.toLowerCase() }, { credential_id: key }],
      }).sort({ issued_at: -1 });
      if (!credential) return res.status(404).json({ error: 'No GreenTrust credential found for this code' });
      const profile = await publicProfile(credential);
      if (!profile) return res.status(404).json({ error: 'Hotel not found' });
      res.json(profile);
    } catch (error) { res.status(500).json({ error: error.message }); }
  });
}
