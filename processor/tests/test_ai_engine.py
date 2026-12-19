import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("AI_EMBEDDING_BACKEND", "tfidf")

from ai_engine import (  # noqa: E402
    analyse_document_ai,
    calibrate_semantic_similarity,
    evaluate_claim_classifier,
    extract_measurements,
    route_claim,
)


def claims_by_indicator(text, file_name="evidence-invoice.pdf"):
    result = analyse_document_ai(
        text,
        structured={"organization": "Azure Mornings"},
        file_name=file_name,
        extraction_confidence=0.92,
    )
    return result, {claim["indicator_id"]: claim for claim in result["claims"]}


class HybridAIEngineTests(unittest.TestCase):
    def test_paraphrase_renewable_energy_without_exact_keyword(self):
        _, claims = claims_by_indicator(
            "Rooftop panels generate most of the electricity used by the hotel, about 68 percent."
        )
        self.assertIn("renewable_energy", claims)
        self.assertGreater(claims["renewable_energy"]["classifier_probability"], 0.5)
        self.assertEqual(claims["renewable_energy"]["measurable_value"], 68)

    def test_paraphrase_water_recycling(self):
        _, claims = claims_by_indicator(
            "Greywater is treated and reused for gardens and flushing."
        )
        self.assertIn("water_recycling", claims)
        self.assertEqual(claims["water_recycling"]["entailment"]["label"], "entailment")

    def test_paraphrase_plastic_reduction(self):
        _, claims = claims_by_indicator(
            "Rooms use refillable glass bottles instead of disposable ones."
        )
        self.assertIn("plastic_reduction", claims)

    def test_vague_greenwashing_is_low_confidence(self):
        result, claims = claims_by_indicator(
            "We are an eco-friendly green hotel that cares for nature.",
            file_name="sustainability-policy.docx",
        )
        self.assertTrue(result["claims"])
        claim = result["claims"][0]
        self.assertLess(claim["confidence"], 0.5)
        self.assertIn("VAGUE_CLAIM", claim["flags"])
        self.assertEqual(claim["routing"], "insufficient_evidence")

    def test_contradiction_is_flagged_for_auditor(self):
        _, claims = claims_by_indicator(
            "The hotel does not recycle glass, metal or paper and mixes all waste together."
        )
        self.assertIn("recycling_composting", claims)
        claim = claims["recycling_composting"]
        self.assertEqual(claim["entailment"]["label"], "contradiction")
        self.assertIn("AI_CONTRADICTION", claim["flags"])
        self.assertEqual(claim["routing"], "auditor_review")

    def test_anomaly_and_model_info_are_honest(self):
        result, _ = claims_by_indicator(
            "Electricity consumption was 12000 kWh and renewable share was 140 percent."
        )
        self.assertTrue(result["document_ai"]["anomaly_flags"])
        model_info = result["document_ai"]["model_info"]
        self.assertEqual(model_info["embedding_backend"], "tfidf")
        self.assertIn("LogisticRegression", model_info["classifier"])
        self.assertEqual(model_info["llm_status"], "off")

    def test_bare_percentage_attaches_to_solar_claim_and_auto_accepts(self):
        _, claims = claims_by_indicator(
            "Rooftop panels generate 62% of the electricity used by the hotel.",
            file_name="Solar Invoice.pdf",
        )
        claim = claims["renewable_energy"]
        self.assertEqual(claim["measurable_value"], 62)
        self.assertEqual(claim["unit"], "percent")
        self.assertEqual(claim["routing"], "auto_accept_candidate")
        self.assertGreaterEqual(claim["confidence"], 0.80)

    def test_water_percentage_attaches_and_auto_accepts(self):
        _, claims = claims_by_indicator(
            "Greywater is treated and reused for gardens, saving 48% of fresh water.",
            file_name="Water Utility Statement.pdf",
        )
        claim = claims["water_recycling"]
        self.assertEqual(claim["measurable_value"], 48)
        self.assertEqual(claim["unit"], "percent")
        self.assertEqual(claim["routing"], "auto_accept_candidate")

    def test_self_declared_policy_never_auto_accepts(self):
        _, claims = claims_by_indicator(
            "Guests receive refillable glass bottles instead of disposable plastic bottles.",
            file_name="Environmental Policy.docx",
        )
        claim = claims["plastic_reduction"]
        self.assertEqual(claim["routing"], "auditor_review")

    def test_contrastive_contradiction_is_flagged(self):
        _, claims = claims_by_indicator(
            "The hotel claims plastic-free rooms, but single-use plastic bottles "
            "are provided in every room.",
            file_name="Guest Feedback Report.pdf",
        )
        claim = claims["plastic_reduction"]
        self.assertEqual(claim["entailment"]["label"], "contradiction")
        self.assertIn("AI_CONTRADICTION", claim["flags"])
        self.assertEqual(claim["routing"], "auditor_review")

    def test_measurement_variants_ranges_and_denominators(self):
        measurements = extract_measurements(
            "Renewable share rose 40-50%, up 5 percentage points; consumption "
            "was 12.5 kWh per guest-night and 310 KL, with 68 per cent local "
            "sourcing and 2.5 tonnes recycled."
        )
        by_unit = {}
        for item in measurements:
            by_unit.setdefault(item["unit"], item)
        self.assertEqual(by_unit["percent"]["value"], 40)
        self.assertEqual(by_unit["percent"]["value_high"], 50)
        self.assertEqual(by_unit["percentage_points"]["value"], 5)
        self.assertEqual(by_unit["kWh/guest-night"]["value"], 12.5)
        self.assertEqual(by_unit["litres"]["value"], 310000)
        self.assertEqual(by_unit["kg"]["value"], 2500)
        percents = [m["value"] for m in measurements if m["unit"] == "percent"]
        self.assertIn(68, percents)

    def test_semantic_calibration_is_backend_aware_and_monotonic(self):
        # TF-IDF cosine is naturally far lower than transformer cosine for
        # the same true claim; calibration must not penalise TF-IDF mode.
        self.assertGreater(calibrate_semantic_similarity(0.16, "tfidf"), 0.75)
        self.assertLess(calibrate_semantic_similarity(0.16, "sentence-transformers"), 0.35)
        self.assertLess(
            calibrate_semantic_similarity(0.05, "tfidf"),
            calibrate_semantic_similarity(0.20, "tfidf"),
        )

    def test_routing_gates(self):
        strong = dict(confidence=0.92, classifier_probability=0.95,
                      entailment_label="entailment", contradiction=0.03,
                      vague=False, has_anomaly=False, entailment_score=0.92,
                      neutral_score=0.05, semantic_calibrated=0.90,
                      source_quality=0.90, extraction_confidence=0.92,
                      measurable=True)
        self.assertEqual(route_claim(source_type="third_party", **strong),
                         "auto_accept_candidate")
        self.assertEqual(
            route_claim(source_type="third_party", **{**strong, "measurable": False}),
            "auditor_review",
        )
        self.assertEqual(
            route_claim(source_type="independent", **{**strong, "measurable": False,
                                                       "source_quality": 0.95}),
            "auto_accept_candidate",
        )
        self.assertEqual(route_claim(source_type="self_declared", **strong),
                         "auditor_review")
        self.assertEqual(route_claim(source_type="hotel_record", **strong),
                         "auditor_review")
        self.assertEqual(route_claim(source_type="third_party",
                                     **{**strong, "has_anomaly": True}),
                         "auditor_review")
        self.assertEqual(route_claim(source_type="independent",
                                     **{**strong, "confidence": 0.40}),
                         "insufficient_evidence")


    def test_adverse_practice_never_auto_accepts(self):
        cases = [
            ("Disposable plastic bottles, straws and cutlery are provided throughout the hotel.",
             "Independent Sustainability Audit Report.pdf", "plastic_reduction"),
            ("The website promotes electric transfers, but the only shuttle is an old diesel vehicle.",
             "Independent Sustainability Audit Report.pdf", "low_carbon_transport"),
            ("Almost all food and amenities are imported from distant suppliers.",
             "Independent Sustainability Audit Report.pdf", "local_sourcing"),
            ("The hotel claims certified seafood, but supplier records show uncertified imports.",
             "Independent Sustainability Audit Report.pdf", "certified_products"),
            ("The hotel claims full compliance, but its environmental consent expired two years ago.",
             "Independent Sustainability Audit Report.pdf", "legal_compliance"),
        ]
        for text, file_name, indicator in cases:
            with self.subTest(indicator=indicator):
                _, claims = claims_by_indicator(text, file_name=file_name)
                self.assertIn(indicator, claims)
                claim = claims[indicator]
                self.assertEqual(claim["routing"], "auditor_review")
                self.assertIn("AI_CONTRADICTION", claim["flags"])
                self.assertFalse(claim["safety_gates"]["passed"])
                self.assertTrue(claim["routing_reason"])

    def test_strong_independent_presence_claim_auto_accepts(self):
        _, claims = claims_by_indicator(
            "Cultural heritage tours support local artisans and performers.",
            file_name="05-Community-and-Staff-Audit-Report.pdf",
        )
        claim = claims["community_culture"]
        self.assertEqual(claim["routing"], "auto_accept_candidate")
        self.assertTrue(claim["safety_gates"]["passed"])
        self.assertIn("safety gates passed", claim["routing_reason"])

    def test_ocr_noise_presence_claim_routes_to_auditor(self):
        _, claims = claims_by_indicator(
            "Visit0rs can charge electric cars ovemight in the basement.",
            file_name="Independent Sustainability Audit Report.pdf",
        )
        claim = claims["low_carbon_transport"]
        self.assertEqual(claim["routing"], "auditor_review")
        self.assertTrue(claim["safety_gates"]["ocr_noise"])

    def test_seed_evaluation_reports_metrics(self):
        metrics = evaluate_claim_classifier()
        self.assertEqual(metrics["test_examples"], 90)
        self.assertGreater(metrics["micro"]["f1"], 0.5)
        self.assertIn("not real-world", metrics["warning"])


