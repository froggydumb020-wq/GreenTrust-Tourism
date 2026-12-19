// Cross-document consistency checks for Phase 2.
//
// These checks compare evidence *between* documents for the same hotel.
// They are deterministic and explainable: a mismatch never silently picks
// the highest claim.  Scoring caps credit and routes the claim to an
// auditor until a human resolves which document is correct.

export const CROSS_DOCUMENT_POLICY = {
  version: 'cross-document-mismatch-v1',
  percent_tolerance_points: 10,
  percent_relative_tolerance: 0.15,
  absolute_relative_tolerance: 0.20,
  mutually_exclusive_tolerance_points: 2,
  quantity_tolerance_ratio: 0.02,
  max_trust_consistency_penalty: 12,
  value_mismatch_multiplier_cap: 0.7,
  contradiction_multiplier_cap: 0.4,
  quantity_multiplier_cap: 0.7,
  impossible_multiplier_cap: 0.4,
};

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9,
  oct: 10, nov: 11, dec: 12,
};

const UNIT_ALIASES = {
  '%': ['percent', 1], percent: ['percent', 1], percentage: ['percent', 1],
  'percentage points': ['percent', 1], 'per cent': ['percent', 1],
  kwh: ['kWh', 1], mwh: ['kWh', 1000], wh: ['kWh', 0.001],
  litre: ['litres', 1], litres: ['litres', 1], liter: ['litres', 1], liters: ['litres', 1],
  kl: ['litres', 1000], kilolitre: ['litres', 1000], kilolitres: ['litres', 1000],
  kiloliter: ['litres', 1000], kiloliters: ['litres', 1000],
  m3: ['litres', 1000], 'm³': ['litres', 1000],
  'cubic metre': ['litres', 1000], 'cubic metres': ['litres', 1000],
  'cubic meter': ['litres', 1000], 'cubic meters': ['litres', 1000],
  kg: ['kg', 1], kilogram: ['kg', 1], kilograms: ['kg', 1],
  tonne: ['kg', 1000], tonnes: ['kg', 1000], ton: ['kg', 1000], tons: ['kg', 1000],
  employee: ['employees', 1], employees: ['employees', 1], staff: ['employees', 1],
  room: ['rooms', 1], rooms: ['rooms', 1],
};

export function normalizeMeasurement(value, unit) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || !unit) return null;
  const [baseRaw, denominatorRaw] = String(unit).trim().split('/').map((part) => part.trim());
  const baseKey = baseRaw.toLowerCase().replace(/\s+/g, ' ');
  const alias = UNIT_ALIASES[baseKey];
  const baseUnit = alias ? alias[0] : baseKey;
  const factor = alias ? alias[1] : 1;
  const denominator = denominatorRaw
    ? denominatorRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    : null;
  return {
    value: Math.round(numeric * factor * 10000) / 10000,
    unit: denominator ? `${baseUnit}/${denominator}` : baseUnit,
    base_unit: baseUnit,
    denominator,
    raw_value: numeric,
    raw_unit: String(unit),
  };
}

export function extractPeriod(text = '') {
  const source = String(text || '');
  let match = source.match(/\b(?:period|month|billing period|reporting period)\s*[:\-]?\s*(20\d{2})[-/](0?[1-9]|1[0-2])\b/i)
    || source.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])(?:[-/](?:0?[1-9]|[12]\d|3[01]))?\b/);
  if (match) {
    const key = `${match[1]}-${String(match[2]).padStart(2, '0')}`;
    return { key, label: key, granularity: 'month' };
  }
  match = source.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(20\d{2})\b/i);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    const key = `${match[2]}-${String(month).padStart(2, '0')}`;
    return { key, label: `${match[1]} ${match[2]}`, granularity: 'month' };
  }
  match = source.match(/\b(?:FY|financial year)\s*(20\d{2})(?:\s*[-/]\s*(\d{2,4}))?\b/i);
  if (match) return { key: `FY${match[1]}${match[2] ? `-${match[2]}` : ''}`, label: match[0], granularity: 'financial_year' };
  match = source.match(/\bQ([1-4])\s*(20\d{2})\b/i);
  if (match) return { key: `${match[2]}-Q${match[1]}`, label: match[0], granularity: 'quarter' };
  match = source.match(/\b(?:in|for|during|year)\s+(20\d{2})\b/i);
  if (match) return { key: match[1], label: match[1], granularity: 'year' };
  return null;
}

