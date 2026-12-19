// Demo/test fixtures. Dates are generated relative to "now" so the good
// hotel stays recent whenever the demo is run.
function isoDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

function aiClaim(indicatorId, snippet, value = null, unit = null, routing = null) {
  const effectiveRouting = routing || (value === null ? 'auditor_review' : 'auto_accept_candidate');
  const auto = effectiveRouting === 'auto_accept_candidate';
  return {
    indicator_id: indicatorId,
    evidence_snippet: snippet,
    evidence_reference: 'page 1, line 1',
    semantic_similarity: 0.32,
    semantic_calibrated: 0.94,
    classifier_probability: 0.94,
    entailment: { label: 'entailment', scores: { entailment: 0.92, neutral: 0.05, contradiction: 0.03 }, backend: 'semantic-negation-fallback' },
    confidence: 0.92,
    measurable_value: value,
    unit,
    flags: auto ? [] : ['AUDITOR_REVIEW'],
    routing: effectiveRouting,
    routing_reason: auto ? 'Auto-accept safety gates passed in fixture data.' : 'Routed to auditor: presence-only third-party evidence in fixture data.',
    safety_gates: { version: 'auto-accept-safety-v1', passed: auto, failures: auto ? [] : ['presence-only evidence'], measurable: value !== null, adverse_cues: [], ocr_noise: false, competing_margin: 0.4 },
    source_quality: 0.95,
  };
}

