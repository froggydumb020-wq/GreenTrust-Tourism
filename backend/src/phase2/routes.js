import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import mongoose from 'mongoose';
import { Hotel, Document, ExtractedData, Claim, ScoreSnapshot, AuditorReview, Credential, EvidenceRequest, Notification } from '../models.js';
import { requireAuth, requireAuditor, isAuditor, accountType, sanitizeHotel } from '../auth.js';
import { config, detectExtension, isAllowedFile } from '../config.js';
import { processDocument, ensurePackage } from '../processor.js';
import { analyseDocuments, canonicalHash, slugify, CLAIM_STATUS_LABELS, SCORING_VERSION } from './scoring.js';
import { createChainAdapter } from './chain.js';
import {
  AUDITOR_CHECKLIST,
  claimSnapshot,
  decisionPreviews,
  decisionState,
  normalizeAuditorDecision,
  scoreSnapshotSummary,
} from './auditor-decision.js';
import {
  ACTIVE_EVIDENCE_REQUEST_STATUSES,
  CREDENTIAL_HOLD_POLICY,
  EVIDENCE_REQUEST_CATEGORIES,
  EVIDENCE_REQUEST_CATEGORY_LABELS,
  TIMEOUT_POLICY_LABEL,
  compareEvidenceSnapshots,
  credentialHoldDecision,
  evidenceSnapshot,
  requestOutcomeForDecision,
  requestTiming,
} from './evidence-request.js';

const chain = createChainAdapter(config);
const id = (prefix) => `${prefix}-${crypto.randomBytes(6).toString('hex')}`;


const evidenceUploadDir = path.resolve(config.uploadDir);
fs.mkdirSync(evidenceUploadDir, { recursive: true });
const evidenceUpload = multer({
  dest: evidenceUploadDir,
  limits: { fileSize: config.maxFileSize },
  fileFilter: (_req, file, cb) => {
    if (isAllowedFile(file.mimetype, file.originalname)) cb(null, true);
    else cb(new Error('Only PDF, DOCX, PNG, and JPG files are allowed'));
  },
});

function requestAudit(request, event, actor, detail = {}) {
  request.audit_trail = [...(request.audit_trail || []), {
    event,
    at: new Date().toISOString(),
    actor_id: actor?._id?.toString() || null,
    actor_email: actor?.email || null,
    ...detail,
  }];
}

function sanitizeEvidenceRequest(request, audience = 'hotel') {
  const raw = typeof request.toObject === 'function' ? request.toObject() : { ...request };
  const timing = requestTiming(raw);
  const safe = { ...raw, ...timing, category_label: raw.category_label || EVIDENCE_REQUEST_CATEGORY_LABELS[raw.category] || raw.category };
  if (audience !== 'auditor') {
    delete safe.private_reason;
    delete safe.checklist;
    delete safe.failed_checks;
    delete safe.auditor_email;
    safe.submissions = (safe.submissions || []).map((submission) => {
      const copy = { ...submission };
      delete copy.claim_snapshot;
      return copy;
    });
    delete safe.latest_comparison;
    delete safe.baseline_claim;
    delete safe.baseline_score;
    safe.audit_trail = (safe.audit_trail || []).map(({ event, at, status, document_id, evidence_version }) => ({ event, at, status, document_id, evidence_version }));
  }
  return safe;
}

async function notify({ recipient, recipientType, type, title, message, hotel, claimId, requestId, dedupeKey }) {
  if (!recipient) return null;
  try {
    return await Notification.create({
      notification_id: id('notice'),
      recipient,
      recipient_type: recipientType,
      type,
      title,
      message,
      hotel,
      claim_id: claimId || null,
      evidence_request_id: requestId || null,
      dedupe_key: dedupeKey || null,
    });
  } catch (error) {
    if (error?.code === 11000) return null;
    throw error;
  }
}

