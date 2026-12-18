"""Benchmark TF-IDF fallback vs transformer embeddings + cross-encoder NLI.

Labelled paraphrase / vague / contradiction scenarios (curated, small).
Reports claim detection, entailment-label accuracy, average semantic
similarity for true claims, routing outcomes and CPU latency per mode.

Usage:
  python evaluation/ai_benchmark.py                 # TF-IDF fallback only
  python evaluation/ai_benchmark.py --transformer   # also transformer + NLI
      (requires processor/requirements-ai.txt; downloads models on first run)

Honest scope: curated scenario benchmark, not real-world hotel accuracy.
If transformer dependencies/models are unavailable the mode is reported as
unavailable with the fallback reason; results are never fabricated.
"""

import argparse
import json
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "processor"))

# text, file_name, expected indicator, expected entailment, expected routing
SCENARIOS = [
    ("Rooftop panels generate 62% of the electricity used by the hotel.",
     "Solar Invoice.pdf", "renewable_energy", "entailment", "auto_accept_candidate"),
    ("Greywater is treated and reused for gardens, saving 48% of fresh water.",
     "Water Utility Statement.pdf", "water_recycling", "entailment", "auto_accept_candidate"),
    ("Guests receive refillable glass bottles instead of disposable plastic bottles.",
     "Environmental Policy.docx", "plastic_reduction", "entailment", "auditor_review"),
    ("We are an eco-friendly green hotel and we care for nature.",
     "Marketing Brochure.pdf", "sustainability_policy", "neutral", "insufficient_evidence"),
    ("The hotel does not recycle glass, metal or paper and mixes all waste together.",
     "Waste Audit.pdf", "recycling_composting", "contradiction", "auditor_review"),
    ("The hotel claims plastic-free rooms, but single-use plastic bottles are provided in every room.",
     "Guest Feedback Report.pdf", "plastic_reduction", "contradiction", "auditor_review"),
    ("Kitchen scraps and garden clippings are composted on site for the vegetable beds.",
     "Waste Collection Receipt.pdf", "recycling_composting", "entailment", None),
    ("Vegetables, milk and spices are bought from farmers within 40 kilometres of the property.",
     "Supplier Invoice.pdf", "local_sourcing", "entailment", None),
    ("Rain falling on the roof is stored in underground tanks for flushing and irrigation.",
     "Water Utility Statement.pdf", "rainwater_harvesting", "entailment", None),
    ("Most employees live in nearby villages and were hired from the local community.",
     "Staff Audit Record.pdf", "local_employment", "entailment", None),
    ("Untreated sewage is discharged directly into the stream behind the property.",
     "Inspection Audit.pdf", "water_recycling", "contradiction", "auditor_review"),
    ("We love the planet and always do our best for Mother Nature.",
     "Marketing Brochure.pdf", "sustainability_policy", "neutral", "insufficient_evidence"),
    ("Electric cars can charge overnight in the basement parking area.",
     "Facility Invoice.pdf", "low_carbon_transport", "entailment", None),
    ("Towels are washed only when guests leave them on the bathroom floor.",
     "Housekeeping Policy.docx", "water_efficiency", "entailment", None),
    ("The menu changes with whatever fruit and vegetables are in season at the market.",
     "Restaurant Policy.docx", "seasonal_menu", "entailment", None),
    ("Expired chemicals are handed to a licensed contractor with transfer receipts.",
     "Hazardous Waste Receipt.pdf", "safe_waste_disposal", "entailment", None),
    ("No waste is segregated; kitchen, plastic and glass waste go into one container.",
     "Waste Audit.pdf", "waste_segregation", "contradiction", "auditor_review"),
    ("Solar water heaters supply 71 percent of hot water for guest rooms.",
     "Solar Invoice.pdf", "renewable_energy", "entailment", "auto_accept_candidate"),
]