const ADVERSE_PATTERNS = [
  /disposable (?:plastic )?(?:bottles?|cups?|cutlery).{0,40}(?:provided|used|supplied|available)/i,
  /single-use plastic.{0,40}(?:provided|used|supplied|available|in every room)/i,
  /(?:does not|do not|did not|never|no)\s+(?:recycle|segregate|compost|reuse|treat)/i,
  /(?:mixed|mixes|mixing) all waste|untreated (?:sewage|wastewater)|discharged (?:directly )?into/i,
  /(?:mostly|almost all|majority).{0,40}(?:imported|distant suppliers|outside the region)/i,
  /uncertified|unlicensed|expired (?:certificate|licence|license|consent|permit)/i,
  /diesel (?:shuttle|bus|vehicle)|only (?:a )?diesel/i,
  /landfill(?:ed)?\s+(?:most|all|majority)/i,
];

export function hasAdverseCue(text = '') {
  return ADVERSE_PATTERNS.some((pattern) => pattern.test(String(text || '')));
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function slug(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120);
}

function documentRef(item) {
  return {
    document_id: item.document.document_id || null,
    file_name: item.document.file_name || 'Unnamed document',
  };
}

function observationValue(observation) {
  if (!observation.normalized) return null;
  return {
    document_id: observation.item.document.document_id || null,
    file_name: observation.item.document.file_name || 'Unnamed document',
    value: observation.normalized.value,
    unit: observation.normalized.unit,
    raw_value: observation.normalized.raw_value,
    raw_unit: observation.normalized.raw_unit,
    period: observation.period?.label || null,
    snippet: observation.snippet || '',
  };
}

function makeCheck({
  code, severity = 'major', category = null, indicator = null, items = [],
  observations = [], values = null, snippets = null, explanation, auditorAction, penaltyPoints = 4,
  scoringPolicy = 'Credit is capped and the claim is routed to an auditor until the mismatch is resolved.',
}) {
  const uniqueItems = [...new Map(items.map((item) => [item.document.document_id || item.document.file_name, item])).values()];
  const checkValues = values || observations.map(observationValue).filter(Boolean);
  const idParts = [code, indicator?.id, ...uniqueItems.map((item) => item.document.document_id || item.document.file_name),
    ...checkValues.map((value) => `${value.value}-${value.unit}`)];
  return {
    id: slug(idParts.join('-')),
    type: code,
    code,
    severity,
    category,
    indicator_id: indicator?.id || null,
    indicator_label: indicator?.label || null,
    documents: uniqueItems.map(documentRef),
    files: uniqueItems.map((item) => item.document.file_name || 'Unnamed document'),
    values: checkValues,
    snippets: snippets || [...new Map(observations.filter((observation) => observation.snippet)
      .map((observation) => [`${observation.item.document.file_name}:${observation.snippet}`, {
        file_name: observation.item.document.file_name || 'Unnamed document',
        snippet: observation.snippet,
      }])).values()],
    explanation,
    message: explanation,
    auditor_action: auditorAction,
    penalty_points: penaltyPoints,
    scoring_policy: scoringPolicy,
    cross_document: true,
  };
}

function periodsCompatible(a, b, normalizedUnit) {
  if (a.period && b.period && a.period.key !== b.period.key) return false;
  if (normalizedUnit !== 'percent' && !a.period && !b.period && a.date && b.date) {
    const days = Math.abs(a.date - b.date) / 86400000;
    if (days > 62) return false;
  }
  return true;
}

function valueMismatch(a, b) {
  if (!a.normalized || !b.normalized || a.normalized.unit !== b.normalized.unit) return false;
  if (a.item === b.item || !periodsCompatible(a, b, a.normalized.unit)) return false;
  const diff = Math.abs(a.normalized.value - b.normalized.value);
  const max = Math.max(Math.abs(a.normalized.value), Math.abs(b.normalized.value), 0.0001);
  if (a.normalized.unit === 'percent') {
    return diff > CROSS_DOCUMENT_POLICY.percent_tolerance_points
      && diff / max > CROSS_DOCUMENT_POLICY.percent_relative_tolerance;
  }
  return diff / max > CROSS_DOCUMENT_POLICY.absolute_relative_tolerance;
}

