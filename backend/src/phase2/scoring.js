import crypto from 'node:crypto';

export const SCORING_VERSION = 'greentrust-scoring-v2';

// Deterministic achievement benchmarks (scoring v2).  A percentage claim is
// scored against a documented target share, so 62% renewable energy earns
// more than 10%: achievement = 0.30 + 0.70 * min(value / target, 1).
// Presence-only evidence (no measurable value) earns 0.70 achievement;
// a non-percentage measurement earns 0.90 (1.0 for consumption-measured
// indicators, where the measured value itself is the achievement).
export const PERCENT_ACHIEVEMENT_TARGETS = {
  renewable_energy: 80,
  energy_efficiency: 30,
  water_recycling: 60,
  rainwater_harvesting: 50,
  water_efficiency: 30,
  waste_segregation: 90,
  recycling_composting: 75,
  plastic_reduction: 90,
  food_waste: 50,
  local_sourcing: 75,
  certified_products: 75,
  local_employment: 75,
  staff_welfare: 90,
  community_culture: 50,
  management_training: 90,
  guest_engagement: 50,
};

export function achievementForClaim(indicatorId, measurableValue, unit, measurable) {
  const value = Number(measurableValue);
  const baseUnit = String(unit || '').split('/')[0];
  if (measurable && Number.isFinite(value) && baseUnit === 'percent') {
    const target = PERCENT_ACHIEVEMENT_TARGETS[indicatorId];
    const capped = Math.max(0, Math.min(100, value));
    if (target) return round2(0.30 + 0.70 * Math.min(capped / target, 1));
    return round2(0.45 + 0.55 * (capped / 100));
  }
  if (measurable) {
    return ['energy_consumption', 'water_consumption'].includes(indicatorId) ? 1 : 0.9;
  }
  return 0.7;
}

export const CLAIM_STATUS = {
  VERIFIED: 'VERIFIED',
  SELF_DECLARED: 'SELF_DECLARED',
  EXPIRED: 'EXPIRED',
  CONTRADICTED: 'CONTRADICTED',
  NOT_ENOUGH_EVIDENCE: 'NOT_ENOUGH_EVIDENCE',
};

export const CLAIM_STATUS_LABELS = {
  VERIFIED: 'Verified',
  SELF_DECLARED: 'Self-declared',
  EXPIRED: 'Expired',
  CONTRADICTED: 'Contradicted',
  NOT_ENOUGH_EVIDENCE: 'Not enough evidence',
};

export const EVIDENCE_MULTIPLIERS = {
  independent: 1.0,
  auditor: 1.0,
  third_party: 0.9,
  hotel_record: 0.7,
  self_declared: 0.4,
  expired: 0.2,
  contradicted: 0,
};

