"""Run held-out GreenTrust Phase 2 AI evaluation.

Default: TF-IDF hybrid + keyword baseline.
Optional: transformer embeddings + cross-encoder NLI with --mode transformer
(or --mode all). If transformer dependencies/models are unavailable, that mode
is reported as unavailable; TF-IDF numbers are never relabelled as transformer
results.

The datasets are curated/synthetic held-out cases, separate from the 360
classifier training examples. Metrics therefore measure prototype behaviour on
this frozen set, not real-world hotel-document accuracy.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import subprocess
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "processor"))
sys.path.insert(0, str(ROOT / "evaluation"))

CLAIM_PATH = ROOT / "evaluation" / "data" / "claim_evaluation.json"
DOCUMENT_PATH = ROOT / "evaluation" / "data" / "document_evaluation.json"
DEFAULT_JSON = ROOT / "evaluation" / "results" / "ai_evaluation_results.json"
DEFAULT_MD = ROOT / "evaluation" / "results" / "ai_evaluation_report.md"

ENTAILMENTS = ["entailment", "neutral", "contradiction"]
ROUTINGS = ["auto_accept_candidate", "auditor_review", "insufficient_evidence"]


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def canonical_unit(unit: str | None) -> str | None:
    if unit is None:
        return None
    aliases = {
        "%": "percent",
        "per cent": "percent",
        "employee": "staff",
        "employees": "staff",
        "litre": "litres",
        "liter": "litres",
        "liters": "litres",
        "kilogram": "kg",
        "kilograms": "kg",
    }
    normalized = str(unit).strip().lower()
    return aliases.get(normalized, normalized)


def prf(tp: int, fp: int, fn: int) -> dict:
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
    }


def percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, math.ceil(pct / 100 * len(ordered)) - 1)
    return round(ordered[max(0, index)], 2)


def latency_summary(values_ms: list[float]) -> dict:
    return {
        "count": len(values_ms),
        "mean_ms": round(statistics.mean(values_ms), 2) if values_ms else None,
        "median_ms": round(statistics.median(values_ms), 2) if values_ms else None,
        "p95_ms": percentile(values_ms, 95),
        "max_ms": round(max(values_ms), 2) if values_ms else None,
    }


def node_metadata() -> dict:
    proc = subprocess.run(
        ["node", str(ROOT / "evaluation" / "score_documents.mjs"), "--metadata"],
        cwd=ROOT, capture_output=True, text=True, timeout=60, check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"node metadata failed: {proc.stderr.strip()[:500]}")
    return json.loads(proc.stdout)


def score_document_cases(cases: list[dict]) -> list[dict]:
    proc = subprocess.run(
        ["node", str(ROOT / "evaluation" / "score_documents.mjs")],
        cwd=ROOT, input=json.dumps({"cases": cases}),
        capture_output=True, text=True, timeout=180, check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"node document scoring failed: {proc.stderr.strip()[:1000]}")
    return json.loads(proc.stdout)["results"]


def indicator_taxonomy(metadata: dict) -> tuple[dict, dict, dict]:
    categories, keywords, points = {}, {}, {}
    for category in metadata["categories"]:
        for indicator in category["indicators"]:
            categories[indicator["id"]] = category["id"]
            keywords[indicator["id"]] = indicator["keywords"]
            points[indicator["id"]] = indicator["points"]
    return categories, keywords, points


def normalize(text: str) -> str:
    return re.sub(r"[^a-z0-9%]+", " ", (text or "").lower()).strip()


class KeywordBaseline:
    """Keyword comparator using backend keywords plus deterministic rules."""

    name = "keyword-only"
    vague_phrases = [
        "eco-friendly", "eco friendly", "green hotel", "environmentally friendly",
        "sustainable hotel", "we care for nature", "best green practices",
        "nature friendly", "protects the planet", "truly sustainable",
        "love the planet", "mother nature", "best for nature", "green practices",
    ]
    negation = re.compile(
        r"\b(no|not|never|without|none|stopped|discontinued|untreated|"
        r"does not|do not|did not|fails? to|failed to)\b", re.I)
    measurement = re.compile(
        r"(\d[\d,]*(?:\.\d+)?)\s*(%|percent|per cent|kwh|mwh|kilolitres?|litres?|kg|tonnes?|suppliers|employees|staff|km)(?![a-z])",
        re.I)

    def __init__(self, metadata: dict):
        self.categories, self.keywords, _ = indicator_taxonomy(metadata)
        self.model_info = {
            "mode": self.name,
            "description": "Substring keyword matching from backend/src/phase2/scoring.js plus deterministic negation, vague-language, source and measurement rules; no ML, semantic embeddings or NLI.",
        }

    def analyse_document(self, text: str, structured=None, file_name: str = "",
                         extraction_confidence: float = 0.85) -> dict:
        lower = (text or "").lower()
        vague = any(phrase in lower for phrase in self.vague_phrases)
        contradiction = bool(self.negation.search(text or "")) or bool(
            re.search(r"\b(but|however|yet|although|despite)\b", lower)
            and re.search(r"\b(provided|still uses|mixed|dumped|discharged|untreated|single-use|disposable)\b", lower))
        source = "unknown"
        haystack = f"{file_name} {(structured or {}).get('document_type','')}".lower()
        if re.search(r"certificate|auditor|audit|licence|license", haystack):
            source = "independent"
        elif re.search(r"bill|invoice|receipt|utility|vendor|statement", haystack):
            source = "third_party"
        elif re.search(r"photo|log|register|record", haystack):
            source = "hotel_record"
        elif re.search(r"policy|commitment|report", haystack):
            source = "self_declared"
        match = self.measurement.search(text or "")
        value = float(match.group(1).replace(",", "")) if match else None
        unit = None
        if match:
            raw = match.group(2).lower()
            unit = {"%": "percent", "percent": "percent", "per cent": "percent",
                    "kwh": "kWh", "mwh": "kWh"}.get(raw, raw)
            if raw == "mwh" and value is not None:
                value *= 1000
            if raw.startswith("kilolitre") and value is not None:
                value *= 1000
                unit = "litres"
            if raw.startswith("tonne") and value is not None:
                value *= 1000
                unit = "kg"
        claims = []
        for indicator, words in self.keywords.items():
            if not any(word.lower() in lower for word in words):
                continue
            if contradiction:
                label, routing, confidence = "contradiction", "auditor_review", 0.75
            elif vague and value is None:
                label, routing, confidence = "neutral", "insufficient_evidence", 0.35
            elif source in {"independent", "third_party"} and value is not None:
                label, routing, confidence = "entailment", "auto_accept_candidate", 0.80
            else:
                label, routing, confidence = "entailment", "auditor_review", 0.70
            claims.append({
                "indicator_id": indicator,
                "category": self.categories[indicator],
                "label": indicator,
                "evidence_snippet": text,
                "semantic_similarity": None,
                "classifier_probability": None,
                "entailment": {"label": label, "scores": {
                    "entailment": 0.8 if label == "entailment" else 0.1,
                    "neutral": 0.8 if label == "neutral" else 0.1,
                    "contradiction": 0.8 if label == "contradiction" else 0.1,
                }, "backend": "keyword-negation-baseline"},
                "confidence": confidence,
                "measurable_value": value,
                "unit": unit,
                "measurements": [],
                "flags": (["AI_CONTRADICTION", "AUDITOR_REVIEW"] if contradiction else
                          ["VAGUE_CLAIM", "LOW_AI_CONFIDENCE"] if routing == "insufficient_evidence" else []),
                "routing": routing,
                "source_type_hint": source,
                "source_quality": 0.5,
            })
        if not claims and vague:
            claims.append({
                "indicator_id": "sustainability_policy", "category": "management",
                "label": "Sustainability / environmental policy", "evidence_snippet": text,
                "semantic_similarity": None, "classifier_probability": None,
                "entailment": {"label": "neutral", "scores": {"entailment": 0.18, "neutral": 0.77, "contradiction": 0.05},
                               "backend": "keyword-negation-baseline"},
                "confidence": 0.32, "measurable_value": None, "unit": None,
                "measurements": [], "flags": ["VAGUE_CLAIM", "LOW_AI_CONFIDENCE"],
                "routing": "insufficient_evidence", "source_type_hint": source,
                "source_quality": 0.45,
            })
        return {"claims": claims, "document_ai": {"model_info": self.model_info,
                "anomaly_flags": [], "chunk_count": 1},
                "summary": f"Keyword baseline found {len(claims)} claim candidate(s)."}


def make_hybrid_engine(mode: str):
    os.environ["AI_LLM_PROVIDER"] = "off"
    if mode == "tfidf":
        os.environ["AI_EMBEDDING_BACKEND"] = "tfidf"
        os.environ.pop("AI_NLI_MODEL", None)
    elif mode == "transformer":
        os.environ["AI_EMBEDDING_BACKEND"] = "auto"
        os.environ.setdefault("AI_EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        os.environ.setdefault("AI_NLI_MODEL", "cross-encoder/nli-MiniLM2-L6-H768")
    else:
        raise ValueError(mode)
    import ai_engine
    start = time.perf_counter()
    engine = ai_engine.HybridAIEngine()
    load_seconds = time.perf_counter() - start
    info = dict(engine.model_info)
    if mode == "transformer":
        problems = []
        if info.get("embedding_backend") != "sentence-transformers":
            problems.append(f"embedding backend is {info.get('embedding_backend')}: {info.get('embedding_fallback_reason')}")
        if "cross-encoder" not in str(info.get("entailment_backend", "")):
            problems.append(f"entailment backend is {info.get('entailment_backend')}: {info.get('entailment_fallback_reason')}")
        if problems:
            return None, {"status": "unavailable", "reason": "; ".join(problems),
                          "model_info": info, "model_load_seconds": round(load_seconds, 3)}
    return engine, {"status": "available", "model_info": info,
                    "model_load_seconds": round(load_seconds, 3)}


def evaluate_claims(engine, rows: list[dict], categories: dict) -> dict:
    per_indicator = {indicator: [0, 0, 0] for indicator in categories}  # tp fp fn
    per_category = defaultdict(lambda: [0, 0, 0])
    entailment_confusion = {expected: Counter() for expected in ENTAILMENTS}
    routing_rows = []
    measurement_rows = []
    calibration = []
    latencies = []
    predictions = []

    for row in rows:
        start = time.perf_counter()
        result = engine.analyse_document(
            row["text"],
            structured={"organization": "Azure Mornings"},
            file_name=row["file_name"],
            extraction_confidence=0.72 if row["case_type"].startswith("ocr_") else 0.92,
        )
        latencies.append((time.perf_counter() - start) * 1000)
        claims = {claim["indicator_id"]: claim for claim in result.get("claims", [])}
        predicted = set(claims)
        expected = set(row["expected_indicators"])
        for indicator in categories:
            bucket = per_indicator[indicator]
            cat_bucket = per_category[categories[indicator]]
            if indicator in expected and indicator in predicted:
                bucket[0] += 1; cat_bucket[0] += 1
            elif indicator in predicted:
                bucket[1] += 1; cat_bucket[1] += 1
            elif indicator in expected:
                bucket[2] += 1; cat_bucket[2] += 1

        primary = row["primary_indicator"]
        primary_claim = claims.get(primary)
        predicted_entailment = (
            primary_claim.get("entailment", {}).get("label", "neutral")
            if primary_claim else "neutral"
        )
        entailment_confusion[row["expected_entailment"]][predicted_entailment] += 1
        predicted_routing = primary_claim.get("routing") if primary_claim else "insufficient_evidence"
        if row["expected_routing"] is not None:
            routing_rows.append((row["expected_routing"], predicted_routing, row["id"]))
        if row["expected_measurable_value"] is not None:
            expected_value = float(row["expected_measurable_value"])
            predicted_value = primary_claim.get("measurable_value") if primary_claim else None
            predicted_unit = primary_claim.get("unit") if primary_claim else None
            tolerance = max(0.5, abs(expected_value) * 0.01)
            value_ok = predicted_value is not None and abs(float(predicted_value) - expected_value) <= tolerance
            unit_ok = canonical_unit(predicted_unit) == canonical_unit(row["expected_unit"])
            measurement_rows.append({
                "id": row["id"], "expected_value": expected_value,
                "expected_unit": row["expected_unit"], "predicted_value": predicted_value,
                "predicted_unit": predicted_unit, "value_correct": bool(value_ok),
                "unit_correct": bool(unit_ok), "both_correct": bool(value_ok and unit_ok),
            })
        confidence = float(primary_claim.get("confidence", 0)) if primary_claim else 0.0
        outcome = 1 if primary in expected else 0
        # Claim confidence is conditional on a candidate being emitted; it is
        # not a probability that the primary indicator exists in every row.
        # Calibrate only emitted primary claims and report that coverage.
        if primary_claim:
            calibration.append((confidence, outcome, row["id"]))
        predictions.append({
            "id": row["id"], "primary_indicator": primary,
            "expected_indicators": sorted(expected),
            "predicted_indicators": sorted(predicted),
            "expected_entailment": row["expected_entailment"],
            "predicted_entailment": predicted_entailment,
            "expected_routing": row["expected_routing"],
            "predicted_routing": predicted_routing,
            "confidence": confidence,
        })

    micro_counts = [sum(values[i] for values in per_indicator.values()) for i in range(3)]
    per_indicator_metrics = {k: prf(*v) for k, v in sorted(per_indicator.items())}
    macro = {
        key: round(statistics.mean(m[key] for m in per_indicator_metrics.values()), 4)
        for key in ("precision", "recall", "f1")
    }
    entailment_total = sum(sum(counter.values()) for counter in entailment_confusion.values())
    entailment_correct = sum(entailment_confusion[label][label] for label in ENTAILMENTS)
    contradiction = prf(
        entailment_confusion["contradiction"]["contradiction"],
        sum(entailment_confusion[other]["contradiction"] for other in ENTAILMENTS if other != "contradiction"),
        sum(entailment_confusion["contradiction"][other] for other in ENTAILMENTS if other != "contradiction"),
    )

    routing_confusion = {expected: Counter() for expected in ROUTINGS}
    for expected, predicted, _ in routing_rows:
        routing_confusion[expected][predicted] += 1
    predicted_auto = [(e, p) for e, p, _ in routing_rows if p == "auto_accept_candidate"]
    true_auto = sum(1 for e, _ in predicted_auto if e == "auto_accept_candidate")
    expected_auditor = [(e, p) for e, p, _ in routing_rows if e == "auditor_review"]
    expected_insufficient = [(e, p) for e, p, _ in routing_rows if e == "insufficient_evidence"]
    non_auto = [(e, p) for e, p, _ in routing_rows if e != "auto_accept_candidate"]

    bins = []
    ece = 0.0
    for low in [i / 10 for i in range(10)]:
        high = low + 0.1
        bucket = [(c, o) for c, o, _ in calibration if low <= c < high or (high == 1 and c == 1)]
        if not bucket:
            bins.append({"range": [round(low, 1), round(high, 1)], "count": 0,
                         "mean_confidence": None, "observed_rate": None})
            continue
        mean_conf = statistics.mean(c for c, _ in bucket)
        observed = statistics.mean(o for _, o in bucket)
        ece += len(bucket) / len(calibration) * abs(mean_conf - observed)
        bins.append({"range": [round(low, 1), round(high, 1)], "count": len(bucket),
                     "mean_confidence": round(mean_conf, 4),
                     "observed_rate": round(observed, 4)})
    brier = statistics.mean((c - o) ** 2 for c, o, _ in calibration) if calibration else None

    return {
        "examples": len(rows),
        "claim_detection": {
            "micro": prf(*micro_counts),
            "macro": macro,
            "per_category": {k: prf(*v) for k, v in sorted(per_category.items())},
            "per_indicator": per_indicator_metrics,
        },
        "entailment": {
            "accuracy": round(entailment_correct / entailment_total, 4) if entailment_total else None,
            "confusion": {k: {label: int(v[label]) for label in ENTAILMENTS}
                          for k, v in entailment_confusion.items()},
            "contradiction": contradiction,
        },
        "routing": {
            "specified_examples": len(routing_rows),
            "accuracy": round(sum(1 for e, p, _ in routing_rows if e == p) / len(routing_rows), 4) if routing_rows else None,
            "confusion": {k: {label: int(v[label]) for label in ROUTINGS}
                          for k, v in routing_confusion.items()},
            "auto_accept_precision": round(true_auto / len(predicted_auto), 4) if predicted_auto else None,
            "false_auto_accept_rate": round(1 - true_auto / len(predicted_auto), 4) if predicted_auto else None,
            "false_auto_accept_among_non_auto": round(
                sum(1 for _, p in non_auto if p == "auto_accept_candidate") / len(non_auto), 4) if non_auto else None,
            "predicted_auto_accept": len(predicted_auto),
            "auditor_review_recall": round(
                sum(1 for _, p in expected_auditor if p == "auditor_review") / len(expected_auditor), 4) if expected_auditor else None,
            "insufficient_evidence_accuracy": round(
                sum(1 for _, p in expected_insufficient if p == "insufficient_evidence") / len(expected_insufficient), 4) if expected_insufficient else None,
        },
        "measurement": {
            "examples": len(measurement_rows),
            "value_accuracy": round(statistics.mean(r["value_correct"] for r in measurement_rows), 4) if measurement_rows else None,
            "unit_accuracy": round(statistics.mean(r["unit_correct"] for r in measurement_rows), 4) if measurement_rows else None,
            "value_and_unit_accuracy": round(statistics.mean(r["both_correct"] for r in measurement_rows), 4) if measurement_rows else None,
            "errors": [r for r in measurement_rows if not r["both_correct"]][:50],
        },
        "calibration": {
            "definition": "Emitted primary-indicator claim confidence versus whether the primary indicator is an expected supported/contradicted claim candidate.",
            "examples": len(calibration),
            "brier_score": round(brier, 4) if brier is not None else None,
            "expected_calibration_error": round(ece, 4),
            "reliability_bins": bins,
        },
        "latency": latency_summary(latencies),
        "predictions": predictions,
    }


def evaluate_documents(engine, cases: list[dict], use_ai: bool) -> dict:
    prepared_cases = []
    latencies = []
    for case in cases:
        documents = []
        for original in case["documents"]:
            document = json.loads(json.dumps(original))
            if use_ai:
                start = time.perf_counter()
                analysis = engine.analyse_document(
                    document["extracted_text"],
                    structured=document.get("structured_data") or {},
                    file_name=document["file_name"],
                    extraction_confidence=0.72 if "scanned" in document["file_name"].lower() or "ocr" in document["file_name"].lower() else 0.92,
                )
                latencies.append((time.perf_counter() - start) * 1000)
                document.setdefault("structured_data", {})["ai_analysis"] = analysis
            documents.append(document)
        prepared_cases.append({
            "id": case["id"], "hotel_name": case["hotel_name"], "now": case["now"],
            "documents": documents,
            "other_hotel_document_hashes": case.get("other_hotel_document_hashes", []),
        })
    scored = {row["id"]: row for row in score_document_cases(prepared_cases)}

    claim_counts = [0, 0, 0]
    flag_counts = defaultdict(lambda: [0, 0, 0])
    score_errors = defaultdict(list)
    range_hits = defaultdict(list)
    level_hits = []
    rows = []
    for case in cases:
        result = scored[case["id"]]
        predicted_claims = {claim["indicator_id"] for claim in result["claims"]}
        expected_claims = set(case["expected_claims"])
        claim_counts[0] += len(expected_claims & predicted_claims)
        claim_counts[1] += len(predicted_claims - expected_claims)
        claim_counts[2] += len(expected_claims - predicted_claims)
        # Cross-document duplicate/identity entries are report aliases for the
        # already-labelled DUPLICATE_DOCUMENT / HOTEL_NAME_MISMATCH issues.
        # Canonicalise them so one underlying issue is not counted twice.
        flag_aliases = {
            "CROSS_DOCUMENT_DUPLICATE_EVIDENCE": "DUPLICATE_DOCUMENT",
            "CROSS_DOCUMENT_IDENTITY_MISMATCH": "HOTEL_NAME_MISMATCH",
        }
        predicted_flags = {flag_aliases.get(flag["code"], flag["code"]) for flag in result["flags"]}
        expected_flags = set(case["expected_flags"])
        for flag in expected_flags | predicted_flags:
            if flag in expected_flags and flag in predicted_flags:
                flag_counts[flag][0] += 1
            elif flag in predicted_flags:
                flag_counts[flag][1] += 1
            else:
                flag_counts[flag][2] += 1
        score = result["score"]
        actual = {
            "performance": score["performance_score"],
            "trust": score["trust_score"],
            "coverage": score["coverage_percent"],
            "index": score["green_trust_index"],
        }
        for metric, bounds in case["expected_score_ranges"].items():
            midpoint = (bounds[0] + bounds[1]) / 2
            score_errors[metric].append(abs(actual[metric] - midpoint))
            range_hits[metric].append(bounds[0] <= actual[metric] <= bounds[1])
        level_ok = score["credential_level"] in case["expected_level_band"]
        level_hits.append(level_ok)
        rows.append({
            "id": case["id"], "case_type": case["case_type"],
            "expected_claims": sorted(expected_claims),
            "predicted_claims": sorted(predicted_claims),
            "expected_flags": sorted(expected_flags),
            "predicted_flags": sorted(predicted_flags),
            "expected_level_band": case["expected_level_band"],
            "predicted_level": score["credential_level"],
            "level_in_band": level_ok,
            "expected_score_ranges": case["expected_score_ranges"],
            "actual_scores": actual,
        })
    flag_micro_counts = [sum(v[i] for v in flag_counts.values()) for i in range(3)]
    return {
        "cases": len(cases),
        "document_claim_detection": prf(*claim_counts),
        "flags": {
            "micro": prf(*flag_micro_counts),
            "per_flag": {k: prf(*v) for k, v in sorted(flag_counts.items())},
        },
        "score_ranges": {
            metric: {
                "cases": len(score_errors[metric]),
                "midpoint_mae": round(statistics.mean(score_errors[metric]), 4),
                "range_hit_rate": round(statistics.mean(range_hits[metric]), 4),
            } for metric in sorted(score_errors)
        },
        "level_band_accuracy": round(statistics.mean(level_hits), 4) if level_hits else None,
        "ai_latency_per_document": latency_summary(latencies) if use_ai else None,
        "rows": rows,
    }


def markdown_report(results: dict) -> str:
    lines = [
        "# GreenTrust Phase 2 AI Evaluation Report",
        "",
        "> Curated/synthetic held-out evaluation data, separate from the 360 classifier training examples. "
        "These metrics measure prototype behaviour on this frozen set; they are not real-world hotel-document accuracy.",
        "",
        f"- Claim examples: {results['dataset']['claim_examples']}",
        f"- Document cases: {results['dataset']['document_cases']}",
        f"- Exact training-text overlap: {results['validation']['exact_training_overlap']}",
        f"- Maximum training token Jaccard similarity: {results['validation']['max_training_token_jaccard']}",
        "",
        "## Mode comparison",
        "",
        "| Mode | Claim P | Claim R | Claim F1 | Entailment acc. | Routing acc. | Auto-accept precision | False auto-accept | Measurement value+unit | Brier | ECE | Mean latency |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for mode, result in results["modes"].items():
        if result.get("status") != "available":
            lines.append(f"| {mode} | unavailable |  |  |  |  |  |  |  |  |  |  |")
            continue
        claim = result["claims"]
        micro = claim["claim_detection"]["micro"]
        lines.append(
            f"| {mode} | {micro['precision']:.4f} | {micro['recall']:.4f} | {micro['f1']:.4f} | "
            f"{claim['entailment']['accuracy']:.4f} | {claim['routing']['accuracy']:.4f} | "
            f"{claim['routing']['auto_accept_precision']} | {claim['routing']['false_auto_accept_rate']} | "
            f"{claim['measurement']['value_and_unit_accuracy']:.4f} | "
            f"{claim['calibration']['brier_score']:.4f} | {claim['calibration']['expected_calibration_error']:.4f} | "
            f"{claim['latency']['mean_ms']} ms |"
        )
    lines.extend(["", "## Document-level results", ""])
    for mode, result in results["modes"].items():
        if result.get("status") != "available":
            lines.append(f"### {mode}\n\nUnavailable: {result.get('reason')}\n")
            continue
        docs = result["documents"]
        if docs.get("status") == "skipped":
            lines.append(f"### {mode}\n\nDocument-level scoring skipped.\n")
            continue
        lines.extend([
            f"### {mode}",
            "",
            f"- Document claim detection: P {docs['document_claim_detection']['precision']:.4f}, "
            f"R {docs['document_claim_detection']['recall']:.4f}, F1 {docs['document_claim_detection']['f1']:.4f}",
            f"- Flag detection: P {docs['flags']['micro']['precision']:.4f}, "
            f"R {docs['flags']['micro']['recall']:.4f}, F1 {docs['flags']['micro']['f1']:.4f}",
            f"- Level-band accuracy: {docs['level_band_accuracy']:.4f}",
        ])
        for metric, values in docs["score_ranges"].items():
            lines.append(
                f"- {metric}: range hit rate {values['range_hit_rate']:.4f}, "
                f"midpoint MAE {values['midpoint_mae']:.4f} over {values['cases']} cases"
            )
        lines.append("")
    lines.extend([
        "## Interpretation",
        "",
        "- Precision answers: when the system predicts a claim, how often is it expected?",
        "- Recall answers: how many expected claims did it find?",
        "- False auto-accept is the key safety risk: weak or wrong claims should go to an auditor, not verify automatically.",
        "- Document score ranges are used because exact trust/performance for every synthetic case would be brittle; midpoint MAE is therefore a range-centre error, not a claim of exact ground-truth scores.",
        "- Transformer mode is only reported when sentence-transformer embeddings and cross-encoder NLI actually load.",
        "",
    ])
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", nargs="+", choices=["tfidf", "keyword", "transformer", "all"],
                        default=["tfidf", "keyword"],
                        help="Modes to run. Default: tfidf keyword. Use all for tfidf keyword transformer.")
    parser.add_argument("--output-json", type=Path, default=DEFAULT_JSON)
    parser.add_argument("--output-md", type=Path, default=DEFAULT_MD)
    parser.add_argument("--no-documents", action="store_true", help="Skip document-level scoring")
    args = parser.parse_args()
    modes = ["tfidf", "keyword", "transformer"] if "all" in args.mode else list(dict.fromkeys(args.mode))

    from validate_ai_evaluation_dataset import validate
    validation = validate()
    if not validation["valid"]:
        print(json.dumps(validation, indent=2))
        return 1
    claims = load_json(CLAIM_PATH)["examples"]
    documents = load_json(DOCUMENT_PATH)["cases"]
    metadata = node_metadata()
    categories, _, _ = indicator_taxonomy(metadata)

    results = {
        "dataset": {
            "version": "greentrust-ai-evaluation-v1",
            "claim_examples": len(claims),
            "document_cases": len(documents),
            "warning": "Curated/synthetic held-out data; not real-world hotel-document accuracy.",
        },
        "validation": validation,
        "modes": {},
    }
    for mode in modes:
        if mode == "keyword":
            engine = KeywordBaseline(metadata)
            info = {"status": "available", "model_info": engine.model_info, "model_load_seconds": 0}
            use_ai = False
        else:
            engine, info = make_hybrid_engine(mode)
            use_ai = True
        if engine is None:
            results["modes"][mode] = info
            continue
        mode_result = dict(info)
        mode_result["claims"] = evaluate_claims(engine, claims, categories)
        if args.no_documents:
            mode_result["documents"] = {"status": "skipped"}
        else:
            mode_result["documents"] = evaluate_documents(engine, documents, use_ai=use_ai)
        results["modes"][mode] = mode_result

    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_md.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    args.output_md.write_text(markdown_report(results), encoding="utf-8")
    print(markdown_report(results))
    print(f"\nJSON: {args.output_json}")
    print(f"Markdown: {args.output_md}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
