import { achievementForClaim, round2 } from './scoring.js';
import { normalizeEvidenceRequest } from './evidence-request.js';

export const AUDITOR_DECISIONS = [
  'approve',
  'approve_corrected',
  'downgrade',
  'request_more_evidence',
  'reject',
];

export const AUDITOR_CHECKLIST = [
  { key: 'correct_hotel', label: 'Evidence belongs to this hotel' },
  { key: 'issuer_independence', label: 'Issuer/source independence checked' },
  { key: 'valid_recent_date', label: 'Date/period is valid and recent' },
  { key: 'evidence_supports_claim', label: 'Evidence sentence supports the claim' },
  { key: 'measurable_value_clear', label: 'Measurable value is clear, or presence-only basis is acceptable' },
  { key: 'no_contradiction_mismatch', label: 'No unresolved contradiction or cross-document mismatch' },
  { key: 'no_duplicate_reuse', label: 'No duplicate or reused evidence' },
  { key: 'value_plausible', label: 'Value/quantity is plausible' },
];

export const CHECKLIST_KEYS = AUDITOR_CHECKLIST.map((item) => item.key);
export const DOWNGRADE_MULTIPLIERS = [0.7, 0.4, 0.2];
const ALLOWED_UNITS = new Set([
  'percent', '%', 'kwh', 'mwh', 'wh', 'kw', 'mw', 'litres', 'liters', 'kilolitres',
  'kiloliters', 'kl', 'm3', 'm³', 'kg', 'tonnes', 'tons', 'rooms', 'staff',
  'employees', 'suppliers', 'bins',
]);

function cleanText(value, max = 1000) {
  return String(value || '').trim().slice(0, max);
}

export function normalizeAuditorDecision(input = {}, claim = {}) {
  const decision = cleanText(input.decision, 40);
  const reason = cleanText(input.reason || input.note, 1000);
  const overrideReason = cleanText(input.override_reason, 1000);
  const hotelMessage = cleanText(input.hotel_message, 1000);
  const checklist = {};
  for (const key of CHECKLIST_KEYS) checklist[key] = input.checklist?.[key] === true;

  const errors = [];
  if (!AUDITOR_DECISIONS.includes(decision)) errors.push(`decision must be one of: ${AUDITOR_DECISIONS.join(', ')}`);
  if (reason.length < 5) errors.push('A reason/note of at least 5 characters is mandatory for every auditor decision');
  if (!input.checklist || typeof input.checklist !== 'object') {
    errors.push('The auditor checklist must be reviewed and submitted with the decision');
  }

  const failedChecks = CHECKLIST_KEYS.filter((key) => !checklist[key]);
  if (['approve', 'approve_corrected'].includes(decision) && failedChecks.length && overrideReason.length < 5) {
    errors.push(`Approval is blocked until all checklist items pass, or an override reason is provided. Failed: ${failedChecks.join(', ')}`);
  }

  let correctedValue = null;
  let correctedUnit = null;
  if (decision === 'approve_corrected') {
    correctedValue = Number(input.corrected_value);
    correctedUnit = cleanText(input.corrected_unit || claim.measurable_unit, 40).toLowerCase();
    if (!Number.isFinite(correctedValue) || correctedValue < 0) errors.push('corrected_value must be a finite number greater than or equal to 0');
    if (!correctedUnit || !ALLOWED_UNITS.has(correctedUnit)) errors.push('corrected_unit must be a recognised measurement unit');
    if (correctedUnit === '%') correctedUnit = 'percent';
    if (correctedUnit === 'percent' && correctedValue > 100) errors.push('A corrected percentage cannot exceed 100');
    if (claim.measurable_unit === 'percent' && correctedUnit !== 'percent') {
      errors.push('A percentage claim must be corrected using percent');
    }
  }

  let downgradeMultiplier = null;
  if (decision === 'downgrade') {
    downgradeMultiplier = Number(input.downgrade_multiplier ?? 0.4);
    if (!DOWNGRADE_MULTIPLIERS.includes(downgradeMultiplier)) {
      errors.push(`downgrade_multiplier must be one of: ${DOWNGRADE_MULTIPLIERS.join(', ')}`);
    }
  }

  let evidenceRequest = null;
  if (decision === 'request_more_evidence') {
    const normalizedRequest = normalizeEvidenceRequest({ ...input, hotel_message: hotelMessage });
    evidenceRequest = normalizedRequest.value;
    errors.push(...normalizedRequest.errors);
  }

  return {
    ok: errors.length === 0,
    errors,
    value: {
      decision,
      reason,
      note: reason,
      checklist,
      failed_checks: failedChecks,
      override_reason: overrideReason || null,
      hotel_message: decision === 'request_more_evidence' ? hotelMessage : null,
      corrected_value: correctedValue,
      corrected_unit: correctedUnit,
      downgrade_multiplier: downgradeMultiplier,
      evidence_request: evidenceRequest,
    },
  };
}