export const CATEGORIES = [
  {
    id: 'energy', label: 'Energy & emissions', weight: 25,
    indicators: [
      { id: 'renewable_energy', label: 'Renewable energy use', points: 8, keywords: ['solar', 'renewable energy', 'wind energy', 'biomass', 'geothermal'] },
      { id: 'energy_consumption', label: 'Energy consumption measured', points: 7, keywords: ['energy consumed', 'electricity consumption', 'energy consumption', 'kwh', 'electricity bill'] },
      { id: 'energy_efficiency', label: 'Energy efficiency measures', points: 4, keywords: ['energy efficiency', 'energy saving', 'led lighting', 'efficient lighting', 'energy conservation'] },
      { id: 'energy_monitoring', label: 'Energy monitoring / policy', points: 3, keywords: ['energy monitoring', 'energy management', 'energy policy', 'meter reading'] },
      { id: 'low_carbon_transport', label: 'Low-carbon transport', points: 3, keywords: ['ev charging', 'electric vehicle', 'bicycle', 'low-carbon transport', 'carbon reduction'] },
    ],
  },
  {
    id: 'water', label: 'Water', weight: 20,
    indicators: [
      { id: 'water_consumption', label: 'Water consumption measured', points: 6, keywords: ['water consumed', 'water consumption', 'water usage', 'water bill', 'kilolitre', 'kiloliter'] },
      { id: 'water_recycling', label: 'Water recycling / reuse', points: 5, keywords: ['water recycling', 'wastewater treatment', 'water reuse', 'sewage treatment', 'effluent treatment'] },
      { id: 'rainwater_harvesting', label: 'Rainwater harvesting', points: 4, keywords: ['rainwater harvesting', 'rainwater'] },
      { id: 'water_efficiency', label: 'Water-saving fixtures / linen reuse', points: 3, keywords: ['water saving', 'water efficiency', 'low-flow', 'linen reuse', 'towel reuse'] },
      { id: 'water_monitoring', label: 'Water monitoring', points: 2, keywords: ['water monitoring', 'water meter', 'leak detection', 'water management'] },
    ],
  },
  {
    id: 'waste', label: 'Waste & plastic', weight: 20,
    indicators: [
      { id: 'waste_segregation', label: 'Waste segregation', points: 5, keywords: ['waste segregation', 'segregated waste', 'separate bins'] },
      { id: 'recycling_composting', label: 'Recycling / composting', points: 5, keywords: ['recycling', 'recycled', 'composting', 'compost'] },
      { id: 'plastic_reduction', label: 'Single-use plastic reduction', points: 5, keywords: ['plastic-free', 'plastic free', 'single-use plastic', 'no plastic bottles', 'plastic reduction'] },
      { id: 'food_waste', label: 'Food-waste reduction', points: 3, keywords: ['food waste', 'food donation', 'waste reduction'] },
      { id: 'safe_waste_disposal', label: 'Safe / authorised waste disposal', points: 2, keywords: ['waste collection', 'authorised waste', 'authorized waste', 'hazardous waste', 'waste disposal'] },
    ],
  },
  {
    id: 'sourcing', label: 'Food & local sourcing', weight: 15,
    indicators: [
      { id: 'local_sourcing', label: 'Local sourcing', points: 6, keywords: ['local sourcing', 'locally sourced', 'local suppliers', 'local produce', 'local food'] },
      { id: 'certified_products', label: 'Certified / responsible products', points: 4, keywords: ['certified products', 'fair trade', 'responsible sourcing', 'sustainable procurement', 'green procurement'] },
      { id: 'seasonal_menu', label: 'Seasonal menu', points: 2, keywords: ['seasonal menu', 'seasonal produce'] },
      { id: 'supplier_policy', label: 'Supplier policy', points: 3, keywords: ['supplier policy', 'supplier code', 'ethical sourcing', 'supply chain policy'] },
    ],
  },
  {
    id: 'community', label: 'Community & staff welfare', weight: 10,
    indicators: [
      { id: 'local_employment', label: 'Local employment', points: 4, keywords: ['local employment', 'local staff', 'local hiring', 'employees from local'] },
      { id: 'staff_welfare', label: 'Fair wages / staff training', points: 3, keywords: ['fair wages', 'staff training', 'employee training', 'staff welfare'] },
      { id: 'community_culture', label: 'Community & cultural support', points: 3, keywords: ['community engagement', 'local community', 'cultural heritage', 'community support', 'local artisans'] },
    ],
  },
  {
    id: 'management', label: 'Sustainability management', weight: 10,
    indicators: [
      { id: 'sustainability_policy', label: 'Sustainability / environmental policy', points: 2, keywords: ['sustainability policy', 'environmental policy', 'environmental management'] },
      { id: 'legal_compliance', label: 'Legal compliance / licence', points: 2, keywords: ['legal compliance', 'operating licence', 'operating license', 'environmental compliance', 'licence number', 'license number'] },
      { id: 'management_training', label: 'Staff sustainability training', points: 2, keywords: ['sustainability training', 'environmental training', 'staff awareness'] },
      { id: 'guest_engagement', label: 'Guest engagement', points: 2, keywords: ['guest engagement', 'guest awareness', 'guests are encouraged', 'visitor education'] },
      { id: 'reporting_improvement', label: 'Reporting & improvement plan', points: 2, keywords: ['sustainability report', 'improvement plan', 'annual review', 'sustainability targets', 'monitoring and reporting'] },
    ],
  },
];