if __name__ == "__main__":
    unittest.main()


class OptionalAdapterAndAnomalyTests(unittest.TestCase):
    def test_llm_citation_validation_discards_invented_snippet(self):
        import io
        import json as json_module
        from unittest.mock import patch
        import ai_engine

        payload = {
            "candidates": [{"content": {"parts": [{"text": json_module.dumps({
                "claims": [
                    {"indicator_id": "renewable_energy",
                     "evidence_snippet": "Rooftop panels generate most electricity",
                     "confidence": 0.9},
                    {"indicator_id": "water_recycling",
                     "evidence_snippet": "Invented wastewater evidence not in document",
                     "confidence": 0.95},
                ]
            })}]}}]
        }

        class FakeResponse:
            def __enter__(self):
                return io.BytesIO(json_module.dumps(payload).encode())
            def __exit__(self, *args):
                return False

        env = {"GEMINI_API_KEY": "test-key-not-real", "AI_LLM_PROVIDER": "gemini"}
        with patch.dict(os.environ, env, clear=False):
            with patch.object(ai_engine.urllib.request, "urlopen", return_value=FakeResponse()):
                claims, info = ai_engine._llm_claims(
                    "Rooftop panels generate most electricity for the hotel."
                )
        self.assertEqual(info["llm_status"], "ok")
        self.assertEqual([c["indicator_id"] for c in claims], ["renewable_energy"])

    def test_isolation_forest_anomaly_path(self):
        from ai_engine import detect_anomalies
        measurements = [
            {"value": value, "unit": "kWh", "text": f"{value} kWh"}
            for value in [10000, 10200, 9900, 10100, 10050, 9950, 10080, 900000]
        ]
        flags = detect_anomalies(measurements)
        self.assertTrue(any(flag["method"] == "isolation-forest" for flag in flags))
