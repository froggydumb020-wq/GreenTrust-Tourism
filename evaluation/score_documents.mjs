#!/usr/bin/env node
// Evaluation helper: expose backend scoring categories/keywords and score
// document cases with the real deterministic Phase 2 scorer.
// Usage:
//   node evaluation/score_documents.mjs --metadata
//   echo '{"cases":[...]}' | node evaluation/score_documents.mjs
import { analyseDocuments, CATEGORIES } from '../backend/src/phase2/scoring.js';

if (process.argv.includes('--metadata')) {
  console.log(JSON.stringify({
    categories: CATEGORIES.map((category) => ({
      id: category.id,
      label: category.label,
      weight: category.weight,
      indicators: category.indicators.map((indicator) => ({
        id: indicator.id,
        label: indicator.label,
        points: indicator.points,
        keywords: indicator.keywords,
      })),
    })),
  }));
  process.exit(0);
}

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const payload = JSON.parse(input || '{"cases":[]}');
const results = (payload.cases || []).map((item) => {
  const result = analyseDocuments({
    hotel: { hotel_name: item.hotel_name },
    documents: item.documents || [],
    otherHotelDocumentHashes: new Set(item.other_hotel_document_hashes || []),
    now: item.now ? new Date(item.now) : new Date(),
  });
  return {
    id: item.id,
    claims: result.claims.map((claim) => ({
      indicator_id: claim.indicator_id,
      category: claim.category,
      status: claim.status,
      verified_points: claim.verified_points,
      max_points: claim.max_points,
      achievement: claim.achievement,
      evidence_multiplier: claim.evidence_multiplier,
      flags: claim.flags,
    })),
    flags: result.flags,
    cross_document_checks: result.cross_document_checks || [],
    score: result.score,
    scoring_version: result.scoring_version,
  };
});
console.log(JSON.stringify({ results }));