// Defence in depth: the backend re-checks processor auto-accept routing
// before any claim can become VERIFIED.  A stale/unsafe processor payload
// is downgraded to auditor review with capped credit.
export function autoAcceptSafetyCheck(aiClaim, evidence) {
  const failures = [];
  const flags = Array.isArray(aiClaim?.flags) ? aiClaim.flags : [];
  const scores = aiClaim?.entailment?.scores || {};
  const measurable = aiClaim?.measurable_value !== null && aiClaim?.measurable_value !== undefined;
  if (aiClaim?.routing !== 'auto_accept_candidate') failures.push('routing is not auto-accept');
  if (!evidence || evidence.multiplier < 0.9) failures.push('evidence source is not independent/third-party');
  if (Number(aiClaim?.confidence ?? 0) < 0.80) failures.push('confidence below 0.80');
  if (Number(aiClaim?.classifier_probability ?? 0) < 0.75) failures.push('classifier probability below 0.75');
  if (aiClaim?.entailment?.label !== 'entailment') failures.push('entailment label is not entailment');
  if (Number(scores.entailment ?? 0) < 0.80) failures.push('entailment score below 0.80');
  if (Number(scores.neutral ?? 1) > 0.20) failures.push('neutral score above 0.20');
  if (Number(scores.contradiction ?? 1) > 0.10) failures.push('contradiction score above 0.10');
  if (aiClaim?.semantic_calibrated !== null && aiClaim?.semantic_calibrated !== undefined
      && Number(aiClaim.semantic_calibrated) < 0.50) failures.push('semantic match below 0.50');
  if (aiClaim?.source_quality !== null && aiClaim?.source_quality !== undefined
      && Number(aiClaim.source_quality) < 0.90) failures.push('source quality below 0.90');
  if (flags.some((flag) => ['VAGUE_CLAIM', 'AI_CONTRADICTION', 'ANOMALY_REVIEW'].includes(flag))) {
    failures.push('claim has vague/contradiction/anomaly flag');
  }
  if (aiClaim?.safety_gates && aiClaim.safety_gates.passed !== true) {
    failures.push('processor safety gates did not pass');
  }
  if (!measurable) {
    const strongPresence = (evidence?.source_type === 'independent'
      && Number(aiClaim?.confidence ?? 0) >= 0.88
      && Number(aiClaim?.classifier_probability ?? 0) >= 0.85
      && Number(scores.entailment ?? 0) >= 0.85
      && (aiClaim?.semantic_calibrated === null || aiClaim?.semantic_calibrated === undefined
        || Number(aiClaim.semantic_calibrated) >= 0.70))
      || (evidence?.source_type === 'third_party'
        && Number(aiClaim?.confidence ?? 0) >= 0.93
        && Number(aiClaim?.classifier_probability ?? 0) >= 0.93
        && Number(scores.entailment ?? 0) >= 0.90
        && (aiClaim?.semantic_calibrated === null || aiClaim?.semantic_calibrated === undefined
          || Number(aiClaim.semantic_calibrated) >= 0.85));
    if (!strongPresence) failures.push('presence-only evidence is not strong independent/third-party evidence');
  }
  return { passed: failures.length === 0, failures };
}

const VAGUE_PHRASES = ['eco-friendly', 'eco friendly', 'green hotel', 'environmentally friendly', 'sustainable hotel', 'we care for nature', 'best green practices'];
const MEASUREMENT_RE = /(\d[\d,]*(?:\.\d+)?)\s*(%|per\s*cent|percent|percentage\s+points?|kwh|mwh|kw|mw|kl|kilolitres?|kiloliters?|m3|m³|cubic\s+metres?|cubic\s+meters?|litres?|liters?|kg|tonnes?|tons?|rooms?|staff|employees|suppliers|bins?)(?![a-z])/i;

// Find a measurement in the sentence containing the keyword (legacy path),
// preferring a percentage so achievement scoring can use the share value.
function legacyMeasurement(text, keyword) {
  const sentences = String(text || '').split(/(?<=[.!?])\s+|\n+/);
  const sentence = sentences.find((line) => line.toLowerCase().includes(keyword.toLowerCase())) || '';
  const percent = sentence.match(/(\d[\d,]*(?:\.\d+)?)\s*(%|per\s*cent|percent)(?![a-z])/i);
  if (percent) return { value: Number(percent[1].replace(/,/g, '')), unit: 'percent', measurable: true };
  const other = sentence.match(MEASUREMENT_RE);
  if (other) return { value: Number(other[1].replace(/,/g, '')), unit: other[2].toLowerCase(), measurable: true };
  return { value: null, unit: null, measurable: false };
}
const DATE_RE = /\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b|\b(0?[1-9]|[12]\d|3[01])[-/](0?[1-9]|1[0-2])[-/](20\d{2})\b|\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/gi;
const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };

