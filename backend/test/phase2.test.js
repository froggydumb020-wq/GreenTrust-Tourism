import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyseDocuments,
  canonicalHash,
  credentialLevel,
  stableStringify,
  EVIDENCE_MULTIPLIERS,
  CLAIM_STATUS,
  SCORING_VERSION,
  achievementForClaim,
} from '../src/phase2/scoring.js';
import { sampleHotels } from '../src/phase2/fixtures.js';
import { createChainAdapter } from '../src/phase2/chain.js';

test('good hotel reaches Gold with verified claims and no flags', () => {
  const result = analyseDocuments(sampleHotels.good);
  assert.equal(result.score.credential_level, 'Gold');
  assert.equal(result.score.coverage_percent, 100);
  assert.ok(result.score.performance_score >= 80);
  assert.ok(result.score.trust_score >= 85);
  assert.equal(result.flags.length, 0);
  assert.ok(result.claims.some((c) => c.status === CLAIM_STATUS.VERIFIED));
});

test('average hotel has missing categories and lower coverage', () => {
  const result = analyseDocuments(sampleHotels.average);
  assert.ok(result.score.coverage_percent < 70);
  assert.ok(result.flags.some((f) => f.code === 'MISSING_CATEGORY_EVIDENCE'));
  assert.ok(['Incomplete', 'Provisional'].includes(result.score.credential_level));
});

test('problematic hotel flags expired, duplicate, mismatch and vague claims', () => {
  const result = analyseDocuments(sampleHotels.problematic);
  const codes = new Set(result.flags.map((f) => f.code));
  assert.ok(codes.has('EXPIRED_EVIDENCE'));
  assert.ok(codes.has('DUPLICATE_DOCUMENT'));
  assert.ok(codes.has('HOTEL_NAME_MISMATCH'));
  assert.ok(codes.has('VAGUE_CLAIM'));
  assert.ok(result.score.trust_score < 40);
  assert.ok(result.claims.some((c) => c.status === CLAIM_STATUS.EXPIRED));
});

test('evidence multipliers match the scoring model', () => {
  assert.equal(EVIDENCE_MULTIPLIERS.independent, 1.0);
  assert.equal(EVIDENCE_MULTIPLIERS.auditor, 1.0);
  assert.equal(EVIDENCE_MULTIPLIERS.third_party, 0.9);
  assert.equal(EVIDENCE_MULTIPLIERS.hotel_record, 0.7);
  assert.equal(EVIDENCE_MULTIPLIERS.self_declared, 0.4);
  assert.equal(EVIDENCE_MULTIPLIERS.expired, 0.2);
  assert.equal(EVIDENCE_MULTIPLIERS.contradicted, 0);
});

test('credential level gates require performance, trust and coverage together', () => {
  assert.equal(credentialLevel(90, 90, 95), 'Platinum');
  assert.equal(credentialLevel(80, 85, 90), 'Gold');
  assert.equal(credentialLevel(65, 70, 80), 'Silver');
  assert.equal(credentialLevel(50, 60, 70), 'Bronze');
  assert.equal(credentialLevel(95, 95, 50), 'Incomplete');
  assert.equal(credentialLevel(95, 40, 95), 'Provisional');
});

test('auditor approve raises multiplier; reject contradicts the claim', () => {
  const approved = analyseDocuments({ ...sampleHotels.average, auditorDecisions: { waste_segregation: 'approve' } });
  const approvedClaim = approved.claims.find((c) => c.indicator_id === 'waste_segregation');
  assert.equal(approvedClaim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(approvedClaim.evidence_multiplier, 1.0);
  assert.equal(approvedClaim.auditor_reviewed, true);

  const rejected = analyseDocuments({ ...sampleHotels.average, auditorDecisions: { waste_segregation: 'reject' } });
  const rejectedClaim = rejected.claims.find((c) => c.indicator_id === 'waste_segregation');
  assert.equal(rejectedClaim.status, CLAIM_STATUS.CONTRADICTED);
  assert.equal(rejectedClaim.verified_points, 0);
});

test('canonical hash is stable regardless of key order', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 4, c: 3 } }), stableStringify({ a: { c: 3, d: 4 }, b: 1 }));
  assert.equal(canonicalHash({ a: 1, b: 2 }), canonicalHash({ b: 2, a: 1 }));
  assert.match(canonicalHash({ a: 1 }), /^[a-f0-9]{64}$/);
});

