import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseDocuments, CLAIM_STATUS } from '../src/phase2/scoring.js';
import { normalizeMeasurement, extractPeriod } from '../src/phase2/cross-document.js';

const NOW = new Date('2026-12-19T00:00:00Z');

function aiClaim(indicatorId, snippet, value = null, unit = null, overrides = {}) {
  const auto = value !== null;
  return {
    indicator_id: indicatorId,
    evidence_snippet: snippet,
    evidence_reference: 'page 1, line 1',
    semantic_similarity: 0.4,
    semantic_calibrated: 0.95,
    classifier_probability: 0.95,
    entailment: { label: 'entailment', scores: { entailment: 0.94, neutral: 0.04, contradiction: 0.02 } },
    confidence: 0.93,
    measurable_value: value,
    unit,
    flags: auto ? [] : ['AUDITOR_REVIEW'],
    routing: auto ? 'auto_accept_candidate' : 'auditor_review',
    routing_reason: auto ? 'Auto-accept safety gates passed.' : 'Routed to auditor.',
    safety_gates: { version: 'auto-accept-safety-v1', passed: auto, failures: auto ? [] : ['presence-only'], adverse_cues: [] },
    source_quality: 0.95,
    ...overrides,
  };
}

function doc(id, fileName, text, aiClaims = [], overrides = {}) {
  return {
    document_id: id,
    file_name: fileName,
    file_type: 'pdf',
    status: 'PROCESSED',
    document_hash: `hash-${id}`,
    uploaded_at: new Date('2026-12-10T00:00:00Z'),
    extracted_text: text,
    structured_data: {
      organization: 'Azure Mornings',
      document_type: 'evidence',
      dates: ['2026-12-01'],
      measurements: [],
      key_commitments: [],
      key_excerpts: [],
      ...(aiClaims.length ? {
        ai_analysis: {
          claims: aiClaims,
          document_ai: { embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', anomaly_flags: [] },
        },
      } : {}),
    },
    ...overrides,
  };
}

function analyse(documents, auditorDecisions = {}) {
  return analyseDocuments({
    hotel: { hotel_name: 'Azure Mornings' },
    documents,
    auditorDecisions,
    now: NOW,
  });
}

function solarDoc(id, file, snippet, value, unit = 'percent') {
  return doc(id, file, `Azure Mornings. ${snippet} Date 2026-12-01.`, [
    aiClaim('renewable_energy', snippet, value, unit),
  ]);
}

test('cross-document value mismatch uses conservative lower value and routes to auditor', () => {
  const result = analyse([
    solarDoc('solar-a', 'Solar Invoice.pdf', 'Solar renewable energy supplied 62% of power in December 2026.', 62),
    solarDoc('solar-b', 'Sustainability Report.pdf', 'Solar renewable energy supplied 20% of power in December 2026.', 20),
  ]);
  const check = result.cross_document_checks.find((item) => item.code === 'CROSS_DOCUMENT_VALUE_MISMATCH');
  const claim = result.claims.find((item) => item.indicator_id === 'renewable_energy');
  assert.ok(check);
  assert.deepEqual(check.files.sort(), ['Solar Invoice.pdf', 'Sustainability Report.pdf']);
  assert.deepEqual(check.values.map((value) => value.value).sort((a, b) => a - b), [20, 62]);
  assert.match(check.explanation, /62%/);
  assert.match(check.auditor_action, /conservative lower value/);
  assert.equal(claim.measurable_value, 20);
  assert.equal(claim.achievement, 0.48);
  assert.equal(claim.evidence_multiplier, 0.7);
  assert.equal(claim.ai_routing, 'auditor_review');
  assert.notEqual(claim.status, CLAIM_STATUS.VERIFIED);
  assert.ok(claim.flags.includes('CROSS_DOCUMENT_VALUE_MISMATCH'));
  assert.ok(result.flags.some((flag) => flag.code === 'CROSS_DOCUMENT_VALUE_MISMATCH' && flag.cross_document));
});

test('auditor approval resolves a value mismatch without deleting the check history', () => {
  const result = analyse([
    solarDoc('solar-a', 'Solar Invoice.pdf', 'Solar renewable energy supplied 62% of power in December 2026.', 62),
    solarDoc('solar-b', 'Sustainability Report.pdf', 'Solar renewable energy supplied 20% of power in December 2026.', 20),
  ], { renewable_energy: 'approve' });
  const claim = result.claims.find((item) => item.indicator_id === 'renewable_energy');
  assert.equal(claim.status, CLAIM_STATUS.VERIFIED);
  assert.equal(claim.evidence_multiplier, 1);
  assert.equal(claim.measurable_value, 62);
  assert.equal(claim.cross_document_mismatch, true);
  assert.ok(result.cross_document_checks.some((check) => check.code === 'CROSS_DOCUMENT_VALUE_MISMATCH'));
});

test('same value, tolerance, different explicit periods and unit conversion do not flag', () => {
  const same = analyse([
    solarDoc('a', 'Solar Invoice.pdf', 'Solar renewable energy supplied 62% in December 2026.', 62),
    solarDoc('b', 'Report.pdf', 'Solar renewable energy supplied 65% in December 2026.', 65),
  ]);
  assert.ok(!same.cross_document_checks.some((check) => check.code === 'CROSS_DOCUMENT_VALUE_MISMATCH'));

  const differentPeriods = analyse([
    solarDoc('a', 'Solar Invoice.pdf', 'Solar renewable energy supplied 62% in January 2026.', 62),
    solarDoc('b', 'Report.pdf', 'Solar renewable energy supplied 20% in February 2026.', 20),
  ]);
  assert.ok(!differentPeriods.cross_document_checks.some((check) => check.code === 'CROSS_DOCUMENT_VALUE_MISMATCH'));

  const converted = analyse([
    doc('a', 'Energy Invoice.pdf', 'Azure Mornings. Energy consumed 4.2 MWh in December 2026.', [
      aiClaim('energy_consumption', 'Energy consumed 4.2 MWh in December 2026.', 4.2, 'MWh'),
    ]),
    doc('b', 'Energy Report.pdf', 'Azure Mornings. Energy consumed 4200 kWh in December 2026.', [
      aiClaim('energy_consumption', 'Energy consumed 4200 kWh in December 2026.', 4200, 'kWh'),
    ]),
  ]);
  assert.ok(!converted.cross_document_checks.some((check) => check.code === 'CROSS_DOCUMENT_VALUE_MISMATCH'));
  const diverted = analyse([
    doc('waste', 'Waste Receipt.pdf', 'Azure Mornings. Recycling and composting divert 82% of waste from landfill.', [
      aiClaim('recycling_composting', 'Recycling and composting divert 82% of waste from landfill.', 82, 'percent'),
    ]),
  ]);
  assert.ok(!diverted.cross_document_checks.some((check) => check.code === 'QUANTITY_INCONSISTENCY'));
  assert.equal(normalizeMeasurement(4.2, 'MWh').value, 4200);
  assert.equal(extractPeriod('January 2026').key, '2026-01');
});

test('positive claim versus adverse evidence in another document is a contradiction', () => {
  const result = analyse([
    doc('policy', 'Environmental Policy.pdf', 'Azure Mornings is plastic-free and single-use plastic reduction is 95%.', [
      aiClaim('plastic_reduction', 'Azure Mornings is plastic-free and single-use plastic reduction is 95%.', 95, 'percent'),
    ]),
    doc('feedback', 'Guest Feedback Audit.pdf', 'Disposable plastic bottles are provided in every room.', [
      aiClaim('plastic_reduction', 'Disposable plastic bottles are provided in every room.', null, null, {
        entailment: { label: 'contradiction', scores: { entailment: 0.03, neutral: 0.07, contradiction: 0.9 } },
        flags: ['AI_CONTRADICTION', 'AUDITOR_REVIEW'],
        routing: 'auditor_review',
        safety_gates: { version: 'auto-accept-safety-v1', passed: false, failures: ['adverse evidence'], adverse_cues: ['disposable plastic provided'] },
      }),
    ]),
  ]);
  const claim = result.claims.find((item) => item.indicator_id === 'plastic_reduction');
  assert.ok(result.cross_document_checks.some((check) => check.code === 'CROSS_DOCUMENT_CONTRADICTION'));
  assert.equal(claim.status, CLAIM_STATUS.NOT_ENOUGH_EVIDENCE);
  assert.equal(claim.evidence_multiplier, 0.4);
  assert.equal(claim.ai_routing, 'auditor_review');
});

test('identity, duplicate, future-date and validity conflicts enter the cross-document report', () => {
  const wrongHotel = doc('wrong', 'Other Hotel Certificate.pdf', 'Sunset Grand Hotel certificate valid until 2027-01-01.', [], {
    document_hash: 'same-hash',
  });
  wrongHotel.structured_data.organization = 'Sunset Grand Hotel';
  const duplicate = doc('copy', 'Certificate Copy.pdf', 'Azure Mornings certificate valid until 2028-06-01.', [], {
    document_hash: 'same-hash',
  });
  const future = doc('future', 'Future Solar Invoice.pdf', 'Azure Mornings solar invoice dated 2027-02-01.', []);
  future.structured_data.dates = ['2027-02-01'];
  const result = analyse([wrongHotel, duplicate, future]);
  const codes = new Set(result.cross_document_checks.map((check) => check.code));
  assert.ok(codes.has('CROSS_DOCUMENT_IDENTITY_MISMATCH'));
  assert.ok(codes.has('CROSS_DOCUMENT_DUPLICATE_EVIDENCE'));
  assert.ok(codes.has('DATE_PERIOD_MISMATCH'));
  assert.ok(result.cross_document_checks.every((check) => check.auditor_action && check.explanation));
});

test('impossible percentage and quantity relationships are flagged and capped', () => {
  const impossible = analyse([
    solarDoc('solar', 'Solar Invoice.pdf', 'Solar renewable energy supplied 140% of power.', 140),
  ]);
  const claim = impossible.claims.find((item) => item.indicator_id === 'renewable_energy');
  assert.ok(impossible.cross_document_checks.some((check) => check.code === 'IMPOSSIBLE_VALUE'));
  assert.equal(claim.evidence_multiplier, 0.4);
  assert.equal(claim.status, CLAIM_STATUS.NOT_ENOUGH_EVIDENCE);

  const generation = analyse([
    doc('energy', 'Energy Invoice.pdf',
      'Azure Mornings. Solar generation was 6000 kWh. Energy consumed 4200 kWh. Solar renewable energy supplied 62%.',
      [aiClaim('renewable_energy', 'Solar renewable energy supplied 62%.', 62, 'percent')]),
  ]);
  assert.ok(generation.cross_document_checks.some((check) => check.code === 'QUANTITY_INCONSISTENCY'));

  const waste = analyse([
    doc('waste', 'Waste Receipt.pdf',
      'Azure Mornings. Total waste generated was 1000 kg. Recycling and composting handled 700 kg. Landfill waste was 500 kg. Recycling and composting divert 70%.',
      [aiClaim('recycling_composting', 'Recycling and composting divert 70%.', 70, 'percent')]),
  ]);
  assert.ok(waste.cross_document_checks.some((check) => check.code === 'QUANTITY_INCONSISTENCY'));

  const shares = analyse([
    doc('supplier', 'Supplier Invoice.pdf',
      'Azure Mornings. Local sourcing is 82%. Imported supplies are 40%.',
      [aiClaim('local_sourcing', 'Local sourcing is 82%.', 82, 'percent')]),
  ]);
  assert.ok(shares.cross_document_checks.some((check) => check.code === 'QUANTITY_INCONSISTENCY'
    && /exceed 100%/.test(check.explanation)));
});

test('cross-document trust penalty is capped', () => {
  const documents = [];
  const indicators = [
    ['renewable_energy', 'Solar renewable energy supplied'],
    ['water_recycling', 'Water recycling and reuse saved'],
    ['recycling_composting', 'Recycling and composting diverted'],
    ['local_sourcing', 'Local sourcing reached'],
    ['local_employment', 'Local employment reached'],
  ];
  indicators.forEach(([indicator, phrase], index) => {
    documents.push(doc(`high-${index}`, `High ${index} Invoice.pdf`, `Azure Mornings. ${phrase} 90% in December 2026.`, [
      aiClaim(indicator, `${phrase} 90% in December 2026.`, 90, 'percent'),
    ]));
    documents.push(doc(`low-${index}`, `Low ${index} Report.pdf`, `Azure Mornings. ${phrase} 20% in December 2026.`, [
      aiClaim(indicator, `${phrase} 20% in December 2026.`, 20, 'percent'),
    ]));
  });
  const result = analyse(documents);
  const rawPenalty = result.cross_document_checks.reduce((sum, check) => sum + check.penalty_points, 0);
  assert.ok(rawPenalty > 12);
  assert.equal(result.score.trust_breakdown.cross_document_penalty, 12);
});