export function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalize(value = '') {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function meaningfulTokens(value = '') {
  const stop = new Set(['hotel', 'hotels', 'resort', 'the', 'and', 'of', 'private', 'limited', 'ltd', 'pvt']);
  return normalize(value).split(' ').filter((token) => token.length > 2 && !stop.has(token));
}

export function namesMatch(hotelName, organization) {
  if (!hotelName || !organization) return true;
  const hotelTokens = meaningfulTokens(hotelName);
  const orgTokens = new Set(meaningfulTokens(organization));
  if (!hotelTokens.length || !orgTokens.size) return true;
  const overlap = hotelTokens.filter((token) => orgTokens.has(token)).length;
  return overlap / hotelTokens.length >= 0.5;
}

export function parseEvidenceDates(text = '', structured = {}) {
  const candidates = [...(structured.dates || []), text];
  const dates = [];
  for (const candidate of candidates) {
    const source = String(candidate);
    for (const match of source.matchAll(DATE_RE)) {
      let date;
      if (match[1]) date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
      else if (match[4]) date = new Date(Date.UTC(Number(match[6]), Number(match[5]) - 1, Number(match[4])));
      else if (match[7]) date = new Date(Date.UTC(Number(match[8]), MONTHS[match[7].toLowerCase()], 1));
      if (date && !Number.isNaN(date.getTime())) dates.push(date);
    }
  }
  return dates.sort((a, b) => a - b);
}

function expiryDate(text, structured) {
  const lower = String(text || '').toLowerCase();
  const expiryMatch = lower.match(/(?:expiry|expires|valid until|valid till|valid through)[^\n]{0,40}/);
  if (expiryMatch) {
    const dates = parseEvidenceDates(expiryMatch[0], {});
    if (dates.length) return dates[dates.length - 1];
  }
  const keyData = structured?.key_data || {};
  for (const [key, value] of Object.entries(keyData)) {
    if (/expir|valid/.test(key.toLowerCase())) {
      const dates = parseEvidenceDates(String(value), {});
      if (dates.length) return dates[dates.length - 1];
    }
  }
  return null;
}

export function classifyEvidence(document) {
  const structured = document.structured_data || {};
  const text = `${document.file_name || ''} ${structured.document_type || ''} ${structured.title || ''} ${document.extracted_text || ''}`.toLowerCase();
  if (/(certificate|certified by|auditor|audit report|iso 14001|gstc|licence|license)/.test(text)) {
    return { source_type: 'independent', multiplier: EVIDENCE_MULTIPLIERS.independent };
  }
  if (/(bill|invoice|receipt|utility statement|vendor|collection record)/.test(text)) {
    return { source_type: 'third_party', multiplier: EVIDENCE_MULTIPLIERS.third_party };
  }
  if (['png', 'jpg', 'jpeg'].includes(String(document.file_type || '').toLowerCase()) || /(photo|log book|register|record)/.test(text)) {
    return { source_type: 'hotel_record', multiplier: EVIDENCE_MULTIPLIERS.hotel_record };
  }
  return { source_type: 'self_declared', multiplier: EVIDENCE_MULTIPLIERS.self_declared };
}

function evidenceAgeDays(document, dates, now) {
  const explicit = dates.length ? dates[dates.length - 1] : null;
  const fallback = document.uploaded_at || document.processed_at;
  const date = explicit || (fallback ? new Date(fallback) : null);
  if (!date || Number.isNaN(date.getTime())) return null;
  return Math.max(0, Math.floor((now - date) / 86400000));
}

function isExpired(document, text, structured, dates, now) {
  const expiry = expiryDate(text, structured);
  if (expiry) return expiry < now;
  const type = `${document.file_name || ''} ${structured.document_type || ''}`.toLowerCase();
  const latest = dates.length ? dates[dates.length - 1] : null;
  if (!latest) return false;
  const ageDays = (now - latest) / 86400000;
  if (/(bill|invoice|receipt|statement)/.test(type)) return ageDays > 365;
  if (/(certificate|licence|license)/.test(type)) return ageDays > 730;
  return false;
}

function snippetFor(text, keyword) {
  const lower = text.toLowerCase();
  const index = lower.indexOf(keyword.toLowerCase());
  if (index < 0) return '';
  return text.slice(Math.max(0, index - 70), Math.min(text.length, index + keyword.length + 110)).replace(/\s+/g, ' ').trim();
}

export function analyseDocuments({ hotel, documents = [], otherHotelDocumentHashes = new Set(), auditorDecisions = {}, now = new Date() }) {
  const processed = documents.filter((doc) => !doc.status || doc.status === 'PROCESSED' || doc.status === 'Processed');
  const hashCounts = new Map();
  for (const doc of processed) {
    if (doc.document_hash) hashCounts.set(doc.document_hash, (hashCounts.get(doc.document_hash) || 0) + 1);
  }

  const flags = [];
  const prepared = processed.map((document) => {
    const structured = document.structured_data || {};
    const text = [document.extracted_text || '', structured.summary || '', ...(structured.key_commitments || []), ...(structured.key_excerpts || [])].join('\n');
    const dates = parseEvidenceDates(text, structured);
    const expired = isExpired(document, text, structured, dates, now);
    const duplicate = Boolean(document.document_hash && ((hashCounts.get(document.document_hash) || 0) > 1 || otherHotelDocumentHashes.has(document.document_hash)));
    const mismatch = !namesMatch(hotel?.hotel_name, structured.organization);
    const evidence = classifyEvidence({ ...document, extracted_text: text });
    const aiAnalysis = structured.ai_analysis || null;
    for (const anomaly of aiAnalysis?.document_ai?.anomaly_flags || []) {
      flags.push({
        code: 'ANOMALY_REVIEW', severity: anomaly.severity || 'minor',
        document_id: document.document_id,
        message: anomaly.message || `${document.file_name} has an anomalous measurement for auditor review.`,
      });
    }
    if (expired) flags.push({ code: 'EXPIRED_EVIDENCE', severity: 'major', document_id: document.document_id, message: `${document.file_name} appears expired or too old.` });
    if (duplicate) flags.push({ code: 'DUPLICATE_DOCUMENT', severity: 'major', document_id: document.document_id, message: `${document.file_name} has the same hash as another submitted document.` });
    if (mismatch) flags.push({ code: 'HOTEL_NAME_MISMATCH', severity: 'major', document_id: document.document_id, message: `${document.file_name} names “${structured.organization}”, which does not match ${hotel?.hotel_name}.` });
    return { document, structured, text, lower: text.toLowerCase(), dates, expired, duplicate, mismatch, evidence, aiAnalysis, age_days: evidenceAgeDays(document, dates, now) };
  });

  const claims = [];
  const categoryBreakdown = [];

  for (const category of CATEGORIES) {
    let categoryPoints = 0;
    let categoryAssessed = 0;
    let foundInCategory = 0;

    for (const indicator of category.indicators) {
      const matches = [];

      // Preferred path: hybrid AI claims from the processor.  AI supplies
      // claim candidates + confidence/entailment signals; deterministic
      // evidence and scoring rules below still decide status and points.
      for (const item of prepared) {
        const aiClaims = (item.aiAnalysis?.claims || []).filter(
          (claim) => claim.indicator_id === indicator.id,
        );
        for (const aiClaim of aiClaims) {
          const measurable = aiClaim.measurable_value !== null && aiClaim.measurable_value !== undefined;
          const aiFlags = Array.isArray(aiClaim.flags) ? aiClaim.flags : [];
          const vague = aiFlags.includes('VAGUE_CLAIM');
          const confidence = Number(aiClaim.confidence ?? 0);
          const contradictionScore = Number(aiClaim.entailment?.scores?.contradiction ?? 0);
          const contradicted = aiClaim.entailment?.label === 'contradiction' && contradictionScore >= 0.55;
          const safety = autoAcceptSafetyCheck(aiClaim, item.evidence);
          const effectiveRouting = aiClaim.routing === 'auto_accept_candidate' && !safety.passed
            ? 'auditor_review'
            : aiClaim.routing;
          const routingReason = effectiveRouting !== aiClaim.routing
            ? `Routed to auditor: backend auto-accept safety downgrade (${safety.failures.join('; ')}).`
            : (aiClaim.routing_reason || null);
          let multiplier = item.evidence.multiplier;
          let status = safety.passed
            ? CLAIM_STATUS.VERIFIED
            : CLAIM_STATUS.SELF_DECLARED;
          if (contradicted) {
            multiplier = EVIDENCE_MULTIPLIERS.contradicted;
            status = CLAIM_STATUS.CONTRADICTED;
          } else if (confidence < 0.5 || effectiveRouting === 'insufficient_evidence') {
            status = CLAIM_STATUS.NOT_ENOUGH_EVIDENCE;
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.self_declared);
          } else if (effectiveRouting === 'auditor_review') {
            // Human review required: cap credit until an auditor decides.
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.hotel_record);
            if (status === CLAIM_STATUS.VERIFIED) status = CLAIM_STATUS.SELF_DECLARED;
          }
          if (item.expired && !contradicted) {
            multiplier = EVIDENCE_MULTIPLIERS.expired;
            status = CLAIM_STATUS.EXPIRED;
          }
          if ((item.mismatch || item.duplicate) && !contradicted) {
            if (status !== CLAIM_STATUS.EXPIRED) status = CLAIM_STATUS.NOT_ENOUGH_EVIDENCE;
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.self_declared);
          }
          if (vague && !contradicted) {
            if (status !== CLAIM_STATUS.EXPIRED) status = CLAIM_STATUS.NOT_ENOUGH_EVIDENCE;
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.self_declared);
          }
          const achievement = achievementForClaim(indicator.id, aiClaim.measurable_value, aiClaim.unit, measurable);
          matches.push({
            item, keyword: null, aiClaim, measurable, vague, multiplier, status, achievement,
            effectiveRouting, routingReason, safety,
            verified_points: indicator.points * achievement * multiplier,
          });
        }
      }

      // Legacy fallback for documents processed before ai_analysis existed.
      if (!matches.length) {
        for (const item of prepared) {
          const keyword = indicator.keywords.find((word) => item.lower.includes(word));
          if (!keyword) continue;
          const legacy = legacyMeasurement(item.text, keyword);
          const measurable = legacy.measurable || (item.structured.measurements || []).length > 0;
          const vague = !measurable && VAGUE_PHRASES.some((phrase) => item.lower.includes(phrase));
          // Keyword fallback has no AI entailment/safety signals, so it can
          // never auto-verify; credit is capped until auditor approval.
          let multiplier = Math.min(item.evidence.multiplier, EVIDENCE_MULTIPLIERS.hotel_record);
          let status = CLAIM_STATUS.SELF_DECLARED;
          if (item.expired) { multiplier = EVIDENCE_MULTIPLIERS.expired; status = CLAIM_STATUS.EXPIRED; }
          if (item.mismatch || item.duplicate) {
            if (status !== CLAIM_STATUS.EXPIRED) status = CLAIM_STATUS.NOT_ENOUGH_EVIDENCE;
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.self_declared);
          }
          if (vague) {
            if (status !== CLAIM_STATUS.EXPIRED) status = CLAIM_STATUS.NOT_ENOUGH_EVIDENCE;
            multiplier = Math.min(multiplier, EVIDENCE_MULTIPLIERS.self_declared);
          }
          const achievement = achievementForClaim(indicator.id, legacy.value, legacy.unit, measurable);
          matches.push({
            item, keyword, aiClaim: null, measurable, vague, multiplier, status, achievement,
            legacy_value: legacy.value, legacy_unit: legacy.unit,
            effectiveRouting: 'legacy_keyword_fallback',
            routingReason: 'Routed to auditor: legacy keyword fallback has no AI auto-accept safety signals.',
            safety: { passed: false, failures: ['legacy keyword fallback'] },
            verified_points: indicator.points * achievement * multiplier,
          });
        }
      }

      if (!matches.length) continue;
      foundInCategory += 1;
      categoryAssessed += indicator.points;
      matches.sort((a, b) => b.verified_points - a.verified_points);
      const best = matches[0];
      const decision = auditorDecisions[indicator.id];
      let { multiplier, status } = best;
      let reviewed = false;
      if (decision === 'approve') { multiplier = EVIDENCE_MULTIPLIERS.auditor; status = CLAIM_STATUS.VERIFIED; reviewed = true; }
      if (decision === 'reject') { multiplier = EVIDENCE_MULTIPLIERS.contradicted; status = CLAIM_STATUS.CONTRADICTED; reviewed = true; }
      if (decision === 'downgrade') { multiplier = EVIDENCE_MULTIPLIERS.self_declared; status = CLAIM_STATUS.SELF_DECLARED; reviewed = true; }
      const verifiedPoints = round2(indicator.points * best.achievement * multiplier);
      categoryPoints += verifiedPoints;

      if (best.vague) {
        flags.push({ code: 'VAGUE_CLAIM', severity: 'minor', category: category.id, indicator_id: indicator.id, document_id: best.item.document.document_id, message: `“${indicator.label}” has no measurable value in the evidence.` });
      }
      if (best.aiClaim?.entailment?.label === 'contradiction') {
        flags.push({ code: 'AI_CONTRADICTION', severity: 'major', category: category.id, indicator_id: indicator.id, document_id: best.item.document.document_id, message: `AI entailment check found evidence contradicting “${indicator.label}”; auditor review required.` });
      }
      if (best.aiClaim && Number(best.aiClaim.confidence ?? 1) < 0.5) {
        flags.push({ code: 'LOW_AI_CONFIDENCE', severity: 'minor', category: category.id, indicator_id: indicator.id, document_id: best.item.document.document_id, message: `AI confidence for “${indicator.label}” is low; routed for auditor review.` });
      }

      const aiModelInfo = best.item.aiAnalysis?.document_ai?.model_info || {};
      claims.push({
        claim_key: indicator.id,
        indicator_id: indicator.id,
        category: category.id,
        category_label: category.label,
        label: indicator.label,
        claim_text: best.aiClaim?.evidence_snippet
          || best.item.structured.key_commitments?.find((line) => best.keyword && line.toLowerCase().includes(best.keyword))
          || indicator.label,
        status,
        status_label: CLAIM_STATUS_LABELS[status],
        evidence_document_id: best.item.document.document_id,
        evidence_file_name: best.item.document.file_name,
        evidence_snippet: best.aiClaim?.evidence_snippet || snippetFor(best.item.text, best.keyword || ''),
        evidence_reference: best.aiClaim?.evidence_reference || null,
        source_type: decision === 'approve' ? 'auditor' : best.item.evidence.source_type,
        evidence_multiplier: multiplier,
        achievement: best.achievement,
        max_points: indicator.points,
        verified_points: verifiedPoints,
        measurable: best.measurable,
        measurable_value: best.aiClaim?.measurable_value ?? best.legacy_value ?? null,
        measurable_unit: best.aiClaim?.unit ?? best.legacy_unit ?? null,
        evidence_age_days: best.item.age_days,
        auditor_reviewed: reviewed,
        auditor_decision: decision || null,
        ai_confidence: best.aiClaim ? Number(best.aiClaim.confidence ?? 0) : null,
        ai_routing: best.effectiveRouting || best.aiClaim?.routing || 'legacy_keyword_fallback',
        ai_routing_reason: best.routingReason || best.aiClaim?.routing_reason || null,
        ai_signals: best.aiClaim ? {
          semantic_similarity: best.aiClaim.semantic_similarity ?? null,
          semantic_calibrated: best.aiClaim.semantic_calibrated ?? null,
          classifier_probability: best.aiClaim.classifier_probability ?? null,
          entailment: best.aiClaim.entailment || null,
          embedding_backend: aiModelInfo.embedding_backend || best.item.aiAnalysis?.document_ai?.embedding_backend || null,
          classifier_version: aiModelInfo.classifier_version || best.item.aiAnalysis?.document_ai?.classifier_version || null,
          entailment_backend: aiModelInfo.entailment_backend || best.aiClaim.entailment?.backend || null,
          llm_provider: aiModelInfo.llm_provider || 'off',
          llm_status: aiModelInfo.llm_status || 'off',
          source_quality: best.aiClaim.source_quality ?? null,
          routing_reason: best.routingReason || best.aiClaim.routing_reason || null,
          safety_gates: best.aiClaim.safety_gates || null,
          backend_safety_check: best.safety || null,
        } : null,
        flags: [...new Set([
          ...(best.aiClaim?.flags || []),
          ...(best.item.expired ? ['EXPIRED_EVIDENCE'] : []),
          ...(best.item.duplicate ? ['DUPLICATE_DOCUMENT'] : []),
          ...(best.item.mismatch ? ['HOTEL_NAME_MISMATCH'] : []),
          ...(best.vague ? ['VAGUE_CLAIM'] : []),
          ...(best.effectiveRouting === 'auditor_review' ? ['AUDITOR_REVIEW'] : []),
          ...(best.aiClaim?.routing === 'auto_accept_candidate' && best.effectiveRouting === 'auditor_review' ? ['AUTO_ACCEPT_SAFETY_DOWNGRADE'] : []),
        ])],
      });
    }

    if (!foundInCategory) {
      flags.push({ code: 'MISSING_CATEGORY_EVIDENCE', severity: 'major', category: category.id, message: `No usable ${category.label} evidence was found.` });
    }
    categoryBreakdown.push({
      category: category.id,
      label: category.label,
      weight: category.weight,
      assessed_weight: categoryAssessed,
      verified_points: round2(Math.min(category.weight, categoryPoints)),
      claims_found: foundInCategory,
      indicators_total: category.indicators.length,
    });
  }

  const score = scoreClaims({ claims, categoryBreakdown, flags });
  return { claims, flags, score, scoring_version: SCORING_VERSION, analysed_at: now.toISOString() };
}

