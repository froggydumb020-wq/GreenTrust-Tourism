import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAuditorDecision, CHECKLIST_KEYS } from '../src/phase2/auditor-decision.js';
import {
  compareEvidenceSnapshots,
  credentialHoldDecision,
  evidenceSnapshot,
  normalizeEvidenceRequest,
  requestOutcomeForDecision,
  requestTiming,
} from '../src/phase2/evidence-request.js';

const allChecked = Object.fromEntries(CHECKLIST_KEYS.map((key) => [key, true]));
const claim = { indicator_id: 'renewable_energy', measurable_value: 62, measurable_unit: 'percent' };

test('structured evidence request defaults to 14 days and validates exact ask', () => {
  const now = new Date('2026-12-19T00:00:00Z');
  const ok = normalizeEvidenceRequest({
    request_category: 'recent_bill',
    requested_document: 'December 2026 electricity bill with meter number and solar kWh',
    hotel_message: 'Upload the December 2026 electricity bill showing hotel name, meter number, total kWh and solar generation.',
    priority: 'normal',
  }, now);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.deadline_days, 14);
  assert.equal(ok.value.due_at.toISOString(), '2027-01-02T00:00:00.000Z');
  assert.equal(ok.value.credential_hold, false);

  const bad = normalizeEvidenceRequest({
    request_category: 'vague',
    requested_document: 'proof',
    hotel_message: 'send',
    priority: 'urgent',
    deadline_days: 10,
  }, now);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 5);
});

test('high priority automatically creates credential hold', () => {
  const result = normalizeEvidenceRequest({
    request_category: 'contradiction',
    requested_document: 'Corrected third-party audit report for December 2026',
    hotel_message: 'Upload a corrected third-party audit report resolving the plastic contradiction.',
    priority: 'high',
    deadline_days: 7,
    credential_hold: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.credential_hold, true);
});

test('auditor request decision carries structured request fields', () => {
  const result = normalizeAuditorDecision({
    decision: 'request_more_evidence',
    reason: 'Solar invoice period and meter identity are unclear.',
    checklist: allChecked,
    request_category: 'recent_bill',
    requested_document: 'December 2026 solar invoice with meter number',
    hotel_message: 'Upload the December 2026 solar invoice showing Azure Mornings, meter number and generated kWh.',
    priority: 'high',
    deadline_days: 30,
    credential_hold: true,
  }, claim);
  assert.equal(result.ok, true);
  assert.equal(result.value.evidence_request.category, 'recent_bill');
  assert.equal(result.value.evidence_request.deadline_days, 30);
  assert.equal(result.value.evidence_request.credential_hold, true);
});

test('request timing identifies due soon, due today and overdue', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  assert.equal(requestTiming({ status: 'open', due_at: '2026-12-21T12:00:00Z' }, now).reminder_stage, 'due_soon');
  assert.equal(requestTiming({ status: 'open', due_at: '2026-12-20T00:00:00Z' }, now).reminder_stage, 'due_today');
  const overdue = requestTiming({ status: 'open', due_at: '2026-12-18T12:00:00Z' }, now);
  assert.equal(overdue.overdue, true);
  assert.equal(overdue.reminder_stage, 'overdue');
  assert.equal(requestTiming({ status: 'fulfilled', due_at: '2026-12-18T12:00:00Z' }, now).overdue, false);
});

test('credential hold policy blocks hold/high and upgrades, allows provisional non-hold', () => {
  const hold = credentialHoldDecision({
    requests: [{ status: 'open', priority: 'normal', credential_hold: true }],
    proposedLevel: 'Silver',
  });
  assert.equal(hold.allowed, false);
  assert.equal(hold.reason, 'credential_hold');

  const upgrade = credentialHoldDecision({
    requests: [{ status: 'under_review', priority: 'normal', credential_hold: false }],
    currentLevel: 'Silver',
    proposedLevel: 'Gold',
  });
  assert.equal(upgrade.allowed, false);
  assert.equal(upgrade.reason, 'upgrade_blocked_open_requests');

  const provisional = credentialHoldDecision({
    requests: [{ status: 'open', priority: 'low', credential_hold: false }],
    currentLevel: 'Silver',
    proposedLevel: 'Silver',
  });
  assert.equal(provisional.allowed, true);
  assert.equal(provisional.provisional, true);

  const clear = credentialHoldDecision({ requests: [{ status: 'fulfilled', priority: 'critical', credential_hold: true }], proposedLevel: 'Gold' });
  assert.equal(clear.allowed, true);
  assert.equal(clear.provisional, false);
});

test('evidence comparison records old versus new value, document and points', () => {
  const before = evidenceSnapshot({
    claim_id: 'claim-1', indicator_id: 'renewable_energy', label: 'Renewable energy use',
    status: 'SELF_DECLARED', evidence_document_id: 'doc-old', evidence_file_name: 'Old.pdf',
    measurable_value: 62, measurable_unit: 'percent', verified_points: 4.7,
    flags: ['NEEDS_EVIDENCE'],
  });
  const after = evidenceSnapshot({
    claim_id: 'claim-1', indicator_id: 'renewable_energy', label: 'Renewable energy use',
    status: 'SELF_DECLARED', evidence_document_id: 'doc-new', evidence_file_name: 'New.pdf',
    measurable_value: 55, measurable_unit: 'percent', verified_points: 4.2,
    flags: ['EVIDENCE_SUBMITTED'],
  });
  const comparison = compareEvidenceSnapshots(before, after);
  assert.equal(comparison.document_changed, true);
  assert.equal(comparison.value_changed, true);
  assert.equal(comparison.points_delta, -0.5);
  assert.ok(comparison.changed_fields.some((item) => item.field === 'measurable_value' && item.before === 62 && item.after === 55));
});

test('auditor decisions map to request outcomes', () => {
  assert.equal(requestOutcomeForDecision('approve'), 'fulfilled');
  assert.equal(requestOutcomeForDecision('approve_corrected'), 'fulfilled');
  assert.equal(requestOutcomeForDecision('downgrade'), 'rejected');
  assert.equal(requestOutcomeForDecision('reject'), 'rejected');
  assert.equal(requestOutcomeForDecision('request_more_evidence'), null);
});