test('local mock chain adapter issues and verifies without secrets', async () => {
  const chain = createChainAdapter({ chainMode: 'local-mock' });
  const issued = await chain.issueCredential({ credential_id: 'cred-test', credential_hash: 'abc' });
  assert.equal(issued.mode, 'local-mock');
  assert.match(issued.tx_hash, /^0x[a-f0-9]{64}$/);
  const verified = await chain.verifyCredential({
    credential_id: 'cred-test',
    credential_hash: 'abc',
    status: 'active',
    expires_at: new Date(Date.now() + 86400000),
  });
  assert.equal(verified.active, true);
});

function aiDocument(aiClaims, overrides = {}) {
  return {
    hotel: { hotel_name: 'Azure Mornings' },
    documents: [{
      document_id: 'doc-ai-1',
      file_name: 'solar-invoice.pdf',
      file_type: 'pdf',
      status: 'PROCESSED',
      document_hash: 'ai-hash-1',
      uploaded_at: new Date(),
      extracted_text: 'Rooftop panels generate most electricity, about 68 percent.',
      structured_data: {
        organization: 'Azure Mornings',
        ai_analysis: {
          claims: aiClaims,
          document_ai: {
            embedding_backend: 'tfidf',
            classifier_version: 'claim-logreg-seed-v1',
            model_info: {
              embedding_backend: 'tfidf',
              classifier_version: 'claim-logreg-seed-v1',
              entailment_backend: 'semantic-negation-fallback',
              llm_provider: 'off',
              llm_status: 'off',
            },
            anomaly_flags: [],
          },
        },
      },
      ...overrides,
    }],
  };
}