def run_mode(name, env):
    for key in ("AI_EMBEDDING_BACKEND", "AI_NLI_MODEL"):
        os.environ.pop(key, None)
    os.environ.update(env)
    import ai_engine

    load_start = time.perf_counter()
    engine = ai_engine.HybridAIEngine()
    load_seconds = time.perf_counter() - load_start
    info = engine.model_info
    rows = []
    latencies = []
    for text, file_name, indicator, entailment, routing in SCENARIOS:
        start = time.perf_counter()
        result = engine.analyse_document(
            text, structured={"organization": "Azure Mornings"},
            file_name=file_name, extraction_confidence=0.92,
        )
        latencies.append(time.perf_counter() - start)
        claims = {c["indicator_id"]: c for c in result["claims"]}
        claim = claims.get(indicator)
        rows.append({
            "text": text,
            "expected_indicator": indicator,
            "detected": claim is not None,
            "confidence": claim["confidence"] if claim else None,
            "semantic_similarity": claim["semantic_similarity"] if claim else None,
            "semantic_calibrated": claim.get("semantic_calibrated") if claim else None,
            "classifier_probability": claim["classifier_probability"] if claim else None,
            "entailment_label": claim["entailment"]["label"] if claim else None,
            "expected_entailment": entailment,
            "entailment_correct": bool(claim and claim["entailment"]["label"] == entailment),
            "measurable_value": claim["measurable_value"] if claim else None,
            "unit": claim["unit"] if claim else None,
            "routing": claim["routing"] if claim else None,
            "expected_routing": routing,
            "routing_correct": (claim["routing"] == routing) if claim and routing else None,
        })
    detected = [r for r in rows if r["detected"]]
    routing_rows = [r for r in rows if r["routing_correct"] is not None]
    return {
        "mode": name,
        "model_info": {
            "embedding_backend": info["embedding_backend"],
            "embedding_model": info["embedding_model"],
            "embedding_fallback_reason": info["embedding_fallback_reason"],
            "entailment_backend": info["entailment_backend"],
            "entailment_model": info["entailment_model"],
            "entailment_fallback_reason": info["entailment_fallback_reason"],
            "calibration_version": info.get("calibration_version"),
        },
        "model_load_seconds": round(load_seconds, 2),
        "avg_latency_ms_per_document": round(statistics.mean(latencies) * 1000, 1),
        "scenarios": len(rows),
        "claim_detection_accuracy": round(len(detected) / len(rows), 4),
        "entailment_label_accuracy": round(
            sum(r["entailment_correct"] for r in rows) / len(rows), 4),
        "routing_accuracy_where_specified": round(
            sum(r["routing_correct"] for r in routing_rows) / len(routing_rows), 4)
        if routing_rows else None,
        "avg_semantic_similarity_true_claims": round(
            statistics.mean(r["semantic_similarity"] for r in detected), 4) if detected else None,
        "avg_confidence_detected": round(
            statistics.mean(r["confidence"] for r in detected), 4) if detected else None,
        "rows": rows,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--transformer", action="store_true",
                        help="also run sentence-transformers + cross-encoder NLI")
    parser.add_argument("--nli-model", default="cross-encoder/nli-MiniLM2-L6-H768")
    parser.add_argument("--embedding-model",
                        default="sentence-transformers/all-MiniLM-L6-v2")
    args = parser.parse_args()

    results = [run_mode("tfidf-fallback", {"AI_EMBEDDING_BACKEND": "tfidf"})]
    if args.transformer:
        os.environ["AI_EMBEDDING_MODEL"] = args.embedding_model
        results.append(run_mode("transformer+nli", {
            "AI_EMBEDDING_BACKEND": "auto",
            "AI_NLI_MODEL": args.nli_model,
        }))
    print(json.dumps({
        "benchmark": "curated paraphrase/vague/contradiction scenarios",
        "warning": "Small curated scenario set; not real-world hotel-document accuracy.",
        "results": results,
    }, indent=2))


if __name__ == "__main__":
    main()