function doc(id, fileName, hash, text, organization, daysAgo = 20, fileType = 'pdf', documentType = 'general_evidence', aiClaims = []) {
  return {
    document_id: id,
    file_name: fileName,
    file_type: fileType,
    document_hash: hash,
    status: 'PROCESSED',
    uploaded_at: new Date(Date.now() - daysAgo * 86400000),
    extracted_text: text,
    structured_data: {
      organization,
      document_type: documentType,
      dates: [isoDaysAgo(daysAgo)],
      measurements: [],
      key_commitments: [],
      key_excerpts: [],
      ...(aiClaims.length ? {
        ai_analysis: {
          claims: aiClaims,
          document_ai: {
            embedding_backend: 'tfidf',
            classifier_version: 'claim-logreg-seed-v1',
            model_info: { embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback' },
            anomaly_flags: [],
          },
        },
      } : {}),
    },
  };
}

export const sampleHotels = {
  good: {
    hotel: { hotel_name: 'Azure Mornings', city: 'Kochi', state: 'Kerala', country: 'India', hotel_type: 'Eco Lodge' },
    documents: [
      doc('good-energy', 'Electricity and Solar Invoice.pdf', 'good-hash-energy',
        `Azure Mornings electricity bill. Solar renewable energy supplied 78% of power. Energy consumed 4200 kWh. LED lighting energy efficiency reduced demand by 32%. Energy monitoring meter reading monthly. EV charging for electric vehicle guests. Date ${isoDaysAgo(15)}.`,
        'Azure Mornings', 15, 'pdf', 'energy_evidence', [
        aiClaim('renewable_energy', 'Solar renewable energy supplied 78% of power.', 78, 'percent'),
        aiClaim('energy_consumption', 'Energy consumed 4200 kWh.', 4200, 'kWh'),
        aiClaim('energy_efficiency', 'LED lighting energy efficiency reduced demand by 32%.', 32, 'percent'),
        aiClaim('energy_monitoring', 'Energy monitoring meter reading monthly.'),
        aiClaim('low_carbon_transport', 'EV charging for electric vehicle guests.'),
      ]),
      doc('good-water', 'Water Utility Statement.pdf', 'good-hash-water',
        `Azure Mornings water bill. Water consumption 310 KL. Wastewater treatment and water reuse recycle 58%. Rainwater harvesting captures 46%. Low-flow water saving fixtures and towel reuse cut use by 34%. Water meter monitoring and leak detection. Date ${isoDaysAgo(18)}.`,
        'Azure Mornings', 18, 'pdf', 'water_evidence', [
        aiClaim('water_consumption', 'Water consumption 310 KL.', 310000, 'litres'),
        aiClaim('water_recycling', 'Wastewater treatment and water reuse recycle 58%.', 58, 'percent'),
        aiClaim('rainwater_harvesting', 'Rainwater harvesting captures 46%.', 46, 'percent'),
        aiClaim('water_efficiency', 'Low-flow water saving fixtures and towel reuse cut use by 34%.', 34, 'percent'),
        aiClaim('water_monitoring', 'Water meter monitoring and leak detection.'),
      ]),
      doc('good-waste', 'Waste Collection Receipt.pdf', 'good-hash-waste',
        `Azure Mornings waste collection receipt. Waste segregation in separate bins. Recycling and composting divert 82%. Plastic-free rooms, single-use plastic reduction of 95%. Food waste donation programme cut food waste by 55%. Authorised waste disposal vendor. Date ${isoDaysAgo(12)}.`,
        'Azure Mornings', 12, 'pdf', 'waste_evidence', [
        aiClaim('waste_segregation', 'Waste segregation in separate bins.'),
        aiClaim('recycling_composting', 'Recycling and composting divert 82%.', 82, 'percent'),
        aiClaim('plastic_reduction', 'Plastic-free rooms, single-use plastic reduction of 95%.', 95, 'percent'),
        aiClaim('food_waste', 'Food waste donation programme cut food waste by 55%.', 55, 'percent'),
        aiClaim('safe_waste_disposal', 'Authorised waste disposal vendor.'),
      ]),
      doc('good-sourcing', 'Local Supplier Invoice.pdf', 'good-hash-sourcing',
        `Azure Mornings supplier invoice. Local sourcing from local suppliers is 82%. Fair trade certified products are 80% and responsible sourcing. Seasonal menu with seasonal produce. Supplier policy and ethical sourcing code. Date ${isoDaysAgo(25)}.`,
        'Azure Mornings', 25, 'pdf', 'bill_or_invoice', [
        aiClaim('local_sourcing', 'Local sourcing from local suppliers is 82%.', 82, 'percent'),
        aiClaim('certified_products', 'Fair trade certified products are 80% and responsible sourcing.', 80, 'percent'),
        aiClaim('seasonal_menu', 'Seasonal menu with seasonal produce.'),
        aiClaim('supplier_policy', 'Supplier policy and ethical sourcing code.'),
      ]),
      doc('good-community', 'Community and Staff Audit Report.pdf', 'good-hash-community',
        `Azure Mornings record. Local employment: 85% local staff. Fair wages and staff training for 42 employees. Community engagement with local community and local artisans, cultural heritage tours. Date ${isoDaysAgo(30)}.`,
        'Azure Mornings', 30, 'pdf', 'general_evidence', [
        aiClaim('local_employment', 'Local employment: 85% local staff.', 85, 'percent'),
        aiClaim('staff_welfare', 'Fair wages and staff training for 42 employees.', 42, 'employees'),
        aiClaim('community_culture', 'Community engagement with local community and local artisans, cultural heritage tours.', null, null, 'auto_accept_candidate'),
      ]),
      doc('good-management', 'Sustainability Certificate and Policy.pdf', 'good-hash-management',
        `Azure Mornings sustainability policy and environmental policy. Operating licence number GT-2026-01, legal compliance audited. Sustainability training for staff reached 96%. Guest engagement and guest awareness programme reached 62%. Sustainability report, improvement plan and sustainability targets reviewed annually. Certificate valid until ${isoDaysAgo(-300)}.`,
        'Azure Mornings', 20, 'pdf', 'sustainability_policy', [
        aiClaim('sustainability_policy', 'Azure Mornings sustainability policy and environmental policy.', null, null, 'auto_accept_candidate'),
        aiClaim('legal_compliance', 'Operating licence number GT-2026-01, legal compliance audited.', null, null, 'auto_accept_candidate'),
        aiClaim('management_training', 'Sustainability training for staff reached 96%.', 96, 'percent'),
        aiClaim('guest_engagement', 'Guest engagement and guest awareness programme reached 62%.', 62, 'percent'),
        aiClaim('reporting_improvement', 'Sustainability report, improvement plan and sustainability targets reviewed annually.', null, null, 'auto_accept_candidate'),
      ]),
    ],
  },
  average: {
    hotel: { hotel_name: 'City Comfort Hotel', city: 'Hyderabad', state: 'Telangana', country: 'India', hotel_type: 'Hotel' },
    documents: [
      doc('avg-energy', 'Electricity Bill.pdf', 'avg-hash-energy',
        `City Comfort Hotel electricity bill. Energy consumed 9800 kWh. Some LED lighting. Date ${isoDaysAgo(45)}.`,
        'City Comfort Hotel', 45, 'pdf', 'energy_evidence'),
      doc('avg-water-policy', 'Environmental Policy.docx', 'avg-hash-policy',
        `City Comfort Hotel environmental policy. We encourage water saving and towel reuse. We are committed to waste segregation and recycling. Sustainability policy reviewed by management.`,
        'City Comfort Hotel', 120, 'docx', 'environmental_policy'),
      doc('avg-waste-photo', 'Waste Bins Photo.jpg', 'avg-hash-photo',
        `Waste segregation separate bins photo record. Recycling bins for 3 categories.`,
        'City Comfort Hotel', 60, 'jpg', 'general_evidence'),
    ],
  },
  problematic: {
    hotel: { hotel_name: 'Palm Breeze Resort', city: 'Goa', state: 'Goa', country: 'India', hotel_type: 'Resort' },
    documents: [
      doc('bad-cert', 'Green Certificate.pdf', 'duplicate-hash-123',
        `Sunset Grand Hotel certificate. Solar renewable energy 90%. Sustainability policy. Certificate valid until 2023-01-01.`,
        'Sunset Grand Hotel', 900, 'pdf', 'sustainability_policy'),
      doc('bad-copy', 'Solar Certificate Copy.pdf', 'duplicate-hash-123',
        `Sunset Grand Hotel certificate. Solar renewable energy 90%. Sustainability policy. Certificate valid until 2023-01-01.`,
        'Sunset Grand Hotel', 900, 'pdf', 'sustainability_policy'),
      doc('bad-vague', 'Eco Friendly Brochure.docx', 'bad-hash-vague',
        `Palm Breeze Resort is an eco-friendly green hotel. We care for nature and follow best green practices. Plastic-free and local sourcing claims.`,
        'Palm Breeze Resort', 10, 'docx', 'general_evidence'),
    ],
  },
};