test('backend prefers hybrid AI claims over keyword fallback', () => {
  const result = analyseDocuments(aiDocument([{
    indicator_id: 'renewable_energy',
    category: 'energy',
    label: 'Renewable energy use',
    evidence_snippet: 'Rooftop panels generate most electricity, about 68 percent.',
    evidence_reference: 'page 1, line 1',
    semantic_similarity: 0.42,
    classifier_probability: 0.93,
    entailment: { label: 'entailment', scores: { entailment: 0.91, neutral: 0.06, contradiction: 0.03 }, backend: 'semantic-negation-fallback' },
    confidence: 0.86,
    measurable_value: 68,
    unit: 'percent',
    flags: [],
    routing: 'auto_accept_candidate',
  }]));
  const claim = result.claims.find((c) => c.indicator_id === 'renewable_energy');
  assert.equal(claim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(claim.ai_confidence, 0.86);
  assert.equal(claim.ai_signals.classifier_probability, 0.93);
  assert.equal(claim.ai_signals.embedding_backend, 'tfidf');
  assert.equal(claim.measurable_value, 68);
});

test('AI contradiction and low confidence route safely', () => {
  const contradicted = analyseDocuments(aiDocument([{
    indicator_id: 'recycling_composting',
    evidence_snippet: 'The hotel does not recycle glass or paper.',
    semantic_similarity: 0.31,
    classifier_probability: 0.9,
    entailment: { label: 'contradiction', scores: { entailment: 0.05, neutral: 0.08, contradiction: 0.87 } },
    confidence: 0.59,
    measurable_value: null,
    unit: null,
    flags: ['AI_CONTRADICTION', 'AUDITOR_REVIEW'],
    routing: 'auditor_review',
  }]));
  const bad = contradicted.claims.find((c) => c.indicator_id === 'recycling_composting');
  assert.equal(bad.status, CLAIM_STATUS.CONTRADICTED);
  assert.equal(bad.verified_points, 0);
  assert.ok(contradicted.flags.some((f) => f.code === 'AI_CONTRADICTION'));

  const low = analyseDocuments(aiDocument([{
    indicator_id: 'plastic_reduction',
    evidence_snippet: 'We are eco-friendly.',
    semantic_similarity: 0.12,
    classifier_probability: 0.2,
    entailment: { label: 'neutral', scores: { entailment: 0.18, neutral: 0.77, contradiction: 0.05 } },
    confidence: 0.32,
    measurable_value: null,
    unit: null,
    flags: ['VAGUE_CLAIM', 'LOW_AI_CONFIDENCE', 'AUDITOR_REVIEW'],
    routing: 'insufficient_evidence',
  }]));
  const vague = low.claims.find((c) => c.indicator_id === 'plastic_reduction');
  assert.equal(vague.status, CLAIM_STATUS.NOT_ENOUGH_EVIDENCE);
  assert.ok(vague.flags.includes('LOW_AI_CONFIDENCE'));
});

test('legacy documents without ai_analysis still use keyword fallback', () => {
  const input = aiDocument([]);
  delete input.documents[0].structured_data.ai_analysis;
  input.documents[0].extracted_text = 'Solar renewable energy supplied 62 percent of power.';
  const result = analyseDocuments(input);
  const claim = result.claims.find((c) => c.indicator_id === 'renewable_energy');
  assert.ok(claim);
  assert.equal(claim.ai_routing, 'legacy_keyword_fallback');
  assert.equal(claim.ai_confidence, null);
});

test('scoring v2 achievement uses measurable percentage against target', () => {
  assert.equal(SCORING_VERSION, 'greentrust-scoring-v2');
  assert.ok(achievementForClaim('renewable_energy', 62, 'percent', true)
    > achievementForClaim('renewable_energy', 10, 'percent', true));
  assert.equal(achievementForClaim('renewable_energy', 80, 'percent', true), 1);
  assert.equal(achievementForClaim('renewable_energy', 140, 'percent', true), 1);
  assert.equal(achievementForClaim('renewable_energy', null, null, false), 0.7);
  assert.equal(achievementForClaim('energy_consumption', 4200, 'kWh', true), 1);

  const strong = analyseDocuments(aiDocument([{
    indicator_id: 'renewable_energy', evidence_snippet: 'Solar supplied 62%.',
    semantic_similarity: 0.16, semantic_calibrated: 0.83,
    classifier_probability: 0.94,
    entailment: { label: 'entailment', scores: { entailment: 0.9, neutral: 0.07, contradiction: 0.03 } },
    confidence: 0.9, measurable_value: 62, unit: 'percent', flags: [],
    routing: 'auto_accept_candidate',
  }]));
  const claim = strong.claims.find((c) => c.indicator_id === 'renewable_energy');
  assert.equal(claim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(claim.achievement, 0.84);
  assert.equal(claim.verified_points, 6.05);
  assert.equal(claim.ai_signals.semantic_calibrated, 0.83);
});

test('auditor-routed AI claim credit stays capped until review', () => {
  const result = analyseDocuments(aiDocument([{
    indicator_id: 'plastic_reduction', evidence_snippet: 'Refillable bottles in rooms.',
    semantic_similarity: 0.31, classifier_probability: 0.99,
    entailment: { label: 'entailment', scores: { entailment: 0.95, neutral: 0.03, contradiction: 0.02 } },
    confidence: 0.9, measurable_value: null, unit: null,
    flags: ['AUDITOR_REVIEW'], routing: 'auditor_review',
  }], { file_name: 'environmental-policy.docx' }));
  const claim = result.claims.find((c) => c.indicator_id === 'plastic_reduction');
  assert.ok(claim.evidence_multiplier <= EVIDENCE_MULTIPLIERS.hotel_record);
  assert.notEqual(claim.status, CLAIM_STATUS.VERIFIED);
});


test('backend downgrades unsafe auto-accept payloads', () => {
  const result = analyseDocuments(aiDocument([{
    indicator_id: 'plastic_reduction',
    evidence_snippet: 'Disposable plastic bottles are provided throughout the hotel.',
    semantic_similarity: 0.41, semantic_calibrated: 0.99,
    classifier_probability: 0.98,
    entailment: { label: 'entailment', scores: { entailment: 0.94, neutral: 0.03, contradiction: 0.03 } },
    confidence: 0.96, measurable_value: null, unit: null,
    flags: ['AI_CONTRADICTION'], routing: 'auto_accept_candidate',
    routing_reason: 'unsafe stale payload',
    safety_gates: { version: 'auto-accept-safety-v1', passed: false, failures: ['adverse evidence'] },
    source_quality: 0.95,
  }], { file_name: 'independent-audit-report.pdf' }));
  const claim = result.claims.find((c) => c.indicator_id === 'plastic_reduction');
  assert.notEqual(claim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(claim.ai_routing, 'auditor_review');
  assert.ok(claim.evidence_multiplier <= EVIDENCE_MULTIPLIERS.hotel_record);
  assert.ok(claim.flags.includes('AUTO_ACCEPT_SAFETY_DOWNGRADE'));
  assert.match(claim.ai_routing_reason, /backend auto-accept safety downgrade/);
});

test('legacy keyword fallback cannot auto-verify', () => {
  const input = aiDocument([]);
  delete input.documents[0].structured_data.ai_analysis;
  input.documents[0].file_name = 'solar-invoice.pdf';
  input.documents[0].extracted_text = 'Solar renewable energy supplied 62 percent of power.';
  const result = analyseDocuments(input);
  const claim = result.claims.find((c) => c.indicator_id === 'renewable_energy');
  assert.equal(claim.ai_routing, 'legacy_keyword_fallback');
  assert.notEqual(claim.status, CLAIM_STATUS.VERIFIED);
  assert.ok(claim.evidence_multiplier <= EVIDENCE_MULTIPLIERS.hotel_record);
});