function formatValue(observation) {
  const value = observation.normalized;
  return value.unit === 'percent' ? `${value.value}%` : `${value.value.toLocaleString()} ${value.unit}`;
}

const QUANTITY_RE = /(\d[\d,]*(?:\.\d+)?)\s*(%|per\s*cent|percent|kwh|mwh|kl|kilolitres?|kiloliters?|m3|m³|cubic\s+metres?|cubic\s+meters?|litres?|liters?|kg|tonnes?|tons?)(?![a-z])/gi;

function quantitiesNear(text, keywordPattern, excludePattern = null) {
  const results = [];
  const sentences = String(text || '').split(/(?<=[.!?])\s+|\n+/);
  for (const sentence of sentences) {
    if (!keywordPattern.test(sentence)) continue;
    if (excludePattern?.test(sentence)) continue;
    for (const match of sentence.matchAll(QUANTITY_RE)) {
      const normalized = normalizeMeasurement(Number(match[1].replace(/,/g, '')), match[2]);
      if (normalized) results.push({ normalized, snippet: sentence.replace(/\s+/g, ' ').trim() });
    }
  }
  return results;
}

function firstQuantity(item, keywordPattern, unit, excludePattern = null) {
  return quantitiesNear(item.text, keywordPattern, excludePattern).find((entry) => entry.normalized.unit === unit) || null;
}

function shareNear(item, keywordPattern) {
  // Diversion/reduction language describes the positive share, not the
  // opposite share: "divert 82% of waste from landfill" is not 82% landfill.
  return firstQuantity(item, keywordPattern, 'percent', /(divert|reduc|saved|avoid|instead|from landfill|less|lower)/i);
}