async function refreshEvidenceRequests(filter = {}, now = new Date()) {
  const requests = await EvidenceRequest.find({
    ...filter,
    status: { $in: ACTIVE_EVIDENCE_REQUEST_STATUSES },
  });
  let expired = 0;
  let reminders = 0;
  for (const request of requests) {
    const timing = requestTiming(request, now);
    let changed = false;
    if (request.status === 'open' && timing.overdue) {
      request.status = 'expired';
      request.expired_at = now;
      requestAudit(request, 'expired', null, { status: 'expired', timeout_policy: request.timeout_policy });
      expired += 1;
      changed = true;
      await Promise.all([
        notify({
          recipient: request.hotel, recipientType: 'hotel', type: 'evidence_request_expired',
          title: 'Evidence request deadline passed',
          message: `${request.claim_label || 'A claim'}: the evidence deadline has passed. The auditor must now downgrade, reject, or issue a new request; late linked upload is still accepted for auditor review.`,
          hotel: request.hotel, claimId: request.claim_id, requestId: request.request_id,
          dedupeKey: `${request.request_id}:expired:hotel`,
        }),
        notify({
          recipient: request.auditor, recipientType: 'auditor', type: 'evidence_request_expired',
          title: 'Evidence request expired',
          message: `${request.claim_label || 'A claim'} evidence request expired. Record a downgrade, rejection, or new request.`,
          hotel: request.hotel, claimId: request.claim_id, requestId: request.request_id,
          dedupeKey: `${request.request_id}:expired:auditor`,
        }),
      ]);
      await Claim.updateOne(
        { _id: request.claim },
        { $set: { auditor_review_state: 'needs_evidence', active_evidence_request_id: request.request_id } },
      );
    }
    const refreshedTiming = requestTiming(request, now);
    if (['open', 'expired'].includes(request.status) && refreshedTiming.reminder_stage) {
      const stage = refreshedTiming.reminder_stage;
      const dayKey = now.toISOString().slice(0, 10);
      const dedupeKey = `${request.request_id}:reminder:${stage}:${stage === 'overdue' ? dayKey : 'once'}`;
      const created = await notify({
        recipient: request.hotel, recipientType: 'hotel', type: 'evidence_request_reminder',
        title: stage === 'overdue' ? 'Evidence request overdue' : 'Evidence request due soon',
        message: stage === 'overdue'
          ? `${request.claim_label || 'A claim'}: upload the requested evidence or contact the auditor.`
          : `${request.claim_label || 'A claim'}: evidence is due in ${Math.max(refreshedTiming.days_remaining, 0)} day(s).`,
        hotel: request.hotel, claimId: request.claim_id, requestId: request.request_id,
        dedupeKey,
      });
      if (created) {
        reminders += 1;
        request.reminder_history = [...(request.reminder_history || []), { stage, at: now.toISOString(), dedupe_key: dedupeKey }];
        requestAudit(request, 'reminder_sent', null, { status: request.status, reminder_stage: stage });
        changed = true;
      }
    }
    if (changed) await request.save();
  }
  return { expired, reminders, checked: requests.length };
}

async function syncClaimEvidenceRequestState(hotelId) {
  const active = await EvidenceRequest.find({
    hotel: hotelId,
    status: { $in: ACTIVE_EVIDENCE_REQUEST_STATUSES },
  }).sort({ version: -1 });
  for (const request of active) {
    const underReview = ['submitted', 'under_review'].includes(request.status);
    await Claim.updateOne(
      { _id: request.claim },
      {
        $set: {
          auditor_review_state: underReview ? 'pending' : 'needs_evidence',
          auditor_reviewed: false,
          active_evidence_request_id: request.request_id,
          evidence_request_message: request.hotel_message,
        },
        ...(underReview
          ? { $addToSet: { flags: 'EVIDENCE_SUBMITTED' } }
          : { $addToSet: { flags: 'NEEDS_EVIDENCE' } }),
      },
    );
  }
}

function packageTypeForClaim(claim) {
  if (['energy', 'water'].includes(claim.category)) return 'Energy & Water';
  if (claim.category === 'waste') return 'Waste Management';
  if (claim.category === 'sourcing') return 'Environmental Practices';
  return 'Sustainability & Legal';
}

function canAccessHotel(req, hotelId) {
  return isAuditor(req.hotel) || req.hotel._id.toString() === String(hotelId);
}

function reviewStateOf(claim) {
  return claim.auditor_review_state || (claim.auditor_reviewed ? 'decided' : 'pending');
}

function sanitizeClaimForHotel(claim) {
  const raw = typeof claim.toObject === 'function' ? claim.toObject() : { ...claim };
  // Hotels see that more evidence is needed and the auditor's hotel-visible
  // request, never the private checklist, reason, override or decision detail.
  delete raw.auditor_decision_detail;
  return { ...raw, auditor_review_state: reviewStateOf(raw) };
}

