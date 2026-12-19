export const EVIDENCE_REQUEST_CATEGORIES = [
  'wrong_hotel',
  'expired',
  'unclear_value',
  'missing_issuer',
  'contradiction',
  'duplicate_reused',
  'recent_bill',
  'third_party_proof',
  'other',
];

export const EVIDENCE_REQUEST_CATEGORY_LABELS = {
  wrong_hotel: 'Evidence names the wrong hotel',
  expired: 'Evidence is expired or too old',
  unclear_value: 'Measurable value is unclear',
  missing_issuer: 'Issuer/source is missing',
  contradiction: 'Evidence contradicts the claim or another document',
  duplicate_reused: 'Duplicate or reused evidence',
  recent_bill: 'Recent bill/receipt required',
  third_party_proof: 'Third-party proof required',
  other: 'Other evidence issue',
};

export const EVIDENCE_REQUEST_PRIORITIES = ['low', 'normal', 'high', 'critical'];
export const EVIDENCE_REQUEST_STATUSES = [
  'open',
  'submitted',
  'under_review',
  'fulfilled',
  'rejected',
  'expired',
  'cancelled',
];
export const ACTIVE_EVIDENCE_REQUEST_STATUSES = ['open', 'submitted', 'under_review', 'expired'];
export const EVIDENCE_REQUEST_DEADLINE_DAYS = [7, 14, 30];
export const TIMEOUT_POLICY = 'auditor_decision_required';
export const TIMEOUT_POLICY_LABEL = 'After the deadline the request is marked expired and the auditor must downgrade, reject, or issue a new request. The score is not changed automatically without a recorded auditor decision.';
export const CREDENTIAL_HOLD_POLICY = 'Credential issue is blocked while a credential-hold or high/critical-priority evidence request is active. A credential upgrade is blocked while any evidence request is active. If only low/normal non-hold requests remain, an auditor may issue at the current or a lower level; the response is marked provisional and the open requests stay visible to hotel and auditor.';

const clean = (value, max = 1000) => String(value || '').trim().slice(0, max);
const LEVEL_RANK = { Incomplete: 0, Provisional: 1, Bronze: 2, Silver: 3, Gold: 4, Platinum: 5 };

export function normalizeEvidenceRequest(input = {}, now = new Date()) {
  const category = clean(input.request_category || input.category || 'other', 60);
  const requestedDocument = clean(input.requested_document, 500);
  const hotelMessage = clean(input.hotel_message, 1000);
  const priority = clean(input.priority || 'normal', 20);
  const deadlineDays = Number(input.deadline_days ?? 14);
  const credentialHold = input.credential_hold === true || ['high', 'critical'].includes(priority);
  const errors = [];

  if (!EVIDENCE_REQUEST_CATEGORIES.includes(category)) {
    errors.push(`request_category must be one of: ${EVIDENCE_REQUEST_CATEGORIES.join(', ')}`);
  }
  if (requestedDocument.length < 10) {
    errors.push('requested_document must name the exact document needed (at least 10 characters)');
  }
  if (hotelMessage.length < 10) {
    errors.push('hotel_message must explain exactly what the hotel should upload (at least 10 characters)');
  }
  if (!EVIDENCE_REQUEST_PRIORITIES.includes(priority)) {
    errors.push(`priority must be one of: ${EVIDENCE_REQUEST_PRIORITIES.join(', ')}`);
  }
  if (!EVIDENCE_REQUEST_DEADLINE_DAYS.includes(deadlineDays)) {
    errors.push(`deadline_days must be one of: ${EVIDENCE_REQUEST_DEADLINE_DAYS.join(', ')}`);
  }

  const createdAt = new Date(now);
  const dueAt = new Date(createdAt.getTime() + deadlineDays * 86400000);
  return {
    ok: errors.length === 0,
    errors,
    value: {
      category,
      category_label: EVIDENCE_REQUEST_CATEGORY_LABELS[category] || category,
      requested_document: requestedDocument,
      hotel_message: hotelMessage,
      priority,
      deadline_days: deadlineDays,
      due_at: dueAt,
      credential_hold: credentialHold,
      timeout_policy: TIMEOUT_POLICY,
    },
  };
}

