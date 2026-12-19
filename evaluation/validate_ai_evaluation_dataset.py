"""Validate the held-out GreenTrust AI evaluation datasets.

Checks counts, schema, label validity, routing consistency, uniqueness and
exact/near-duplicate overlap with the 360 classifier training examples.
Near-duplicate similarity is reported; exact normalized overlap fails.
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_indicators() -> dict:
    """Parse indicator/category taxonomy without importing sklearn-dependent AI code."""
    source = (ROOT / "processor" / "ai_engine.py").read_text(encoding="utf-8")
    block = source.split("INDICATORS: Dict[str, Dict[str, str]] = {", 1)[1].split("\n}\n", 1)[0]
    return {
        indicator: {"category": category}
        for indicator, category in re.findall(
            r'"([a-z_]+)": \{"category": "([a-z]+)"', block
        )
    }


INDICATORS = _load_indicators()

CLAIM_PATH = ROOT / "evaluation" / "data" / "claim_evaluation.json"
DOCUMENT_PATH = ROOT / "evaluation" / "data" / "document_evaluation.json"
TRAINING_PATH = ROOT / "processor" / "data" / "claim_training_data.json"

SOURCE_TYPES = {"independent", "third_party", "hotel_record", "self_declared", "unknown"}
ENTAILMENTS = {"entailment", "neutral", "contradiction"}
ROUTINGS = {"auto_accept_candidate", "auditor_review", "insufficient_evidence", None}
FLAGS = {
    "ANOMALY_REVIEW", "EXPIRED_EVIDENCE", "DUPLICATE_DOCUMENT",
    "HOTEL_NAME_MISMATCH", "VAGUE_CLAIM", "AI_CONTRADICTION",
    "LOW_AI_CONFIDENCE", "MISSING_CATEGORY_EVIDENCE",
}
LEVELS = {"Platinum", "Gold", "Silver", "Bronze", "Provisional", "Incomplete"}


def normalize(text: str) -> str:
    return re.sub(r"[^a-z0-9%]+", " ", (text or "").lower()).strip()


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def validate() -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    claims = load_json(CLAIM_PATH).get("examples", [])
    documents = load_json(DOCUMENT_PATH).get("cases", [])
    training = load_json(TRAINING_PATH).get("examples", [])

    if len(claims) != 540:
        errors.append(f"claim examples: expected 540, found {len(claims)}")
    if len(documents) != 60:
        errors.append(f"document cases: expected 60, found {len(documents)}")

    per_indicator = Counter(row.get("primary_indicator") for row in claims)
    for indicator in INDICATORS:
        if per_indicator[indicator] != 20:
            errors.append(f"{indicator}: expected 20 examples, found {per_indicator[indicator]}")
    unknown_primary = set(per_indicator) - set(INDICATORS)
    if unknown_primary:
        errors.append(f"unknown primary indicators: {sorted(unknown_primary)}")

    claim_ids = [row.get("id") for row in claims]
    if len(set(claim_ids)) != len(claim_ids):
        errors.append("claim ids are not unique")
    normalized_texts = [normalize(row.get("text", "")) for row in claims]
    if len(set(normalized_texts)) != len(normalized_texts):
        errors.append("claim texts are not unique after normalization")

    required = {
        "id", "primary_indicator", "category", "text", "file_name", "source_type",
        "expected_indicators", "expected_entailment",
        "expected_entailment_by_indicator", "expected_routing",
        "expected_measurable_value", "expected_unit", "case_type", "group_id",
    }
    for row in claims:
        missing = required - set(row)
        if missing:
            errors.append(f"{row.get('id')}: missing fields {sorted(missing)}")
            continue
        primary = row["primary_indicator"]
        if row["category"] != INDICATORS[primary]["category"]:
            errors.append(f"{row['id']}: category does not match primary indicator")
        if row["source_type"] not in SOURCE_TYPES:
            errors.append(f"{row['id']}: invalid source_type {row['source_type']}")
        if row["expected_entailment"] not in ENTAILMENTS:
            errors.append(f"{row['id']}: invalid entailment")
        if row["expected_routing"] not in ROUTINGS:
            errors.append(f"{row['id']}: invalid routing")
        expected = row["expected_indicators"]
        if not isinstance(expected, list) or len(set(expected)) != len(expected):
            errors.append(f"{row['id']}: expected_indicators must be a unique list")
        if set(expected) - set(INDICATORS):
            errors.append(f"{row['id']}: unknown expected indicator")
        by_indicator = row["expected_entailment_by_indicator"]
        if set(by_indicator) != set(expected):
            errors.append(f"{row['id']}: entailment-by-indicator keys do not match expected indicators")
        if any(value not in ENTAILMENTS for value in by_indicator.values()):
            errors.append(f"{row['id']}: invalid entailment-by-indicator value")
        if (row["expected_measurable_value"] is None) != (row["expected_unit"] is None):
            errors.append(f"{row['id']}: measurable value/unit must both be present or both be null")
        # Routing consistency with processor/ai_engine.py route_claim().
        if row["expected_routing"] == "auto_accept_candidate":
            if row["source_type"] not in {"independent", "third_party"}:
                errors.append(f"{row['id']}: auto-accept requires independent/third-party source")
            if row["expected_entailment"] != "entailment":
                errors.append(f"{row['id']}: auto-accept requires entailment")
            if row["expected_measurable_value"] is None:
                errors.append(f"{row['id']}: auto-accept label should have a measurable value")
        if row["case_type"] in {"presence_self_declared", "presence_hotel_record", "negative", "contradiction", "multi_label_mixed"}:
            if row["expected_routing"] != "auditor_review":
                errors.append(f"{row['id']}: {row['case_type']} must route to auditor")
        if row["case_type"] == "vague" and row["expected_routing"] != "insufficient_evidence":
            errors.append(f"{row['id']}: vague case must be insufficient evidence")
        if row["case_type"] in {"vague", "hard_near_miss"} and expected:
            errors.append(f"{row['id']}: vague/near-miss case should not expect a supported indicator")

    training_normalized = {normalize(row.get("text", "")) for row in training}
    exact_overlap = sorted(set(normalized_texts) & training_normalized)
    if exact_overlap:
        errors.append(f"exact normalized overlap with training data: {exact_overlap[:5]}")

    training_tokens = [set(normalize(row.get("text", "")).split()) for row in training]
    similarities = []
    for row, text in zip(claims, normalized_texts):
        tokens = set(text.split())
        best = max(
            (len(tokens & other) / len(tokens | other) if tokens | other else 0)
            for other in training_tokens
        )
        similarities.append((best, row["id"]))
    similarities.sort(reverse=True)
    max_similarity = similarities[0][0] if similarities else 0
    if max_similarity >= 0.85:
        warnings.append(f"high near-duplicate similarity to training data: {similarities[0]}")

    doc_ids = [row.get("id") for row in documents]
    if len(set(doc_ids)) != len(doc_ids):
        errors.append("document case ids are not unique")
    for row in documents:
        for field in ("id", "case_type", "hotel_name", "now", "documents",
                      "expected_claims", "expected_flags", "expected_level_band",
                      "expected_score_ranges", "group_id"):
            if field not in row:
                errors.append(f"{row.get('id')}: missing {field}")
        if set(row.get("expected_claims", [])) - set(INDICATORS):
            errors.append(f"{row.get('id')}: unknown expected claim")
        if set(row.get("expected_flags", [])) - FLAGS:
            errors.append(f"{row.get('id')}: unknown expected flag")
        if set(row.get("expected_level_band", [])) - LEVELS:
            errors.append(f"{row.get('id')}: unknown expected level")
        if not row.get("documents"):
            errors.append(f"{row.get('id')}: no documents")
        for doc in row.get("documents", []):
            for field in ("file_name", "file_type", "status", "extracted_text",
                          "structured_data", "document_hash"):
                if field not in doc:
                    errors.append(f"{row.get('id')}: document missing {field}")
        for metric, bounds in row.get("expected_score_ranges", {}).items():
            if metric not in {"performance", "trust", "coverage", "index"}:
                errors.append(f"{row.get('id')}: unknown score range {metric}")
            if not (isinstance(bounds, list) and len(bounds) == 2 and bounds[0] <= bounds[1]):
                errors.append(f"{row.get('id')}: invalid score range for {metric}")

    return {
        "valid": not errors,
        "errors": errors,
        "warnings": warnings,
        "claim_examples": len(claims),
        "document_cases": len(documents),
        "training_examples": len(training),
        "examples_per_indicator": dict(sorted(per_indicator.items())),
        "claim_case_types": dict(sorted(Counter(r["case_type"] for r in claims).items())),
        "document_case_types": dict(sorted(Counter(r["case_type"] for r in documents).items())),
        "routing_labels": {str(k): v for k, v in sorted(
            Counter(r["expected_routing"] for r in claims).items(), key=lambda x: str(x[0]))},
        "exact_training_overlap": len(exact_overlap),
        "max_training_token_jaccard": round(max_similarity, 4),
        "highest_similarity_examples": [
            {"id": item_id, "jaccard": round(score, 4)}
            for score, item_id in similarities[:5]
        ],
    }


def main() -> int:
    result = validate()
    print(json.dumps(result, indent=2))
    return 0 if result["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