export function credentialLevel(performance, trust, coverage) {
  if (performance >= 90 && trust >= 90 && coverage >= 95) return 'Platinum';
  if (performance >= 80 && trust >= 85 && coverage >= 90) return 'Gold';
  if (performance >= 65 && trust >= 70 && coverage >= 80) return 'Silver';
  if (performance >= 50 && trust >= 60 && coverage >= 70) return 'Bronze';
  if (coverage < 60) return 'Incomplete';
  return 'Provisional';
}

export function scoreClaims({ claims = [], categoryBreakdown = [], flags = [] }) {
  const performance = round2(Math.min(100, categoryBreakdown.reduce((sum, item) => sum + item.verified_points, 0)));
  const assessedWeight = categoryBreakdown.reduce((sum, item) => sum + item.assessed_weight, 0);
  const coverage = round2(Math.min(100, assessedWeight));

  const completeness = coverage / 100 * 25;
  const sourceIndependence = claims.length
    ? claims.reduce((sum, claim) => sum + claim.evidence_multiplier, 0) / claims.length * 25
    : 0;
  const recencyValues = claims.map((claim) => {
    const age = claim.evidence_age_days;
    if (age === null || age === undefined) return 0.5;
    if (age <= 90) return 1;
    if (age <= 180) return 0.85;
    if (age <= 365) return 0.65;
    if (age <= 730) return 0.35;
    return 0.1;
  });
  const recency = recencyValues.length ? recencyValues.reduce((a, b) => a + b, 0) / recencyValues.length * 20 : 0;
  const penaltyByCode = { DUPLICATE_DOCUMENT: 5, HOTEL_NAME_MISMATCH: 5, AI_CONTRADICTION: 5, EXPIRED_EVIDENCE: 3, MISSING_CATEGORY_EVIDENCE: 2, ANOMALY_REVIEW: 2, VAGUE_CLAIM: 1, LOW_AI_CONFIDENCE: 1, AUDITOR_REVIEW: 0 };
  const consistencyPenalty = flags.reduce((sum, flag) => sum + (penaltyByCode[flag.code] || 1), 0);
  const consistency = Math.max(0, 20 - consistencyPenalty);
  const auditorVerification = claims.length
    ? claims.filter((claim) => claim.auditor_reviewed).length / claims.length * 10
    : 0;
  const trust = round2(Math.min(100, completeness + sourceIndependence + recency + consistency + auditorVerification));
  const greenTrustIndex = round2(0.7 * performance + 0.3 * trust);

  return {
    performance_score: performance,
    trust_score: trust,
    coverage_percent: coverage,
    green_trust_index: greenTrustIndex,
    credential_level: credentialLevel(performance, trust, coverage),
    category_breakdown: categoryBreakdown,
    trust_breakdown: {
      completeness: round2(completeness),
      source_independence: round2(sourceIndependence),
      recency: round2(recency),
      consistency: round2(consistency),
      auditor_verification: round2(auditorVerification),
    },
    scoring_version: SCORING_VERSION,
  };
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function canonicalHash(payload) {
  return crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
}

export function slugify(value = 'hotel') {
  return normalize(value).replace(/\s+/g, '-').slice(0, 60) || 'hotel';
}