function withReviewState(claim) {
  const raw = typeof claim.toObject === 'function' ? claim.toObject() : { ...claim };
  return { ...raw, auditor_review_state: reviewStateOf(raw) };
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
    if (claim.auditor_decision) {
      auditorDecisions[claim.claim_key] = claim.auditor_decision_detail || { decision: claim.auditor_decision };
    }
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

  await syncClaimEvidenceRequestState(hotel._id);
  const refreshedClaims = await Claim.find({ hotel: hotel._id, active: true }).sort({ category: 1, label: 1 });
  if (refreshedClaims.length) {
    savedClaims.length = 0;
    savedClaims.push(...refreshedClaims);
  }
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

async function auditorWorkspacePayload(claim) {
  const hotel = await Hotel.findById(claim.hotel);
  await refreshEvidenceRequests({ claim: claim._id });
  const history = await AuditorReview.find({ claim: claim._id }).sort({ created_at: -1 }).lean();
  const evidenceRequests = await EvidenceRequest.find({ claim: claim._id }).sort({ version: -1 }).lean();
  const latestScore = await ScoreSnapshot.findOne({ hotel: claim.hotel }).sort({ analysed_at: -1, created_at: -1 }).lean();
  let previews = decisionPreviews(claim);
  let currentScore = scoreSnapshotSummary(latestScore);
  if (hotel) {
    const existingClaims = await Claim.find({ hotel: hotel._id }).lean();
    const baseDecisions = {};
    for (const item of existingClaims) {
      if (item.auditor_decision) baseDecisions[item.claim_key] = item.auditor_decision_detail || { decision: item.auditor_decision };
    }
    const { documents, otherHotelDocumentHashes } = await loadHotelDocuments(hotel._id);
    const current = analyseDocuments({ hotel, documents, otherHotelDocumentHashes, auditorDecisions: baseDecisions });
    currentScore = scoreSnapshotSummary(current.score);
    const variants = {
      approve: { decision: 'approve' },
      approve_corrected: {
        decision: 'approve_corrected',
        corrected_value: claim.measurable_value ?? 0,
        corrected_unit: claim.measurable_unit || 'percent',
      },
      downgrade: { decision: 'downgrade', downgrade_multiplier: 0.4 },
      request_more_evidence: { decision: 'request_more_evidence', hotel_message: 'More evidence requested.' },
      reject: { decision: 'reject' },
    };
    previews = {};
    for (const [name, detail] of Object.entries(variants)) {
      const simulated = analyseDocuments({
        hotel,
        documents,
        otherHotelDocumentHashes,
        auditorDecisions: { ...baseDecisions, [claim.claim_key]: detail },
      });
      const simulatedClaim = simulated.claims.find((item) => item.claim_key === claim.claim_key) || claim;
      previews[name] = {
        ...decisionPreviews(claim)[name],
        status: simulatedClaim.status,
        measurable_value: simulatedClaim.measurable_value,
        measurable_unit: simulatedClaim.measurable_unit,
        achievement: simulatedClaim.achievement,
        evidence_multiplier: simulatedClaim.evidence_multiplier,
        verified_points: simulatedClaim.verified_points,
        points_delta: Math.round((simulatedClaim.verified_points - claim.verified_points) * 100) / 100,
        score: scoreSnapshotSummary(simulated.score),
        score_delta: {
          performance_score: Math.round((simulated.score.performance_score - current.score.performance_score) * 100) / 100,
          trust_score: Math.round((simulated.score.trust_score - current.score.trust_score) * 100) / 100,
          green_trust_index: Math.round((simulated.score.green_trust_index - current.score.green_trust_index) * 100) / 100,
        },
      };
    }
  }
  return {
    claim: withReviewState(claim),
    hotel: hotel ? sanitizeHotel(hotel) : null,
    checklist: AUDITOR_CHECKLIST,
    current_score: currentScore,
    decision_previews: previews,
    history,
    evidence_requests: evidenceRequests.map((request) => sanitizeEvidenceRequest(request, 'auditor')),
    active_evidence_request: evidenceRequests.find((request) => ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status))
      ? sanitizeEvidenceRequest(evidenceRequests.find((request) => ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status)), 'auditor')
      : null,
    evidence_request_categories: EVIDENCE_REQUEST_CATEGORIES.map((value) => ({ value, label: EVIDENCE_REQUEST_CATEGORY_LABELS[value] })),
    evidence_request_policy: { timeout: TIMEOUT_POLICY_LABEL, credential_hold: CREDENTIAL_HOLD_POLICY },
  };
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
  let status = credential.status === 'active' && credential.expires_at < new Date() ? 'expired' : credential.status;
  let onchain = null;
  if (credential.chain?.mode === 'polygon-amoy') {
    try {
      onchain = await chain.verifyCredential(credential);
      if (onchain.exists) status = onchain.status;
    } catch (error) {
      onchain = { mode: 'polygon-amoy', error: 'On-chain verification temporarily unavailable', detail: error.message };
    }
  }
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
      network: credential.chain?.network || 'local-mock',
      contract_address: credential.chain?.contract_address || null,
      contract_explorer_url: credential.chain?.contract_explorer_url || null,
      tx_hash: credential.chain?.tx_hash || null,
      explorer_url: credential.chain?.explorer_url || null,
      onchain,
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
      res.json({ claims: isAuditor(req.hotel) ? claims.map(withReviewState) : claims.map(sanitizeClaimForHotel) });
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
        await refreshEvidenceRequests({ hotel: hotel._id });
        const [score, credential, pendingClaims, totalClaims, activeEvidenceRequests] = await Promise.all([
          ScoreSnapshot.findOne({ hotel: hotel._id }).sort({ analysed_at: -1, created_at: -1 }),
          Credential.findOne({ hotel: hotel._id }).sort({ issued_at: -1 }),
          Claim.countDocuments({
            hotel: hotel._id,
            active: true,
            $or: [
              { auditor_review_state: 'needs_evidence' },
              {
                auditor_reviewed: { $ne: true },
                $or: [
                  { status: { $ne: 'VERIFIED' } },
                  { flags: { $exists: true, $ne: [] } },
                  { ai_routing: 'auditor_review' },
                  { ai_confidence: { $lt: 0.5 } },
                ],
              },
            ],
          }),
          Claim.countDocuments({ hotel: hotel._id, active: true }),
          EvidenceRequest.find({ hotel: hotel._id, status: { $in: ACTIVE_EVIDENCE_REQUEST_STATUSES } }).lean(),
        ]);
        rows.push({
          hotel: sanitizeHotel(hotel),
          score,
          credential,
          pending_claims: pendingClaims,
          total_claims: totalClaims,
          open_evidence_requests: activeEvidenceRequests.length,
          blocking_evidence_requests: activeEvidenceRequests.filter((request) => request.credential_hold || ['high', 'critical'].includes(request.priority)).length,
        });
      }
      res.json({ hotels: rows });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  // Auditor queue with decision-state filters. Pending is the default
  // work queue; needs_evidence and decided remain visible for follow-up
  // and auditability.
  app.get('/api/auditor/queue', requireAuth, requireAuditor, async (req, res) => {
    try {
      const state = ['pending', 'needs_evidence', 'decided', 'all'].includes(req.query.state)
        ? req.query.state
        : 'pending';
      const pendingFilter = {
        auditor_reviewed: { $ne: true },
        auditor_review_state: { $ne: 'needs_evidence' },
        $or: [
          { status: { $ne: 'VERIFIED' } },
          { flags: { $exists: true, $ne: [] } },
          { ai_routing: 'auditor_review' },
          { ai_confidence: { $lt: 0.5 } },
        ],
      };
      const filter = { active: true };
      if (state === 'pending') Object.assign(filter, pendingFilter);
      if (state === 'needs_evidence') filter.auditor_review_state = 'needs_evidence';
      if (state === 'decided') filter.$or = [{ auditor_reviewed: true }, { auditor_review_state: 'decided' }];
      if (state === 'all') {
        filter.$or = [
          pendingFilter,
          { auditor_review_state: 'needs_evidence' },
          { auditor_reviewed: true },
          { auditor_review_state: 'decided' },
        ];
      }
      const claims = await Claim.find(filter)
        .populate('hotel', 'hotel_name city state country account_type role')
        .sort({ updated_at: -1 })
        .limit(500);
      res.json({
        state,
        claims: claims
          .filter((claim) => accountType(claim.hotel) === 'hotel')
          .map(withReviewState),
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/auditor/claims/:claimId/workspace', requireAuth, requireAuditor, async (req, res) => {
    try {
      const claim = await Claim.findOne({ claim_id: req.params.claimId });
      if (!claim) return res.status(404).json({ error: 'Claim not found' });
      if (claim.hotel.toString() === req.hotel._id.toString()) {
        return res.status(403).json({ error: 'Auditors cannot open a decision workspace for their own account claims' });
      }
      const targetHotel = await Hotel.findById(claim.hotel);
      if (!targetHotel || accountType(targetHotel) !== 'hotel') {
        return res.status(400).json({ error: 'Only hotel claims have an auditor decision workspace' });
      }
      res.json(await auditorWorkspacePayload(claim));
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/auditor/claims/:claimId/history', requireAuth, requireAuditor, async (req, res) => {
    try {
      const claim = await Claim.findOne({ claim_id: req.params.claimId });
      if (!claim) return res.status(404).json({ error: 'Claim not found' });
      if (claim.hotel.toString() === req.hotel._id.toString()) {
        return res.status(403).json({ error: 'Auditors cannot view decision history for their own account claims' });
      }
      await refreshEvidenceRequests({ claim: claim._id });
  const history = await AuditorReview.find({ claim: claim._id }).sort({ created_at: -1 }).lean();
  const evidenceRequests = await EvidenceRequest.find({ claim: claim._id }).sort({ version: -1 }).lean();
      res.json({ history });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/claims/:claimId/review', requireAuth, requireAuditor, async (req, res) => {
    try {
      const claim = await Claim.findOne({ claim_id: req.params.claimId });
      if (!claim) return res.status(404).json({ error: 'Claim not found' });
      if (claim.hotel.toString() === req.hotel._id.toString()) {
        return res.status(403).json({ error: 'Auditors cannot review their own account claims' });
      }
      const targetHotel = await Hotel.findById(claim.hotel);
      if (!targetHotel || accountType(targetHotel) !== 'hotel') {
        return res.status(400).json({ error: 'Only hotel claims can be reviewed' });
      }
      const normalized = normalizeAuditorDecision(req.body || {}, claim);
      if (!normalized.ok) return res.status(400).json({ error: normalized.errors.join('; '), errors: normalized.errors });
      const detail = normalized.value;
      const previousClaim = claimSnapshot(claim);
      const baselineEvidence = evidenceSnapshot(claim);
      const scoreBeforeDoc = await ScoreSnapshot.findOne({ hotel: claim.hotel }).sort({ analysed_at: -1, created_at: -1 }).lean();
      const scoreBefore = scoreSnapshotSummary(scoreBeforeDoc);
      await refreshEvidenceRequests({ claim: claim._id });
      const activeRequest = await EvidenceRequest.findOne({
        claim: claim._id,
        status: { $in: ACTIVE_EVIDENCE_REQUEST_STATUSES },
      }).sort({ version: -1 });

      let evidenceRequest = null;
      if (detail.decision === 'request_more_evidence') {
        const previousCount = await EvidenceRequest.countDocuments({ claim: claim._id });
        const requestId = id('evreq');
        detail.evidence_request_id = requestId;
        detail.evidence_version = claim.evidence_version || 1;
        if (activeRequest) {
          activeRequest.status = 'cancelled';
          activeRequest.superseded_by_request_id = requestId;
          activeRequest.closed_at = new Date();
          activeRequest.closed_by = req.hotel._id;
          activeRequest.closure_decision = 'superseded_by_new_request';
          activeRequest.closure_reason = detail.reason;
          requestAudit(activeRequest, 'cancelled_superseded', req.hotel, {
            status: 'cancelled',
            superseded_by_request_id: requestId,
          });
          await activeRequest.save();
        }
        evidenceRequest = await EvidenceRequest.create({
          request_id: requestId,
          claim: claim._id,
          claim_id: claim.claim_id,
          claim_key: claim.claim_key,
          indicator_id: claim.indicator_id,
          claim_label: claim.label,
          hotel: claim.hotel,
          auditor: req.hotel._id,
          auditor_email: req.hotel.email,
          version: previousCount + 1,
          supersedes_request_id: activeRequest?.request_id || null,
          ...detail.evidence_request,
          private_reason: detail.reason,
          checklist: detail.checklist,
          failed_checks: detail.failed_checks,
          status: 'open',
          baseline_claim: baselineEvidence,
          baseline_score: scoreBefore,
          audit_trail: [{
            event: 'created',
            at: new Date().toISOString(),
            actor_id: req.hotel._id.toString(),
            actor_email: req.hotel.email,
            status: 'open',
            category: detail.evidence_request.category,
            priority: detail.evidence_request.priority,
            credential_hold: detail.evidence_request.credential_hold,
            due_at: detail.evidence_request.due_at.toISOString(),
          }],
        });
      } else if (activeRequest) {
        detail.evidence_request_id = activeRequest.request_id;
        evidenceRequest = activeRequest;
      }

      claim.auditor_decision = detail.decision;
      claim.auditor_decision_detail = detail;
      claim.auditor_review_state = decisionState(detail.decision);
      claim.auditor_reviewed = detail.decision !== 'request_more_evidence';
      claim.evidence_request_message = detail.hotel_message || null;
      claim.active_evidence_request_id = detail.decision === 'request_more_evidence'
        ? evidenceRequest.request_id
        : null;
      await claim.save();

      const result = await runAnalysis(targetHotel);
      const updatedClaim = result.claims.find((c) => c.claim_key === claim.claim_key);

      if (evidenceRequest && detail.decision !== 'request_more_evidence') {
        const outcome = requestOutcomeForDecision(detail.decision);
        if (outcome) {
          evidenceRequest.status = outcome;
          evidenceRequest.closed_at = new Date();
          evidenceRequest.closed_by = req.hotel._id;
          evidenceRequest.closure_decision = detail.decision;
          evidenceRequest.closure_reason = detail.reason;
          evidenceRequest.latest_comparison = compareEvidenceSnapshots(
            evidenceRequest.baseline_claim || baselineEvidence,
            evidenceSnapshot(updatedClaim),
          );
          requestAudit(evidenceRequest, outcome, req.hotel, {
            status: outcome,
            decision: detail.decision,
          });
          await evidenceRequest.save();
          await Claim.updateOne({ _id: claim._id }, { $set: { active_evidence_request_id: null } });
          if (updatedClaim) updatedClaim.active_evidence_request_id = null;
        }
      }

      const review = await AuditorReview.create({
        review_id: id('review'),
        claim: claim._id,
        hotel: claim.hotel,
        auditor: req.hotel._id,
        auditor_email: req.hotel.email,
        decision: detail.decision,
        note: detail.reason,
        reason: detail.reason,
        checklist: detail.checklist,
        failed_checks: detail.failed_checks,
        override_reason: detail.override_reason,
        hotel_message: detail.hotel_message,
        corrected_value: detail.corrected_value,
        corrected_unit: detail.corrected_unit,
        downgrade_multiplier: detail.downgrade_multiplier,
        evidence_request_id: evidenceRequest?.request_id || null,
        previous_claim: previousClaim,
        new_claim: claimSnapshot(updatedClaim),
        score_before: scoreBefore,
        score_after: scoreSnapshotSummary(result.score),
      });

      if (evidenceRequest) {
        const isNewRequest = detail.decision === 'request_more_evidence';
        await notify({
          recipient: claim.hotel,
          recipientType: 'hotel',
          type: isNewRequest ? 'evidence_request_created' : 'evidence_request_closed',
          title: isNewRequest ? 'More evidence requested' : 'Evidence request decided',
          message: isNewRequest
            ? `${claim.label}: ${evidenceRequest.requested_document}. Due ${evidenceRequest.due_at.toLocaleDateString()}.`
            : `${claim.label}: auditor decision recorded (${detail.decision.replace(/_/g, ' ')}).`,
          hotel: claim.hotel,
          claimId: claim.claim_id,
          requestId: evidenceRequest.request_id,
          dedupeKey: `${evidenceRequest.request_id}:${isNewRequest ? 'created' : `closed:${detail.decision}`}:hotel`,
        });
      }

      const history = await AuditorReview.find({ claim: claim._id }).sort({ created_at: -1 }).lean();
      const evidenceRequests = await EvidenceRequest.find({ claim: claim._id }).sort({ version: -1 }).lean();
      res.json({
        claim: withReviewState(updatedClaim),
        score: result.score,
        flags: result.flags,
        cross_document_checks: result.cross_document_checks || [],
        mismatches: result.cross_document_checks || [],
        review,
        history,
        evidence_request: evidenceRequest ? sanitizeEvidenceRequest(evidenceRequest, 'auditor') : null,
        evidence_requests: evidenceRequests.map((request) => sanitizeEvidenceRequest(request, 'auditor')),
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });


  app.get('/api/hotel/evidence-requests', requireAuth, async (req, res) => {
    try {
      if (isAuditor(req.hotel)) return res.status(403).json({ error: 'Hotel account required for the hotel evidence inbox' });
      await refreshEvidenceRequests({ hotel: req.hotel._id });
      const requests = await EvidenceRequest.find({ hotel: req.hotel._id })
        .sort({ status: 1, due_at: 1, created_at: -1 })
        .lean();
      res.json({
        requests: requests.map((request) => sanitizeEvidenceRequest(request, 'hotel')),
        policy: { timeout: TIMEOUT_POLICY_LABEL, credential_hold: CREDENTIAL_HOLD_POLICY },
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/auditor/evidence-requests', requireAuth, requireAuditor, async (req, res) => {
    try {
      await refreshEvidenceRequests({});
      const filter = {};
      if (req.query.status) filter.status = String(req.query.status);
      if (req.query.hotel_id && mongoose.isValidObjectId(req.query.hotel_id)) filter.hotel = req.query.hotel_id;
      const requests = await EvidenceRequest.find(filter)
        .populate('hotel', 'hotel_name city state country account_type role')
        .sort({ due_at: 1, created_at: -1 })
        .limit(500)
        .lean();
      res.json({ requests: requests.map((request) => sanitizeEvidenceRequest(request, 'auditor')) });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/evidence-requests/run-timeouts', requireAuth, requireAuditor, async (_req, res) => {
    try {
      const result = await refreshEvidenceRequests({});
      res.json({ ...result, timeout_policy: TIMEOUT_POLICY_LABEL });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/evidence-requests/:requestId/upload', requireAuth, evidenceUpload.single('file'), async (req, res) => {
    try {
      if (isAuditor(req.hotel)) return res.status(403).json({ error: 'Hotel account required. Auditor accounts cannot upload hotel evidence.' });
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      await refreshEvidenceRequests({ request_id: req.params.requestId });
      const request = await EvidenceRequest.findOne({ request_id: req.params.requestId });
      if (!request) return res.status(404).json({ error: 'Evidence request not found' });
      if (request.hotel.toString() !== req.hotel._id.toString()) {
        return res.status(403).json({ error: 'You can only respond to evidence requests for your own hotel' });
      }
      if (!ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status)) {
        return res.status(409).json({ error: `Evidence request is ${request.status} and no longer accepts uploads` });
      }
      const claim = await Claim.findById(request.claim);
      const hotel = await Hotel.findById(request.hotel);
      if (!claim || !hotel) return res.status(404).json({ error: 'Claim or hotel not found' });
      const fileType = detectExtension(req.file.mimetype, req.file.originalname);
      if (!fileType) return res.status(400).json({ error: 'Unsupported file type' });

      const hotelNote = String(req.body?.hotel_note || '').trim().slice(0, 1000);
      const previousSubmission = request.submissions?.at(-1);
      const evidenceVersion = (request.submissions?.length || 0) + 2;
      const pkg = await ensurePackage(hotel._id.toString(), packageTypeForClaim(claim));
      let document = await Document.create({
        document_id: id('doc'),
        package: pkg._id,
        hotel: hotel._id,
        file_name: req.file.originalname,
        file_type: fileType,
        file_path: req.file.path,
        file_size: req.file.size,
        status: 'UPLOADED',
        uploaded_at: new Date(),
        evidence_request_id: request.request_id,
        evidence_claim_id: claim.claim_id,
        evidence_version: evidenceVersion,
        supersedes_document_id: previousSubmission?.document_id || request.baseline_claim?.evidence_document_id || claim.evidence_document_id || null,
        hotel_note: hotelNote || null,
      });

      document = await processDocument(document);
      if (document.status !== 'PROCESSED') {
        requestAudit(request, 'submission_processing_failed', req.hotel, {
          status: request.status,
          document_id: document.document_id,
          evidence_version: evidenceVersion,
          error: document.error_message || 'Document processing failed',
        });
        await request.save();
        return res.status(422).json({
          error: document.error_message || 'Document processing failed. The evidence request remains open.',
          request: sanitizeEvidenceRequest(request, 'hotel'),
          document: {
            document_id: document.document_id,
            file_name: document.file_name,
            status: document.status,
            evidence_version: evidenceVersion,
          },
        });
      }

      const result = await runAnalysis(hotel);
      const updatedClaim = result.claims.find((item) => item.claim_key === claim.claim_key) || claim;
      const comparison = compareEvidenceSnapshots(request.baseline_claim || {}, evidenceSnapshot(updatedClaim));
      const late = new Date() > request.due_at;
      const submission = {
        submission_id: id('submission'),
        evidence_version: evidenceVersion,
        document_id: document.document_id,
        file_name: document.file_name,
        file_type: document.file_type,
        document_hash_short: document.document_hash ? document.document_hash.slice(0, 12) : null,
        supersedes_document_id: document.supersedes_document_id,
        hotel_note: hotelNote || null,
        submitted_at: new Date().toISOString(),
        late,
        processing_status: document.status,
        claim_snapshot: evidenceSnapshot(updatedClaim),
        score_after: scoreSnapshotSummary(result.score),
        comparison,
        cross_document_checks: updatedClaim.cross_document_checks || [],
        flags: updatedClaim.flags || [],
      };
      request.submissions = [...(request.submissions || []), submission];
      request.latest_comparison = comparison;
      request.status = 'under_review';
      request.submitted_at = new Date();
      request.under_review_at = new Date();
      requestAudit(request, late ? 'late_evidence_submitted' : 'evidence_submitted', req.hotel, {
        status: 'under_review',
        document_id: document.document_id,
        evidence_version: evidenceVersion,
      });
      await request.save();
      await syncClaimEvidenceRequestState(hotel._id);
      const refreshedClaim = await Claim.findById(claim._id);

      await Promise.all([
        notify({
          recipient: request.auditor,
          recipientType: 'auditor',
          type: 'evidence_submitted',
          title: 'Requested evidence submitted',
          message: `${hotel.hotel_name} uploaded evidence version ${evidenceVersion} for ${request.claim_label || claim.label}. AI re-analysis is ready for auditor comparison.`,
          hotel: hotel._id,
          claimId: claim.claim_id,
          requestId: request.request_id,
          dedupeKey: `${request.request_id}:submission:${evidenceVersion}:auditor`,
        }),
        notify({
          recipient: hotel._id,
          recipientType: 'hotel',
          type: 'evidence_submission_received',
          title: 'Evidence received',
          message: `${request.claim_label || claim.label}: evidence version ${evidenceVersion} was processed and returned to the auditor.`,
          hotel: hotel._id,
          claimId: claim.claim_id,
          requestId: request.request_id,
          dedupeKey: `${request.request_id}:submission:${evidenceVersion}:hotel`,
        }),
      ]);

      res.status(201).json({
        message: 'Evidence uploaded, processed, re-analysed and returned to the auditor queue.',
        request: sanitizeEvidenceRequest(request, 'hotel'),
        claim: sanitizeClaimForHotel(refreshedClaim || updatedClaim),
        score: result.score,
        flags: result.flags,
        cross_document_checks: result.cross_document_checks || [],
        comparison: {
          changed_fields: comparison.changed_fields,
          points_delta: comparison.points_delta,
          value_changed: comparison.value_changed,
          document_changed: comparison.document_changed,
        },
        document: {
          document_id: document.document_id,
          file_name: document.file_name,
          file_type: document.file_type,
          status: document.status,
          document_hash_short: document.document_hash ? document.document_hash.slice(0, 12) : null,
          evidence_version: evidenceVersion,
          supersedes_document_id: document.supersedes_document_id,
          uploaded_at: document.uploaded_at,
          processed_at: document.processed_at,
        },
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/notifications', requireAuth, async (req, res) => {
    try {
      if (isAuditor(req.hotel)) await refreshEvidenceRequests({});
      else await refreshEvidenceRequests({ hotel: req.hotel._id });
      const notifications = await Notification.find({ recipient: req.hotel._id })
        .sort({ created_at: -1 })
        .limit(100)
        .lean();
      res.json({
        notifications,
        unread_count: notifications.filter((item) => !item.read_at).length,
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/notifications/:notificationId/read', requireAuth, async (req, res) => {
    try {
      const notification = await Notification.findOneAndUpdate(
        { notification_id: req.params.notificationId, recipient: req.hotel._id },
        { $set: { read_at: new Date() } },
        { new: true },
      );
      if (!notification) return res.status(404).json({ error: 'Notification not found' });
      res.json({ notification });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req, res) => {
    try {
      const result = await Notification.updateMany(
        { recipient: req.hotel._id, read_at: null },
        { $set: { read_at: new Date() } },
      );
      res.json({ updated: result.modifiedCount });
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
      await refreshEvidenceRequests({ hotel: hotel._id });
      const activeEvidenceRequests = await EvidenceRequest.find({
        hotel: hotel._id,
        status: { $in: ACTIVE_EVIDENCE_REQUEST_STATUSES },
      }).lean();
      const existingActiveCredential = await Credential.findOne({ hotel: hotel._id, status: 'active' }).sort({ issued_at: -1 }).lean();
      const hold = credentialHoldDecision({
        requests: activeEvidenceRequests,
        currentLevel: existingActiveCredential?.level || null,
        proposedLevel: score.credential_level,
      });
      if (!hold.allowed) {
        return res.status(409).json({
          error: hold.message,
          credential_hold: {
            reason: hold.reason,
            policy: hold.policy,
            blocking_requests: hold.blocking_requests.map((request) => sanitizeEvidenceRequest(request, 'auditor')),
            active_requests: hold.active_requests.map((request) => sanitizeEvidenceRequest(request, 'auditor')),
          },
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

      // Life cycle: new credential is stored first (contract requires it
      // Active), then each old Active credential is superseded on-chain,
      // and only then is the database updated to match.
      const previous = await Credential.find({ hotel: hotel._id, status: 'active' });
      const supersedeRecords = [];
      for (const old of previous) {
        // Credentials issued in another mode (e.g. local-mock before the
        // Polygon switch) do not exist in this registry; supersede them
        // in the database only.
        supersedeRecords.push(old.chain?.mode && old.chain.mode !== chain.mode
          ? { mode: chain.mode, skipped: `previous credential was issued in ${old.chain.mode} mode` }
          : await chain.supersedeCredential({ old_credential_id: old.credential_id, new_credential_id: credentialId }));
      }
      for (let i = 0; i < previous.length; i += 1) {
        previous[i].status = 'superseded';
        previous[i].superseded_by = credentialId;
        previous[i].chain = { ...previous[i].chain, supersede: supersedeRecords[i] };
        await previous[i].save();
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
        provisional: hold.provisional,
        credential_hold_warning: hold.provisional ? hold.message : null,
        open_evidence_requests: hold.active_requests.map((request) => sanitizeEvidenceRequest(request, 'auditor')),
        verify_url: `${config.publicBaseUrl.replace(/\/$/, '')}/verify/${hotel.public_slug}`,
      });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.post('/api/credentials/:credentialId/revoke', requireAuth, requireAuditor, async (req, res) => {
    try {
      const credential = await Credential.findOne({ credential_id: req.params.credentialId });
      if (!credential) return res.status(404).json({ error: 'Credential not found' });
      if (credential.status === 'revoked') return res.json({ credential });
      const reason = String(req.body?.reason || 'Revoked by auditor').slice(0, 500);
      // Chain first: database only claims Revoked after Polygon accepts it.
      const revokeRecord = credential.chain?.mode && credential.chain.mode !== chain.mode
        ? { mode: chain.mode, skipped: `credential was issued in ${credential.chain.mode} mode` }
        : await chain.revokeCredential({ credential_id: credential.credential_id, reason });
      credential.status = 'revoked';
      credential.revoked_at = new Date();
      credential.revoke_reason = reason;
      credential.chain = { ...credential.chain, revoke: revokeRecord };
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