export function buildCrossDocumentChecks({ hotel, prepared = [], observationsByIndicator = new Map(), categories = [], now = new Date(), namesMatch }) {
  const checks = [];
  const indicatorById = new Map();
  const categoryByIndicator = new Map();
  for (const category of categories) {
    for (const indicator of category.indicators) {
      indicatorById.set(indicator.id, indicator);
      categoryByIndicator.set(indicator.id, category.id);
    }
  }

  // Hotel identity: registered name versus organisation named in evidence,
  // and distinct organisations across the evidence set.
  const organisations = new Map();
  for (const item of prepared) {
    const organisation = item.structured.organization;
    if (organisation) {
      const key = String(organisation).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (!organisations.has(key)) organisations.set(key, { organisation, items: [] });
      organisations.get(key).items.push(item);
    }
    if (item.mismatch) {
      checks.push(makeCheck({
        code: 'CROSS_DOCUMENT_IDENTITY_MISMATCH',
        items: [item],
        values: [
          { document_id: null, file_name: 'Registered hotel account', value: hotel?.hotel_name || 'Registered hotel', unit: 'hotel_name', snippet: '' },
          { document_id: item.document.document_id || null, file_name: item.document.file_name, value: organisation, unit: 'organisation', snippet: organisation },
        ],
        explanation: `${item.document.file_name} names “${organisation}”, which does not match the registered hotel “${hotel?.hotel_name}”.`,
        auditorAction: 'Confirm the document belongs to this hotel or ask the hotel to upload evidence in the correct legal/trading name.',
        penaltyPoints: 0,
        scoringPolicy: 'Existing hotel-name mismatch penalty applies; affected claim credit is capped at self-declared level until resolved.',
      }));
    }
  }
  const orgEntries = [...organisations.values()];
  for (let i = 0; i < orgEntries.length; i += 1) {
    for (let j = i + 1; j < orgEntries.length; j += 1) {
      if (namesMatch && !namesMatch(orgEntries[i].organisation, orgEntries[j].organisation)
          && !namesMatch(orgEntries[j].organisation, orgEntries[i].organisation)) {
        const items = [...orgEntries[i].items, ...orgEntries[j].items];
        // If one side already produced a registered-name mismatch, that
        // check is enough; avoid a second penalty/report for the same issue.
        if (items.some((item) => item.mismatch)) continue;
        checks.push(makeCheck({
          code: 'CROSS_DOCUMENT_IDENTITY_MISMATCH',
          items,
          values: orgEntries.slice(i, j + 1).map((entry) => ({
            document_id: entry.items[0].document.document_id || null,
            file_name: entry.items[0].document.file_name,
            value: entry.organisation,
            unit: 'organisation',
            snippet: entry.organisation,
          })),
          explanation: `Evidence documents name different organisations: “${orgEntries[i].organisation}” and “${orgEntries[j].organisation}”.`,
          auditorAction: 'Confirm both names refer to the same hotel/property before approving affected claims.',
          penaltyPoints: 3,
        }));
      }
    }
  }

  // Duplicate evidence integrated into the cross-document report.  The
  // existing DUPLICATE_DOCUMENT trust penalty still applies, so this report
  // entry carries no extra penalty.
  const hashGroups = new Map();
  for (const item of prepared) {
    const hash = item.document.document_hash;
    if (!hash) continue;
    if (!hashGroups.has(hash)) hashGroups.set(hash, []);
    hashGroups.get(hash).push(item);
  }
  for (const items of hashGroups.values()) {
    if (!items.some((item) => item.duplicate)) continue;
    checks.push(makeCheck({
      code: 'CROSS_DOCUMENT_DUPLICATE_EVIDENCE',
      items,
      values: items.map((item) => ({
        document_id: item.document.document_id || null,
        file_name: item.document.file_name,
        value: 'same SHA-256 document hash',
        unit: 'duplicate_evidence',
        snippet: '',
      })),
      explanation: items.length > 1
        ? `${items.map((item) => item.document.file_name).join(' and ')} have the same document hash, so they are not independent evidence.`
        : `${items[0].document.file_name} has the same document hash as evidence submitted by another hotel account.`,
      auditorAction: 'Treat the copies as one piece of evidence and ask for independent supporting documents.',
      penaltyPoints: 0,
      scoringPolicy: 'Existing duplicate-document penalty applies; duplicate copies do not increase evidence strength.',
    }));
  }

  // Date and validity checks.
  const validityItems = prepared.filter((item) => item.expiry_date
    && /(certificate|certification|licence|license|consent|permit)/i.test(`${item.document.file_name} ${item.structured.document_type || ''} ${item.text.slice(0, 500)}`));
  for (let i = 0; i < validityItems.length; i += 1) {
    for (let j = i + 1; j < validityItems.length; j += 1) {
      const a = validityItems[i];
      const b = validityItems[j];
      const days = Math.abs(a.expiry_date - b.expiry_date) / 86400000;
      if (days <= 30) continue;
      checks.push(makeCheck({
        code: 'DATE_PERIOD_MISMATCH',
        category: 'management',
        indicator: indicatorById.get('legal_compliance'),
        items: [a, b],
        values: [a, b].map((item) => ({
          document_id: item.document.document_id || null,
          file_name: item.document.file_name,
          value: item.expiry_date.toISOString().slice(0, 10),
          unit: 'valid_until',
          snippet: `Valid until ${item.expiry_date.toISOString().slice(0, 10)}`,
        })),
        explanation: `Certificate/licence validity dates disagree: ${a.document.file_name} is valid until ${a.expiry_date.toISOString().slice(0, 10)}, while ${b.document.file_name} is valid until ${b.expiry_date.toISOString().slice(0, 10)}.`,
        auditorAction: 'Confirm which certificate/licence is current and whether the older document should be replaced.',
        penaltyPoints: 3,
      }));
    }
  }
  for (const item of prepared) {
    const futureDates = (item.future_dates || []).filter((date) => date > new Date(now.getTime() + 86400000));
    if (futureDates.length) {
      checks.push(makeCheck({
        code: 'DATE_PERIOD_MISMATCH',
        items: [item],
        values: futureDates.map((date) => ({
          document_id: item.document.document_id || null,
          file_name: item.document.file_name,
          value: date.toISOString().slice(0, 10),
          unit: 'document_date',
          snippet: `Document date ${date.toISOString().slice(0, 10)}`,
        })),
        explanation: `${item.document.file_name} is future-dated (${futureDates[0].toISOString().slice(0, 10)}), so its evidence period needs checking.`,
        auditorAction: 'Confirm the document date and evidence period; do not auto-verify future-dated evidence.',
        penaltyPoints: 3,
      }));
    }
    const issuedAfterExpiry = item.expiry_date && (item.document_dates || []).some((date) => date > new Date(item.expiry_date.getTime() + 86400000));
    if (issuedAfterExpiry) {
      checks.push(makeCheck({
        code: 'DATE_PERIOD_MISMATCH',
        category: 'management',
        indicator: indicatorById.get('legal_compliance'),
        items: [item],
        values: [{
          document_id: item.document.document_id || null,
          file_name: item.document.file_name,
          value: item.expiry_date.toISOString().slice(0, 10),
          unit: 'valid_until',
          snippet: `Valid until ${item.expiry_date.toISOString().slice(0, 10)}`,
        }],
        explanation: `${item.document.file_name} contains a document date after its stated expiry date.`,
        auditorAction: 'Ask for the renewed certificate/licence or a corrected document.',
        penaltyPoints: 3,
      }));
    }
  }

  // Indicator-level value, contradiction, impossible-value and expired/current checks.
  for (const [indicatorId, observations] of observationsByIndicator.entries()) {
    const indicator = indicatorById.get(indicatorId);
    const category = categoryByIndicator.get(indicatorId);
    const positive = observations.filter((observation) => observation.positive && !observation.adverse);
    const adverse = observations.filter((observation) => observation.adverse);

    for (const observation of observations) {
      if (observation.normalized?.unit === 'percent'
          && (observation.normalized.value > 100 || observation.normalized.value < 0)) {
        checks.push(makeCheck({
          code: 'IMPOSSIBLE_VALUE',
          category,
          indicator,
          items: [observation.item],
          observations: [observation],
          explanation: `${observation.item.document.file_name} reports ${formatValue(observation)} for “${indicator?.label || indicatorId}”, which is outside the possible 0–100% range.`,
          auditorAction: 'Ask the hotel to correct the percentage and upload supporting evidence for the corrected value.',
          penaltyPoints: 5,
          scoringPolicy: 'Credit is capped at self-declared multiplier (×0.4) and routed to an auditor; the impossible percentage is not scored as full achievement.',
        }));
      }
    }

    let worstPair = null;
    let worstDiff = -1;
    for (let i = 0; i < positive.length; i += 1) {
      for (let j = i + 1; j < positive.length; j += 1) {
        if (!valueMismatch(positive[i], positive[j])) continue;
        const diff = Math.abs(positive[i].normalized.value - positive[j].normalized.value);
        if (diff > worstDiff) {
          worstDiff = diff;
          worstPair = [positive[i], positive[j]];
        }
      }
    }
    if (worstPair) {
      const [a, b] = worstPair;
      const severity = a.normalized.unit === 'percent' && worstDiff >= 25 ? 'major' : 'minor';
      checks.push(makeCheck({
        code: 'CROSS_DOCUMENT_VALUE_MISMATCH',
        severity,
        category,
        indicator,
        items: [a.item, b.item],
        observations: [a, b],
        explanation: `Documents disagree on “${indicator?.label || indicatorId}”: ${a.item.document.file_name} reports ${formatValue(a)}${a.period ? ` for ${a.period.label}` : ''}, while ${b.item.document.file_name} reports ${formatValue(b)}${b.period ? ` for ${b.period.label}` : ''}.`,
        auditorAction: 'Confirm the correct value and period. Until then, scoring uses the conservative lower value.',
        penaltyPoints: severity === 'major' ? 4 : 2,
        scoringPolicy: 'Conservative lower achievement is used, evidence multiplier is capped at ×0.7, and the claim is routed to an auditor. The highest value is not silently selected.',
      }));
    }

    const positiveDoc = positive.find((observation) => adverse.some((bad) => bad.item !== observation.item));
    const adverseDoc = positiveDoc && adverse.find((bad) => bad.item !== positiveDoc.item);
    if (positiveDoc && adverseDoc) {
      checks.push(makeCheck({
        code: 'CROSS_DOCUMENT_CONTRADICTION',
        category,
        indicator,
        items: [positiveDoc.item, adverseDoc.item],
        observations: [positiveDoc, adverseDoc],
        explanation: `Documents contradict each other on “${indicator?.label || indicatorId}”: ${positiveDoc.item.document.file_name} supports the claim, while ${adverseDoc.item.document.file_name} contains adverse/contradictory evidence.`,
        auditorAction: 'Review both documents and decide whether the claim is verified, self-declared or contradicted.',
        penaltyPoints: 5,
        scoringPolicy: 'Credit is capped at self-declared multiplier (×0.4), status is not Verified, and the claim is routed to an auditor.',
      }));
    }

    const expiredPositive = positive.find((observation) => observation.item.expired);
    const currentPositive = positive.find((observation) => !observation.item.expired && observation.item !== expiredPositive?.item);
    if (expiredPositive && currentPositive) {
      checks.push(makeCheck({
        code: 'DATE_PERIOD_MISMATCH',
        severity: 'minor',
        category,
        indicator,
        items: [expiredPositive.item, currentPositive.item],
        observations: [expiredPositive, currentPositive],
        explanation: `Expired evidence in ${expiredPositive.item.document.file_name} and current evidence in ${currentPositive.item.document.file_name} both support “${indicator?.label || indicatorId}”; the current period needs confirmation.`,
        auditorAction: 'Confirm the current document replaces the expired evidence before approving the claim.',
        penaltyPoints: 2,
        scoringPolicy: 'Credit is capped at ×0.7 and routed to an auditor until the current evidence period is confirmed.',
      }));
    }
  }

  // Quantity relationships that can be checked reliably from extracted text.
  const quantityCheck = ({ code = 'QUANTITY_INCONSISTENCY', indicatorId, items, values, explanation, auditorAction }) => {
    checks.push(makeCheck({
      code,
      category: categoryByIndicator.get(indicatorId),
      indicator: indicatorById.get(indicatorId),
      items,
      values,
      snippets: [...new Map(values.filter((value) => value.snippet)
        .map((value) => [`${value.file_name}:${value.snippet}`, { file_name: value.file_name, snippet: value.snippet }])).values()],
      explanation,
      auditorAction,
      penaltyPoints: 5,
      scoringPolicy: 'Credit is capped at ×0.7 and routed to an auditor until the quantities are corrected or explained.',
    }));
  };

  for (const item of prepared) {
    const generation = firstQuantity(item, /(solar|renewable).{0,60}(generat|produc|suppl|output)|(generat|produc).{0,60}(solar|renewable)/i, 'kWh');
    const consumption = firstQuantity(item, /(energy|electricity).{0,40}(consum|used|usage)|consumption.{0,40}(energy|electricity)/i, 'kWh');
    if (generation && consumption && generation.normalized.value > consumption.normalized.value * (1 + CROSS_DOCUMENT_POLICY.quantity_tolerance_ratio)) {
      quantityCheck({
        indicatorId: 'renewable_energy',
        items: [item],
        values: [generation, consumption].map((entry) => ({
          document_id: item.document.document_id || null, file_name: item.document.file_name,
          value: entry.normalized.value, unit: entry.normalized.unit,
          raw_value: entry.normalized.raw_value, raw_unit: entry.normalized.raw_unit, snippet: entry.snippet,
        })),
        explanation: `${item.document.file_name} reports renewable generation of ${generation.normalized.value.toLocaleString()} kWh, which is higher than total energy consumption of ${consumption.normalized.value.toLocaleString()} kWh.`,
        auditorAction: 'Confirm generation, consumption, units and period; exported surplus must be stated explicitly if that explains the difference.',
      });
    }

    const reused = firstQuantity(item, /(water|greywater|wastewater).{0,50}(reuse|reused|recycl|treated)|reuse.{0,40}water/i, 'litres');
    const waterUse = firstQuantity(item, /water.{0,40}(consum|used|usage)|consumption.{0,40}water/i, 'litres');
    if (reused && waterUse && reused.normalized.value > waterUse.normalized.value * (1 + CROSS_DOCUMENT_POLICY.quantity_tolerance_ratio)) {
      quantityCheck({
        indicatorId: 'water_recycling',
        items: [item],
        values: [reused, waterUse].map((entry) => ({
          document_id: item.document.document_id || null, file_name: item.document.file_name,
          value: entry.normalized.value, unit: entry.normalized.unit,
          raw_value: entry.normalized.raw_value, raw_unit: entry.normalized.raw_unit, snippet: entry.snippet,
        })),
        explanation: `${item.document.file_name} reports reused/recycled water of ${reused.normalized.value.toLocaleString()} litres, higher than total water consumption of ${waterUse.normalized.value.toLocaleString()} litres.`,
        auditorAction: 'Confirm reused-water quantity, total consumption, units and period.',
      });
    }

    const totalWaste = firstQuantity(item, /total waste|waste generated|generated.{0,30}waste/i, 'kg');
    const recycledWaste = firstQuantity(item, /(recycl|compost).{0,50}(kg|tonne|ton)|(?:kg|tonne|ton).{0,50}(recycl|compost)/i, 'kg');
    const landfillWaste = firstQuantity(item, /landfill.{0,50}(kg|tonne|ton)|(?:kg|tonne|ton).{0,50}landfill/i, 'kg');
    if (totalWaste && recycledWaste && landfillWaste
        && recycledWaste.normalized.value + landfillWaste.normalized.value > totalWaste.normalized.value * (1 + CROSS_DOCUMENT_POLICY.quantity_tolerance_ratio)) {
      quantityCheck({
        indicatorId: 'recycling_composting',
        items: [item],
        values: [totalWaste, recycledWaste, landfillWaste].map((entry) => ({
          document_id: item.document.document_id || null, file_name: item.document.file_name,
          value: entry.normalized.value, unit: entry.normalized.unit,
          raw_value: entry.normalized.raw_value, raw_unit: entry.normalized.raw_unit, snippet: entry.snippet,
        })),
        explanation: `${item.document.file_name} reports recycled/composted plus landfill waste above total waste generated.`,
        auditorAction: 'Confirm total waste and each output stream for the same period.',
      });
    }
  }

  const mutuallyExclusive = [
    ['local_sourcing', /imported.{0,50}(%|per\s*cent|percent)|(?:%|per\s*cent|percent).{0,50}imported/i, 'imported share'],
    ['certified_products', /uncertified.{0,50}(%|per\s*cent|percent)|(?:%|per\s*cent|percent).{0,50}uncertified/i, 'uncertified share'],
    ['renewable_energy', /(grid|fossil).{0,50}(%|per\s*cent|percent)|(?:%|per\s*cent|percent).{0,50}(grid|fossil)/i, 'grid/fossil share'],
    ['recycling_composting', /landfill.{0,50}(%|per\s*cent|percent)|(?:%|per\s*cent|percent).{0,50}landfill/i, 'landfill share'],
    ['local_employment', /(non-local|outside the region).{0,50}(%|per\s*cent|percent)|(?:%|per\s*cent|percent).{0,50}(non-local|outside the region)/i, 'non-local share'],
  ];
  for (const [indicatorId, adversePattern, adverseLabel] of mutuallyExclusive) {
    const positive = (observationsByIndicator.get(indicatorId) || [])
      .filter((observation) => observation.positive && observation.normalized?.unit === 'percent');
    if (!positive.length) continue;
    for (const item of prepared) {
      const adverseShare = shareNear(item, adversePattern);
      if (!adverseShare) continue;
      const claim = positive.find((observation) => periodsCompatible(observation, { period: extractPeriod(item.text), date: item.document_dates?.at(-1) || null }, 'percent'));
      if (!claim) continue;
      const sum = claim.normalized.value + adverseShare.normalized.value;
      if (sum <= 100 + CROSS_DOCUMENT_POLICY.mutually_exclusive_tolerance_points) continue;
      quantityCheck({
        indicatorId,
        items: [claim.item, item],
        values: [observationValue(claim), {
          document_id: item.document.document_id || null,
          file_name: item.document.file_name,
          value: adverseShare.normalized.value,
          unit: 'percent',
          raw_value: adverseShare.normalized.raw_value,
          raw_unit: adverseShare.normalized.raw_unit,
          snippet: adverseShare.snippet,
        }],
        explanation: `Mutually exclusive shares exceed 100%: “${indicatorById.get(indicatorId)?.label || indicatorId}” is ${claim.normalized.value}% and ${adverseLabel} is ${adverseShare.normalized.value}%, totalling ${round2(sum)}%.`,
        auditorAction: 'Confirm both shares use the same denominator and period, then correct the incorrect share.',
      });
      break;
    }
  }

  const unique = [...new Map(checks.map((check) => [check.id, check])).values()];
  return unique.sort((a, b) => {
    const rank = { major: 0, minor: 1 };
    return (rank[a.severity] ?? 2) - (rank[b.severity] ?? 2) || a.code.localeCompare(b.code);
  });
}