export function decisionState(decision) {
  if (decision === 'request_more_evidence') return 'needs_evidence';
  if (AUDITOR_DECISIONS.includes(decision)) return 'decided';
  return 'pending';
}

export function previewDecision(claim = {}, decisionInput = {}) {
  const decision = typeof decisionInput === 'string' ? decisionInput : decisionInput.decision;
  const maxPoints = Number(claim.max_points || 0);
  let achievement = Number(claim.achievement ?? 0.7);
  let multiplier = Number(claim.evidence_multiplier ?? 0.4);
  let status = claim.status || 'NOT_ENOUGH_EVIDENCE';
  let value = claim.measurable_value ?? null;
  let unit = claim.measurable_unit ?? null;

  if (decision === 'approve') {
    multiplier = 1;
    status = 'VERIFIED';
  } else if (decision === 'approve_corrected') {
    value = Number(decisionInput.corrected_value ?? value ?? 0);
    unit = decisionInput.corrected_unit || unit;
    achievement = achievementForClaim(claim.indicator_id, value, unit, true);
    multiplier = 1;
    status = 'VERIFIED';
  } else if (decision === 'downgrade') {
    multiplier = Number(decisionInput.downgrade_multiplier ?? 0.4);
    status = 'SELF_DECLARED';
  } else if (decision === 'reject') {
    multiplier = 0;
    status = 'CONTRADICTED';
  } else if (decision === 'request_more_evidence') {
    status = claim.status || 'NOT_ENOUGH_EVIDENCE';
  }

  const points = round2(maxPoints * achievement * multiplier);
  return {
    decision,
    status,
    measurable_value: value,
    measurable_unit: unit,
    achievement: round2(achievement),
    evidence_multiplier: multiplier,
    verified_points: points,
    points_delta: round2(points - Number(claim.verified_points || 0)),
    review_state: decisionState(decision),
  };
}

export function decisionPreviews(claim = {}) {
  return {
    approve: previewDecision(claim, { decision: 'approve' }),
    approve_corrected: previewDecision(claim, {
      decision: 'approve_corrected',
      corrected_value: claim.measurable_value ?? 0,
      corrected_unit: claim.measurable_unit || 'percent',
    }),
    downgrade: previewDecision(claim, { decision: 'downgrade', downgrade_multiplier: 0.4 }),
    request_more_evidence: previewDecision(claim, { decision: 'request_more_evidence' }),
    reject: previewDecision(claim, { decision: 'reject' }),
  };
}

export function claimSnapshot(claim = {}) {
  return {
    status: claim.status || null,
    measurable_value: claim.measurable_value ?? null,
    measurable_unit: claim.measurable_unit ?? null,
    achievement: claim.achievement ?? null,
    evidence_multiplier: claim.evidence_multiplier ?? null,
    verified_points: claim.verified_points ?? null,
    max_points: claim.max_points ?? null,
    auditor_decision: claim.auditor_decision || null,
    auditor_review_state: claim.auditor_review_state || (claim.auditor_reviewed ? 'decided' : 'pending'),
  };
}

export function scoreSnapshotSummary(score = {}) {
  if (!score) return null;
  return {
    performance_score: score.performance_score ?? null,
    trust_score: score.trust_score ?? null,
    coverage_percent: score.coverage_percent ?? null,
    green_trust_index: score.green_trust_index ?? null,
    credential_level: score.credential_level ?? null,
    scoring_version: score.scoring_version ?? null,
  };
}