export function requestTiming(request = {}, now = new Date()) {
  const due = request.due_at ? new Date(request.due_at) : null;
  if (!due || Number.isNaN(due.getTime())) {
    return { due_at: null, days_remaining: null, overdue: false, reminder_stage: null };
  }
  const msRemaining = due.getTime() - new Date(now).getTime();
  const daysRemaining = Math.ceil(msRemaining / 86400000);
  const active = ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status);
  let reminderStage = null;
  if (active && request.status === 'open') {
    if (msRemaining < 0) reminderStage = 'overdue';
    else if (daysRemaining <= 1) reminderStage = 'due_today';
    else if (daysRemaining <= 3) reminderStage = 'due_soon';
  }
  return {
    due_at: due.toISOString(),
    days_remaining: daysRemaining,
    overdue: active && msRemaining < 0,
    reminder_stage: reminderStage,
  };
}

export function isCredentialBlockingRequest(request = {}) {
  return ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status)
    && (request.credential_hold === true || ['high', 'critical'].includes(request.priority));
}

export function credentialHoldDecision({ requests = [], currentLevel = null, proposedLevel = null } = {}) {
  const active = requests.filter((request) => ACTIVE_EVIDENCE_REQUEST_STATUSES.includes(request.status));
  const blocking = active.filter(isCredentialBlockingRequest);
  const isUpgrade = currentLevel
    && (LEVEL_RANK[proposedLevel] ?? 0) > (LEVEL_RANK[currentLevel] ?? 0);
  if (blocking.length) {
    return {
      allowed: false,
      provisional: false,
      reason: 'credential_hold',
      message: 'Credential issue is blocked by an active credential-hold or high-priority evidence request.',
      active_requests: active,
      blocking_requests: blocking,
      policy: CREDENTIAL_HOLD_POLICY,
    };
  }
  if (isUpgrade && active.length) {
    return {
      allowed: false,
      provisional: false,
      reason: 'upgrade_blocked_open_requests',
      message: 'Credential upgrade is blocked while any evidence request is active.',
      active_requests: active,
      blocking_requests: active,
      policy: CREDENTIAL_HOLD_POLICY,
    };
  }
  return {
    allowed: true,
    provisional: active.length > 0,
    reason: active.length ? 'provisional_open_requests' : 'clear',
    message: active.length
      ? 'Credential may be issued at the current or a lower level as provisional while low/normal non-hold evidence requests remain open.'
      : 'No active evidence requests block credential issue.',
    active_requests: active,
    blocking_requests: [],
    policy: CREDENTIAL_HOLD_POLICY,
  };
}

export function evidenceSnapshot(claim = {}) {
  return {
    claim_id: claim.claim_id || null,
    indicator_id: claim.indicator_id || null,
    label: claim.label || null,
    status: claim.status || null,
    evidence_document_id: claim.evidence_document_id || null,
    evidence_file_name: claim.evidence_file_name || null,
    evidence_snippet: claim.evidence_snippet || null,
    evidence_organization: claim.evidence_organization || null,
    evidence_issuer: claim.evidence_issuer || null,
    evidence_period: claim.evidence_period || null,
    evidence_expiry_date: claim.evidence_expiry_date || null,
    source_type: claim.source_type || null,
    measurable_value: claim.measurable_value ?? null,
    measurable_unit: claim.measurable_unit || null,
    achievement: claim.achievement ?? null,
    evidence_multiplier: claim.evidence_multiplier ?? null,
    verified_points: claim.verified_points ?? null,
    max_points: claim.max_points ?? null,
    ai_confidence: claim.ai_confidence ?? null,
    ai_routing: claim.ai_routing || null,
    ai_routing_reason: claim.ai_routing_reason || null,
    flags: [...(claim.flags || [])],
    cross_document_checks: claim.cross_document_checks || [],
    evidence_document_hash_short: claim.evidence_document_hash_short || null,
  };
}

export function compareEvidenceSnapshots(before = {}, after = {}) {
  const fields = [
    'status', 'evidence_file_name', 'evidence_organization', 'evidence_issuer',
    'evidence_period', 'evidence_expiry_date', 'source_type', 'measurable_value',
    'measurable_unit', 'achievement', 'evidence_multiplier', 'verified_points',
    'ai_confidence', 'ai_routing',
  ];
  const changed = fields
    .filter((field) => JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null))
    .map((field) => ({ field, before: before?.[field] ?? null, after: after?.[field] ?? null }));
  return {
    before,
    after,
    changed_fields: changed,
    points_delta: Math.round(((after?.verified_points || 0) - (before?.verified_points || 0)) * 100) / 100,
    value_changed: before?.measurable_value !== after?.measurable_value
      || before?.measurable_unit !== after?.measurable_unit,
    document_changed: before?.evidence_document_id !== after?.evidence_document_id,
  };
}

export function requestOutcomeForDecision(decision) {
  if (['approve', 'approve_corrected'].includes(decision)) return 'fulfilled';
  if (['downgrade', 'reject'].includes(decision)) return 'rejected';
  return null;
}
