import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDITOR_CHECKLIST,
  CHECKLIST_KEYS,
  decisionPreviews,
  normalizeAuditorDecision,
  previewDecision,
} from '../src/phase2/auditor-decision.js';
import { analyseDocuments, CLAIM_STATUS } from '../src/phase2/scoring.js';
import { sampleHotels } from '../src/phase2/fixtures.js';

const allChecked = Object.fromEntries(CHECKLIST_KEYS.map((key) => [key, true]));
const claim = {
  indicator_id: 'renewable_energy',
  status: 'SELF_DECLARED',
  max_points: 8,
  achievement: 0.84,
  evidence_multiplier: 0.7,
  verified_points: 4.7,
  measurable_value: 62,
  measurable_unit: 'percent',
};

test('auditor checklist covers the eight decision bases', () => {
  assert.equal(AUDITOR_CHECKLIST.length, 8);
  assert.deepEqual(CHECKLIST_KEYS, [
    'correct_hotel',
    'issuer_independence',
    'valid_recent_date',
    'evidence_supports_claim',
    'measurable_value_clear',
    'no_contradiction_mismatch',
    'no_duplicate_reuse',
    'value_plausible',
  ]);
});

test('every decision requires reason and checklist submission', () => {
  const missingReason = normalizeAuditorDecision({ decision: 'reject', checklist: allChecked }, claim);
  assert.equal(missingReason.ok, false);
  assert.match(missingReason.errors.join(' '), /reason\/note/);

  const missingChecklist = normalizeAuditorDecision({ decision: 'reject', reason: 'Evidence contradicts claim.' }, claim);
  assert.equal(missingChecklist.ok, false);
  assert.match(missingChecklist.errors.join(' '), /checklist/);
});

test('approval is blocked by failed checklist unless override reason is given', () => {
  const checklist = { ...allChecked, no_contradiction_mismatch: false };
  const blocked = normalizeAuditorDecision({
    decision: 'approve', reason: 'Checked the invoice and period.', checklist,
  }, claim);
  assert.equal(blocked.ok, false);
  assert.match(blocked.errors.join(' '), /Approval is blocked/);

  const overridden = normalizeAuditorDecision({
    decision: 'approve',
    reason: 'Checked the invoice and period.',
    checklist,
    override_reason: 'Mismatch was resolved by corrected supplier letter.',
  }, claim);
  assert.equal(overridden.ok, true);
  assert.deepEqual(overridden.value.failed_checks, ['no_contradiction_mismatch']);
});

test('corrected approval validates value and unit', () => {
  const good = normalizeAuditorDecision({
    decision: 'approve_corrected', reason: 'Auditor corrected solar share from invoice.',
    checklist: allChecked, corrected_value: 55, corrected_unit: 'percent',
  }, claim);
  assert.equal(good.ok, true);

  const badPercent = normalizeAuditorDecision({
    decision: 'approve_corrected', reason: 'Auditor corrected solar share.',
    checklist: allChecked, corrected_value: 140, corrected_unit: 'percent',
  }, claim);
  assert.equal(badPercent.ok, false);

  const wrongUnit = normalizeAuditorDecision({
    decision: 'approve_corrected', reason: 'Auditor corrected solar share.',
    checklist: allChecked, corrected_value: 4200, corrected_unit: 'kwh',
  }, claim);
  assert.equal(wrongUnit.ok, false);
});

test('downgrade multiplier and evidence request message are validated', () => {
  const downgrade = normalizeAuditorDecision({
    decision: 'downgrade', reason: 'Only hotel record supplied.',
    checklist: allChecked, downgrade_multiplier: 0.2,
  }, claim);
  assert.equal(downgrade.ok, true);
  assert.equal(downgrade.value.downgrade_multiplier, 0.2);

  const badDowngrade = normalizeAuditorDecision({
    decision: 'downgrade', reason: 'Only hotel record supplied.',
    checklist: allChecked, downgrade_multiplier: 0.9,
  }, claim);
  assert.equal(badDowngrade.ok, false);

  const request = normalizeAuditorDecision({
    decision: 'request_more_evidence', reason: 'Invoice period is unclear.',
    checklist: allChecked,
  }, claim);
  assert.equal(request.ok, false);
  assert.match(request.errors.join(' '), /hotel_message/);
});

test('decision previews show status, multiplier, points and delta', () => {
  const previews = decisionPreviews(claim);
  assert.equal(previews.approve.status, 'VERIFIED');
  assert.equal(previews.approve.evidence_multiplier, 1);
  assert.equal(previews.approve.verified_points, 6.72);
  assert.equal(previews.reject.verified_points, 0);
  assert.equal(previews.request_more_evidence.review_state, 'needs_evidence');
  assert.equal(previewDecision(claim, {
    decision: 'approve_corrected', corrected_value: 20, corrected_unit: 'percent',
  }).achievement, 0.48);
});

test('scoring applies corrected, downgrade and request-more decisions', () => {
  const corrected = analyseDocuments({
    ...sampleHotels.average,
    auditorDecisions: {
      waste_segregation: {
        decision: 'approve_corrected', corrected_value: 45, corrected_unit: 'percent',
        reason: 'Corrected from receipt.', checklist: allChecked,
      },
    },
  });
  const correctedClaim = corrected.claims.find((item) => item.indicator_id === 'waste_segregation');
  assert.equal(correctedClaim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(correctedClaim.measurable_value, 45);
  assert.equal(correctedClaim.evidence_multiplier, 1);
  assert.equal(correctedClaim.auditor_review_state, 'decided');

  const downgraded = analyseDocuments({
    ...sampleHotels.average,
    auditorDecisions: {
      waste_segregation: {
        decision: 'downgrade', downgrade_multiplier: 0.2,
        reason: 'Weak evidence.', checklist: allChecked,
      },
    },
  });
  const downgradedClaim = downgraded.claims.find((item) => item.indicator_id === 'waste_segregation');
  assert.equal(downgradedClaim.evidence_multiplier, 0.2);
  assert.equal(downgradedClaim.auditor_review_state, 'decided');

  const requested = analyseDocuments({
    ...sampleHotels.average,
    auditorDecisions: {
      waste_segregation: {
        decision: 'request_more_evidence',
        reason: 'Receipt date unclear.',
        hotel_message: 'Please upload the current waste receipt.',
        checklist: allChecked,
      },
    },
  });
  const requestedClaim = requested.claims.find((item) => item.indicator_id === 'waste_segregation');
  assert.equal(requestedClaim.auditor_reviewed, false);
  assert.equal(requestedClaim.auditor_review_state, 'needs_evidence');
  assert.equal(requestedClaim.evidence_request_message, 'Please upload the current waste receipt.');
  assert.ok(requestedClaim.flags.includes('NEEDS_EVIDENCE'));
});

test('claims carry auditor evidence metadata without full document hash', () => {
  const result = analyseDocuments(sampleHotels.good);
  const withEvidence = result.claims.find((item) => item.evidence_file_name);
  assert.ok(withEvidence.evidence_organization);
  assert.ok(withEvidence.evidence_document_type);
  assert.ok(Array.isArray(withEvidence.evidence_dates));
  assert.ok(!withEvidence.evidence_document_hash_short || withEvidence.evidence_document_hash_short.length <= 12);
});
