"""Advanced hybrid AI evidence analysis for GreenTrust.

Local-first pipeline:
  evidence chunking -> semantic retrieval -> multi-label ML classifier
  -> entailment/contradiction check -> confidence fusion -> auditor routing

The default runnable path uses scikit-learn TF-IDF semantic retrieval and a
logistic-regression claim classifier trained on the shipped curated seed data.
Sentence-transformer embeddings, a cross-encoder NLI model and an LLM adapter
are optional, lazy-loaded integrations.  ``model_info`` always states which
backend actually ran; the TF-IDF fallback is never presented as a transformer.
"""

from __future__ import annotations

import json
import math
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_score, recall_score
from sklearn.model_selection import train_test_split
from sklearn.multiclass import OneVsRestClassifier
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.preprocessing import MultiLabelBinarizer

AI_ENGINE_VERSION = "greentrust-hybrid-ai-v2"
CALIBRATION_VERSION = "confidence-calibration-v2"
AUTO_ACCEPT_SAFETY_VERSION = "auto-accept-safety-v1"
CLASSIFIER_VERSION = "claim-logreg-seed-v1"
DATA_PATH = Path(__file__).resolve().parent / "data" / "claim_training_data.json"

# Indicator taxonomy mirrors backend/src/phase2/scoring.js.  Prototypes are
# semantic descriptions/examples, deliberately broader than exact keywords.
INDICATORS: Dict[str, Dict[str, str]] = {
    "renewable_energy": {"category": "energy", "label": "Renewable energy use", "prototype": "Clean power generated from sunlight wind water biomass geothermal or renewable electricity purchases, photovoltaic panels supplying the hotel."},
    "energy_consumption": {"category": "energy", "label": "Energy consumption measured", "prototype": "Metered electricity and power consumption in kilowatt hours, utility demand and energy use per occupied room."},
    "energy_efficiency": {"category": "energy", "label": "Energy efficiency measures", "prototype": "Efficient lighting cooling pumps insulation sensors and equipment that reduce electricity needed for hotel operations."},
    "energy_monitoring": {"category": "energy", "label": "Energy monitoring / policy", "prototype": "Tracking electricity meters dashboards targets anomalies and department energy performance to manage power demand."},
    "low_carbon_transport": {"category": "energy", "label": "Low-carbon transport", "prototype": "Electric vehicle charging bicycles electric shuttle hybrid transfers walking and public transport reducing travel emissions."},
    "water_consumption": {"category": "water", "label": "Water consumption measured", "prototype": "Measured municipal borewell and total water demand in litres kilolitres or cubic metres per guest night."},
    "water_recycling": {"category": "water", "label": "Water recycling / reuse", "prototype": "Greywater wastewater sewage or effluent treated purified and reused for gardens flushing cooling or cleaning."},
    "rainwater_harvesting": {"category": "water", "label": "Rainwater harvesting", "prototype": "Capturing roof runoff rainfall and stormwater in tanks recharge pits or groundwater recharge structures."},
    "water_efficiency": {"category": "water", "label": "Water-saving fixtures / linen reuse", "prototype": "Low flow taps showers dual flush aerators drip irrigation towel and linen reuse reducing water demand."},
    "water_monitoring": {"category": "water", "label": "Water monitoring", "prototype": "Flow meters leak detection night flow alerts and dashboards tracking water by department or guest night."},
    "waste_segregation": {"category": "waste", "label": "Waste segregation", "prototype": "Sorting wet dry organic recyclable hazardous and residual waste into separate labelled bins at source."},
    "recycling_composting": {"category": "waste", "label": "Recycling / composting", "prototype": "Composting food and garden organics and recycling glass metal paper cardboard oil or packaging."},
    "plastic_reduction": {"category": "waste", "label": "Single-use plastic reduction", "prototype": "Replacing disposable plastic bottles straws cutlery toiletries and packaging with refillable reusable alternatives."},
    "food_waste": {"category": "waste", "label": "Food-waste reduction", "prototype": "Measuring buffet leftovers forecasting portions donating surplus edible food and reducing discarded meals."},
    "safe_waste_disposal": {"category": "waste", "label": "Safe / authorised waste disposal", "prototype": "Licensed authorised contractors collecting hazardous chemical medical residual waste with transfer receipts."},
    "local_sourcing": {"category": "sourcing", "label": "Local sourcing", "prototype": "Buying food produce crafts and services from nearby farmers makers and regional suppliers."},
    "certified_products": {"category": "sourcing", "label": "Certified / responsible products", "prototype": "Fair trade eco labelled certified seafood timber paper chemicals and responsibly sourced products."},
    "seasonal_menu": {"category": "sourcing", "label": "Seasonal menu", "prototype": "Menus designed around produce fruit vegetables and ingredients currently in season and locally harvested."},
    "supplier_policy": {"category": "sourcing", "label": "Supplier policy", "prototype": "Supplier code ethical procurement labour packaging origin disclosure and vendor compliance requirements."},
    "local_employment": {"category": "community", "label": "Local employment", "prototype": "Hiring employees residents and young people from nearby villages district and surrounding community."},
    "staff_welfare": {"category": "community", "label": "Fair wages / staff training", "prototype": "Fair timely wages benefits health insurance leave safety career development and employee welfare."},
    "community_culture": {"category": "community", "label": "Community & cultural support", "prototype": "Supporting local artisans cultural heritage performers village projects festivals and community initiatives."},
    "sustainability_policy": {"category": "management", "label": "Sustainability / environmental policy", "prototype": "Formal environmental sustainability policy commitments responsibilities and management objectives."},
    "legal_compliance": {"category": "management", "label": "Legal compliance / licence", "prototype": "Valid operating licence environmental consent permits regulatory compliance and inspection approvals."},
    "management_training": {"category": "management", "label": "Staff sustainability training", "prototype": "Training employees and managers in sustainability environmental awareness waste water energy and responsible tourism."},
    "guest_engagement": {"category": "management", "label": "Guest engagement", "prototype": "Encouraging guests visitors to save water reuse linen refill bottles recycle and act responsibly."},
    "reporting_improvement": {"category": "management", "label": "Reporting & improvement plan", "prototype": "Sustainability reporting targets baseline annual review corrective actions and improvement planning."},
}
INDICATOR_IDS = list(INDICATORS)

# Concrete NLI hypotheses: a generic "implements X" hypothesis is too weak
# for contradiction detection (e.g. plastic-free claim vs bottles provided).
NLI_HYPOTHESES = {
    "renewable_energy": "The hotel uses renewable energy such as solar power.",
    "energy_consumption": "The hotel measures its electricity consumption.",
    "energy_efficiency": "The hotel uses energy-efficient equipment or lighting.",
    "energy_monitoring": "The hotel monitors and manages its energy use.",
    "low_carbon_transport": "The hotel supports low-carbon transport such as electric vehicles or bicycles.",
    "water_consumption": "The hotel measures its water consumption.",
    "water_recycling": "The hotel treats and reuses wastewater instead of discharging it untreated.",
    "rainwater_harvesting": "The hotel collects and stores rainwater for use.",
    "water_efficiency": "The hotel saves water through efficient fixtures or linen and towel reuse.",
    "water_monitoring": "The hotel monitors water use and detects leaks.",
    "waste_segregation": "The hotel separates waste into different categories at source.",
    "recycling_composting": "The hotel recycles or composts waste instead of mixing it together.",
    "plastic_reduction": "The hotel does not provide single-use plastic items to guests.",
    "food_waste": "The hotel reduces or donates surplus food instead of discarding it.",
    "safe_waste_disposal": "The hotel disposes of hazardous waste through authorised contractors.",
    "local_sourcing": "The hotel buys supplies from local producers or suppliers.",
    "certified_products": "The hotel buys certified or responsibly sourced products.",
    "seasonal_menu": "The hotel serves seasonal food on its menu.",
    "supplier_policy": "The hotel has an ethical supplier or procurement policy.",
    "local_employment": "The hotel employs people from the local community.",
    "staff_welfare": "The hotel pays fair wages and supports staff welfare.",
    "community_culture": "The hotel supports the local community and culture.",
    "sustainability_policy": "The hotel has a formal sustainability or environmental policy.",
    "legal_compliance": "The hotel holds valid licences and complies with environmental law.",
    "management_training": "The hotel trains staff in sustainability practices.",
    "guest_engagement": "The hotel encourages guests to act sustainably.",
    "reporting_improvement": "The hotel reports sustainability performance and improvement targets.",
}

VAGUE_PHRASES = (
    "eco-friendly", "eco friendly", "green hotel", "environmentally friendly",
    "sustainable hotel", "we care for nature", "best green practices",
    "nature friendly", "protects the planet", "truly sustainable",
    "love the planet", "mother nature", "best for nature", "green practices",
)
NEGATION_RE = re.compile(
    r"\b(no|not|never|without|none|stopped|discontinued|untreated|"
    r"does not|do not|did not|isn't|aren't|wasn't|weren't|fails? to|failed to)\b",
    re.I,
)
# Measurement grammar.  Note: a trailing \b after "%" never matches before a
# space ("% of" has no word boundary), which previously dropped every bare
# percentage.  Units therefore use explicit lookaheads instead of \b.
_UNIT_PATTERN = (
    r"(?:percentage\s+points?|per\s+cent|percent|%|kwh|mwh|kw|mw|kl|"
    r"kilolitres?|kiloliters?|m3|m³|cubic\s+metres?|cubic\s+meters?|"
    r"litres?|liters?|kg|tonnes?|tons?|rooms?|staff|employees|suppliers|"
    r"bins?|vehicles?|kilometres?|kilometers?|km)"
)
_DENOMINATOR_PATTERN = (
    r"(?:\s*(?:/|per)\s*(guest[-\s]?nights?|occupied[-\s]?rooms?|room[-\s]?nights?|guests?|rooms?|days?|months?|years?))?"
)
MEASUREMENT_RE = re.compile(
    r"(?<![\w.])([+-]?\d[\d,]*(?:\.\d+)?)"
    r"(?:\s*(?:-|–|—|to)\s*([+-]?\d[\d,]*(?:\.\d+)?))?"
    r"\s*(" + _UNIT_PATTERN + r")(?![a-z])"
    + _DENOMINATOR_PATTERN,
    re.I,
)
DATE_RE = re.compile(
    r"\b(?:valid until|valid till|valid through|expiry|expires|renewed|issued|dated)?\s*"
    r"(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|"
    r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})\b",
    re.I,
)


def _clip(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return float(max(low, min(high, value)))


def _round(value: float, digits: int = 4) -> float:
    return round(float(value), digits)


# --- Confidence calibration (v2) -------------------------------------------
# Raw cosine scales differ by backend: on the shipped seed set, TF-IDF
# true-claim similarity has median 0.069 / p90 0.207, while transformer
# cosine for true claims is typically far higher.  Feeding raw cosine into
# one fusion formula therefore penalised TF-IDF mode unfairly (a solar claim
# with 94% classifier probability scored only 71% confidence).  Each backend
# is mapped through a logistic calibration anchored on its seed-set
# true/false similarity distributions, so calibrated values are comparable.
SEMANTIC_CALIBRATION = {
    # backend: (midpoint, scale) for 1 / (1 + exp(-(sim - midpoint)/scale))
    "tfidf": (0.060, 0.055),
    "sentence-transformers": (0.280, 0.090),
}
CONFIDENCE_WEIGHTS = {
    "classifier": 0.36,
    "semantic_calibrated": 0.20,
    "entailment": 0.22,
    "extraction": 0.08,
    "source_quality": 0.14,
}
AUTO_ACCEPT_MIN_CONFIDENCE = 0.80
AUTO_ACCEPT_MIN_CLASSIFIER = 0.75
AUTO_ACCEPT_MIN_ENTAILMENT = 0.80
AUTO_ACCEPT_MAX_NEUTRAL = 0.20
AUTO_ACCEPT_MAX_CONTRADICTION = 0.10
AUTO_ACCEPT_MIN_SEMANTIC_CALIBRATED = 0.50
AUTO_ACCEPT_MIN_SOURCE_QUALITY = 0.90
AUTO_ACCEPT_MIN_EXTRACTION_CONFIDENCE = 0.75
# Presence-only evidence may auto-accept only with materially stronger
# signals: independent evidence at the thresholds below, or third-party
# evidence at still higher thresholds.  Other presence-only claims need a
# measurable value or an auditor.
AUTO_ACCEPT_PRESENCE_MIN_CONFIDENCE = 0.88
AUTO_ACCEPT_PRESENCE_MIN_CLASSIFIER = 0.85
AUTO_ACCEPT_PRESENCE_MIN_ENTAILMENT = 0.85
AUTO_ACCEPT_PRESENCE_MIN_SEMANTIC_CALIBRATED = 0.70
AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_CONFIDENCE = 0.93
AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_CLASSIFIER = 0.93
AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_ENTAILMENT = 0.90
AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_SEMANTIC_CALIBRATED = 0.85
AUDITOR_REVIEW_MIN_CONFIDENCE = 0.50
# Only independent / third-party evidence may auto-accept.  Self-declared
# policy text and hotel records always need a human auditor, however
# confident the claim detection is.
AUTO_ACCEPT_SOURCE_TYPES = {"independent", "third_party"}

CONTRASTIVE_RE = re.compile(r"\b(but|however|yet|although|despite|whereas)\b", re.I)
OCR_NOISE_RE = re.compile(r"\b[a-z]+[0-9][a-z]+\b|\b[a-z]+[0-9]{2,}[a-z]+\b", re.I)
# Adverse-practice cues are deliberately semantic categories, not exact
# evaluation sentences: fossil transport, invalid/uncertified status,
# import dependence, disposable items actually provided, and untreated or
# mixed waste/sewage.  Mixed/contrastive evidence always needs a human.
ADVERSE_EVIDENCE_PATTERNS = (
    ("fossil-fuel transport", re.compile(r"\b(diesel|petrol|gasoline|fossil[- ]fuel)\b", re.I)),
    ("uncertified or unlicensed status", re.compile(r"\b(uncertified|unlicensed|unlicenced|invalid (licence|license|permit|certificate|consent))\b", re.I)),
    ("expired licence/certificate/consent", re.compile(
        r"\b(expired|expiry|lapsed)\b[^.]{0,50}\b(licence|license|permit|certificate|consent|compliance)\b|"
        r"\b(licence|license|permit|certificate|consent)\b[^.]{0,50}\b(expired|lapsed)\b", re.I)),
    ("import dependence", re.compile(
        r"\b(almost all|most|majority|all|mainly|primarily)\b[^.]{0,60}\b(imported|imports|distant suppliers?)\b|"
        r"\b(imported|imports)\b[^.]{0,40}\b(distant|foreign|overseas)\b|"
        r"\bdistant suppliers?\b|\bfrozen imported\b", re.I)),
    ("disposable/single-use items provided", re.compile(
        r"\b(disposable|single[- ]use|plastic)\b[^.]{0,60}\b(provided|placed|supplied|used|throughout|every room|all rooms)\b|"
        r"\b(provided|placed|supplied)\b[^.]{0,60}\b(disposable|single[- ]use|plastic)\b", re.I)),
    ("untreated/mixed/dumped waste or sewage", re.compile(
        r"\b(untreated|mixed|mixes|dumped|discharged|landfilled|burned|burnt)\b[^.]{0,50}\b(waste|sewage|effluent|wastewater|rubbish|garbage)\b|"
        r"\b(waste|sewage|effluent|wastewater)\b[^.]{0,50}\b(untreated|mixed|dumped|discharged|landfilled|burned|burnt)\b", re.I)),
)
POSITIVE_NEGATION_RE = re.compile(
    r"\b(no|not|never|without)\b[^.]{0,45}\b(provide|provides|provided|use|uses|used|discharge|discharged|dump|dumped|mix|mixed|landfill|single[- ]use|disposable|plastic|untreated)\b",
    re.I,
)


def adverse_evidence_cues(evidence: str) -> List[str]:
    """Return human-readable adverse/mixed-evidence cues in a chunk."""
    text = evidence or ""
    cues = [label for label, pattern in ADVERSE_EVIDENCE_PATTERNS if pattern.search(text)]
    if CONTRASTIVE_RE.search(text):
        cues.append("contrastive/mixed evidence")
    return cues


def has_ocr_noise(evidence: str) -> bool:
    return bool(OCR_NOISE_RE.search(evidence or ""))


def calibrate_semantic_similarity(similarity: float, backend: str) -> float:
    midpoint, scale = SEMANTIC_CALIBRATION.get(backend, SEMANTIC_CALIBRATION["tfidf"])
    return _clip(1.0 / (1.0 + math.exp(-(float(similarity) - midpoint) / scale)))


def fuse_confidence(
    classifier_probability: float,
    semantic_calibrated: float,
    entailment_support: float,
    extraction_confidence: float,
    source_quality: float,
) -> float:
    return _clip(
        CONFIDENCE_WEIGHTS["classifier"] * _clip(classifier_probability)
        + CONFIDENCE_WEIGHTS["semantic_calibrated"] * _clip(semantic_calibrated)
        + CONFIDENCE_WEIGHTS["entailment"] * _clip(entailment_support)
        + CONFIDENCE_WEIGHTS["extraction"] * _clip(extraction_confidence)
        + CONFIDENCE_WEIGHTS["source_quality"] * _clip(source_quality)
    )


def route_claim_decision(
    confidence: float,
    classifier_probability: float,
    entailment_label: str,
    contradiction: float,
    source_type: str,
    vague: bool,
    has_anomaly: bool,
    *,
    entailment_score: Optional[float] = None,
    neutral_score: Optional[float] = None,
    semantic_calibrated: Optional[float] = None,
    source_quality: Optional[float] = None,
    extraction_confidence: Optional[float] = None,
    measurable: bool = False,
    evidence_text: str = "",
    competing_margin: Optional[float] = None,
    ocr_noise: Optional[bool] = None,
) -> Dict[str, Any]:
    """Principled routing with explicit auto-accept safety gates.

    Detection confidence alone never auto-verifies.  Auto-accept requires
    strong independent/third-party evidence, entailment support with low
    neutral/contradiction mass, no vague/anomaly/adverse/contrastive cues,
    adequate extraction quality, and either a measurable value or very
    strong independent/third-party presence-only evidence.
    """
    adverse_cues = adverse_evidence_cues(evidence_text)
    ocr = has_ocr_noise(evidence_text) if ocr_noise is None else bool(ocr_noise)
    failures: List[str] = []

    if contradiction >= 0.55 or entailment_label == "contradiction":
        failures.append("entailment contradiction")
    if adverse_cues:
        failures.append("adverse/mixed evidence: " + ", ".join(adverse_cues))
    if vague:
        failures.append("vague claim language")
    if has_anomaly:
        failures.append("anomalous measurement")
    if source_type not in AUTO_ACCEPT_SOURCE_TYPES:
        failures.append("source is not independent/third-party")
    if confidence < AUTO_ACCEPT_MIN_CONFIDENCE:
        failures.append("confidence below auto-accept threshold")
    if classifier_probability < AUTO_ACCEPT_MIN_CLASSIFIER:
        failures.append("classifier probability below auto-accept threshold")
    if entailment_label != "entailment":
        failures.append("entailment label is not entailment")
    if entailment_score is not None and entailment_score < AUTO_ACCEPT_MIN_ENTAILMENT:
        failures.append("entailment score below auto-accept threshold")
    if neutral_score is not None and neutral_score > AUTO_ACCEPT_MAX_NEUTRAL:
        failures.append("neutral entailment mass too high")
    if contradiction > AUTO_ACCEPT_MAX_CONTRADICTION:
        failures.append("contradiction score above auto-accept ceiling")
    if semantic_calibrated is not None and semantic_calibrated < AUTO_ACCEPT_MIN_SEMANTIC_CALIBRATED:
        failures.append("semantic match below auto-accept threshold")
    if source_quality is not None and source_quality < AUTO_ACCEPT_MIN_SOURCE_QUALITY:
        failures.append("source quality below auto-accept threshold")
    if extraction_confidence is not None and extraction_confidence < AUTO_ACCEPT_MIN_EXTRACTION_CONFIDENCE:
        failures.append("extraction confidence below auto-accept threshold")
    if competing_margin is not None and competing_margin < 0.02 and classifier_probability < 0.90:
        failures.append("competing indicator is too close")
    if ocr and (not measurable or confidence < 0.88 or (extraction_confidence is not None and extraction_confidence < 0.90)):
        failures.append("OCR-like noise needs human check")
    if not measurable:
        strong_presence = (
            source_type == "independent"
            and confidence >= AUTO_ACCEPT_PRESENCE_MIN_CONFIDENCE
            and classifier_probability >= AUTO_ACCEPT_PRESENCE_MIN_CLASSIFIER
            and (entailment_score is None or entailment_score >= AUTO_ACCEPT_PRESENCE_MIN_ENTAILMENT)
            and (semantic_calibrated is None or semantic_calibrated >= AUTO_ACCEPT_PRESENCE_MIN_SEMANTIC_CALIBRATED)
        ) or (
            source_type == "third_party"
            and confidence >= AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_CONFIDENCE
            and classifier_probability >= AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_CLASSIFIER
            and (entailment_score is None or entailment_score >= AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_ENTAILMENT)
            and (semantic_calibrated is None or semantic_calibrated >= AUTO_ACCEPT_THIRD_PARTY_PRESENCE_MIN_SEMANTIC_CALIBRATED)
        )
        if not strong_presence:
            failures.append("presence-only evidence is not strong independent/third-party evidence")

    gates = {
        "version": AUTO_ACCEPT_SAFETY_VERSION,
        "passed": not failures,
        "failures": failures,
        "measurable": bool(measurable),
        "adverse_cues": adverse_cues,
        "ocr_noise": ocr,
        "competing_margin": _round(competing_margin) if competing_margin is not None else None,
    }
    if vague and not measurable:
        return {"routing": "insufficient_evidence",
                "routing_reason": "Vague claim without a measurable value; insufficient evidence.",
                "safety_gates": gates}
    if confidence < AUDITOR_REVIEW_MIN_CONFIDENCE and not adverse_cues:
        return {"routing": "insufficient_evidence",
                "routing_reason": "AI confidence is below the auditor-review minimum; insufficient evidence.",
                "safety_gates": gates}
    if not failures:
        reason = (
            "Auto-accept safety gates passed: strong independent/third-party "
            + ("measurable evidence." if measurable else "presence-only evidence.")
        )
        return {"routing": "auto_accept_candidate", "routing_reason": reason,
                "safety_gates": gates}
    return {"routing": "auditor_review",
            "routing_reason": "Routed to auditor: " + "; ".join(failures) + ".",
            "safety_gates": gates}


def route_claim(*args: Any, **kwargs: Any) -> str:
    return route_claim_decision(*args, **kwargs)["routing"]


def normalize_text(value: str) -> str:
    return re.sub(r"[^a-z0-9%]+", " ", (value or "").lower()).strip()


def load_training_examples() -> List[Dict[str, Any]]:
    payload = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    return list(payload.get("examples", []))


def _feature_pipeline() -> FeatureUnion:
    return FeatureUnion([
        ("word", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
        ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2, sublinear_tf=True)),
    ])


def _classifier() -> Pipeline:
    return Pipeline([
        ("features", _feature_pipeline()),
        ("clf", OneVsRestClassifier(
            LogisticRegression(max_iter=1200, C=5.0, class_weight="balanced", solver="liblinear")
        )),
    ])


@dataclass
class TrainedClaimClassifier:
    model: Pipeline
    binarizer: MultiLabelBinarizer
    training_examples: int

    def predict_probabilities(self, texts: Sequence[str]) -> np.ndarray:
        if not texts:
            return np.empty((0, len(INDICATOR_IDS)))
        raw = self.model.predict_proba(list(texts))
        # OneVsRestClassifier returns a list of per-label arrays in some
        # scikit-learn versions and a 2-D array in others.
        if isinstance(raw, list):
            columns = []
            for item in raw:
                arr = np.asarray(item)
                columns.append(arr[:, 1] if arr.ndim == 2 and arr.shape[1] > 1 else arr.ravel())
            probs = np.column_stack(columns)
        else:
            probs = np.asarray(raw, dtype=float)
        # Align columns to INDICATOR_IDS even if a label was absent in a split.
        aligned = np.zeros((len(texts), len(INDICATOR_IDS)), dtype=float)
        for j, label in enumerate(self.binarizer.classes_):
            if label in INDICATOR_IDS and j < probs.shape[1]:
                aligned[:, INDICATOR_IDS.index(label)] = probs[:, j]
        return np.clip(aligned, 0.0, 1.0)


def train_claim_classifier(examples: Optional[Sequence[Dict[str, Any]]] = None) -> TrainedClaimClassifier:
    rows = list(examples if examples is not None else load_training_examples())
    texts = [str(row.get("text", "")) for row in rows]
    labels = [list(row.get("labels", [])) for row in rows]
    binarizer = MultiLabelBinarizer(classes=INDICATOR_IDS)
    y = binarizer.fit_transform(labels)
    model = _classifier()
    model.fit(texts, y)
    return TrainedClaimClassifier(model=model, binarizer=binarizer, training_examples=len(rows))


def evaluate_claim_classifier(test_size: float = 0.25, random_state: int = 42) -> Dict[str, Any]:
    """Held-out evaluation on the curated seed set (not real-world accuracy)."""
    rows = load_training_examples()
    # Stratify by first label / negative so every indicator is represented.
    strata = [(row.get("labels") or ["__negative__"])[0] for row in rows]
    train_rows, test_rows = train_test_split(
        rows, test_size=test_size, random_state=random_state, stratify=strata
    )
    classifier = train_claim_classifier(train_rows)
    binarizer = MultiLabelBinarizer(classes=INDICATOR_IDS)
    y_true = binarizer.fit_transform([row.get("labels", []) for row in test_rows])
    probs = classifier.predict_probabilities([row["text"] for row in test_rows])
    y_pred = (probs >= 0.5).astype(int)
    return {
        "dataset": "curated seed/synthetic examples shipped in processor/data/claim_training_data.json",
        "warning": "Held-out seed metrics only; not real-world hotel-document accuracy.",
        "train_examples": len(train_rows),
        "test_examples": len(test_rows),
        "threshold": 0.5,
        "micro": {
            "precision": _round(precision_score(y_true, y_pred, average="micro", zero_division=0)),
            "recall": _round(recall_score(y_true, y_pred, average="micro", zero_division=0)),
            "f1": _round(f1_score(y_true, y_pred, average="micro", zero_division=0)),
        },
        "macro": {
            "precision": _round(precision_score(y_true, y_pred, average="macro", zero_division=0)),
            "recall": _round(recall_score(y_true, y_pred, average="macro", zero_division=0)),
            "f1": _round(f1_score(y_true, y_pred, average="macro", zero_division=0)),
        },
    }


class SemanticRetriever:
    """Transformer embeddings when available; TF-IDF semantic fallback otherwise."""

    def __init__(self) -> None:
        self.requested_backend = os.getenv("AI_EMBEDDING_BACKEND", "auto").strip().lower()
        self.model_name = os.getenv("AI_EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        self.backend = "tfidf"
        self.error: Optional[str] = None
        self._transformer = None
        self._prototype_embeddings = None
        self._vectorizer: Optional[TfidfVectorizer] = None
        self._prototype_matrix = None
        prototypes = [INDICATORS[i]["prototype"] for i in INDICATOR_IDS]
        if self.requested_backend in {"auto", "transformer", "sentence-transformers"}:
            try:
                from sentence_transformers import SentenceTransformer  # type: ignore

                self._transformer = SentenceTransformer(self.model_name)
                self._prototype_embeddings = np.asarray(
                    self._transformer.encode(prototypes, normalize_embeddings=True), dtype=float
                )
                self.backend = "sentence-transformers"
            except Exception as exc:  # missing package/model/network: honest fallback
                self.error = f"{type(exc).__name__}: {exc}"[:300]
                self._transformer = None
        if self.backend != "sentence-transformers":
            # Word+char TF-IDF gives paraphrase-tolerant lexical-semantic retrieval.
            self._vectorizer = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True)
            # Fit on prototypes + seed examples for a richer vocabulary.
            seed_texts = [row["text"] for row in load_training_examples()]
            self._vectorizer.fit(prototypes + seed_texts)
            self._prototype_matrix = self._vectorizer.transform(prototypes)

    @property
    def model_info(self) -> Dict[str, Any]:
        return {
            "embedding_backend": self.backend,
            "embedding_model": self.model_name if self.backend == "sentence-transformers" else "tfidf-word-ngram-prototype-retrieval",
            "requested_embedding_backend": self.requested_backend,
            "embedding_fallback_reason": self.error if self.backend != "sentence-transformers" else None,
        }

    def similarities(self, texts: Sequence[str]) -> np.ndarray:
        if not texts:
            return np.empty((0, len(INDICATOR_IDS)))
        if self.backend == "sentence-transformers" and self._transformer is not None:
            embeddings = np.asarray(
                self._transformer.encode(list(texts), normalize_embeddings=True), dtype=float
            )
            return np.clip(embeddings @ self._prototype_embeddings.T, -1.0, 1.0)
        assert self._vectorizer is not None and self._prototype_matrix is not None
        matrix = self._vectorizer.transform(list(texts))
        # TF-IDF rows are L2-normalised by default, so dot product = cosine.
        return np.asarray((matrix @ self._prototype_matrix.T).todense(), dtype=float)


class EntailmentChecker:
    """Optional cross-encoder NLI with a clearly named local fallback."""

    def __init__(self) -> None:
        self.model_name = os.getenv("AI_NLI_MODEL", "").strip()
        self.backend = "semantic-negation-fallback"
        self.error: Optional[str] = None
        self._model = None
        if self.model_name:
            try:
                from sentence_transformers import CrossEncoder  # type: ignore

                self._model = CrossEncoder(self.model_name)
                self.backend = "cross-encoder-nli"
            except Exception as exc:
                self.error = f"{type(exc).__name__}: {exc}"[:300]
                self._model = None

    @property
    def model_info(self) -> Dict[str, Any]:
        return {
            "entailment_backend": self.backend,
            "entailment_model": self.model_name if self.backend == "cross-encoder-nli" else None,
            "entailment_fallback_reason": self.error,
        }

    def _fallback_scores(self, evidence: str, semantic_similarity: float,
                         classifier_probability: float) -> Dict[str, float]:
        # Positive negations ("does not provide single-use plastic") support
        # the claim; other negations and adverse/mixed practices contradict it.
        negation = bool(NEGATION_RE.search(evidence)) and not bool(
            POSITIVE_NEGATION_RE.search(evidence)
        )
        adverse = bool(adverse_evidence_cues(evidence))
        support = _clip(0.55 * classifier_probability + 0.45 * _clip(semantic_similarity))
        if (negation or adverse) and support >= 0.30:
            contradiction = _clip(0.55 + 0.40 * support)
            return {"entailment": max(0.0, 1 - contradiction - 0.08),
                    "neutral": 0.08, "contradiction": contradiction}
        if support >= 0.55:
            entailment = _clip(0.45 + 0.50 * support)
            return {"entailment": entailment,
                    "neutral": max(0.03, 1 - entailment - 0.03),
                    "contradiction": 0.03}
        return {"entailment": support * 0.7,
                "neutral": 1 - support * 0.7 - 0.05,
                "contradiction": 0.05}

    def _nli_scores(self, evidence: str, hypothesis: str) -> Optional[Dict[str, float]]:
        if self._model is None:
            return None
        try:
            raw = np.asarray(self._model.predict([(evidence, hypothesis)]), dtype=float).ravel()
            labels = [x.strip().lower() for x in os.getenv("AI_NLI_LABELS", "").split(",") if x.strip()]
            if len(labels) != len(raw):
                config = getattr(getattr(self._model, "model", None), "config", None)
                id2label = getattr(config, "id2label", {}) or {}
                labels = [str(id2label.get(i, id2label.get(str(i), ""))).lower()
                          for i in range(len(raw))]
            if not any(labels):
                labels = ["contradiction", "entailment", "neutral"][: len(raw)]
            exp = np.exp(raw - np.max(raw))
            probs = exp / exp.sum()
            scores = {"entailment": 0.0, "neutral": 0.0, "contradiction": 0.0}
            for label, prob in zip(labels, probs):
                for key in scores:
                    if key in label:
                        scores[key] = float(prob)
            return scores
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"[:300]
            self.backend = "semantic-negation-fallback"
            return None

    def check(self, evidence: str, indicator_id: str, semantic_similarity: float, classifier_probability: float) -> Dict[str, Any]:
        hypothesis = NLI_HYPOTHESES.get(
            indicator_id,
            f"The hotel implements {INDICATORS[indicator_id]['label'].lower()}.",
        )
        fallback = self._fallback_scores(evidence, semantic_similarity, classifier_probability)
        nli = self._nli_scores(evidence, hypothesis)
        if nli is None:
            scores = fallback
            backend = "semantic-negation-fallback"
        else:
            # Benchmark finding: small NLI cross-encoders alone are weak at
            # positive entailment for hotel paraphrases but strong on clear
            # contradictions.  Fuse 50/50 with the semantic/classifier
            # fallback so neither signal can single-handedly verify or
            # contradict a claim.
            scores = {key: 0.5 * nli[key] + 0.5 * fallback[key] for key in fallback}
            total = sum(scores.values()) or 1.0
            scores = {key: value / total for key, value in scores.items()}
            backend = "cross-encoder-nli+fallback-fusion"
        label = max(scores, key=scores.get)
        result = {"label": label,
                  "scores": {k: _round(v) for k, v in scores.items()},
                  "backend": backend, "hypothesis": hypothesis}
        if nli is not None:
            result["nli_scores"] = {k: _round(v) for k, v in nli.items()}
        return result


def segment_evidence(text: str, max_chunks: int = 240) -> List[Dict[str, Any]]:
    """Sentence/line chunks with line references (page refs when markers exist)."""
    chunks: List[Dict[str, Any]] = []
    page = 1
    for line_no, raw_line in enumerate((text or "").splitlines(), start=1):
        line = re.sub(r"\s+", " ", raw_line).strip()
        page_match = re.match(r"^(?:page|p\.?)\s*(\d+)\b", line, re.I)
        if page_match:
            page = int(page_match.group(1))
        if len(line) < 12:
            continue
        # Split long lines into sentences while retaining the source line.
        parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", line)
        for part in parts:
            part = part.strip(" -•\t")
            if len(part) < 12:
                continue
            chunks.append({
                "text": part[:900],
                "line_start": line_no,
                "line_end": line_no,
                "page": page,
                "reference": f"page {page}, line {line_no}",
            })
            if len(chunks) >= max_chunks:
                return chunks
    if not chunks and (text or "").strip():
        chunks.append({"text": re.sub(r"\s+", " ", text).strip()[:900],
                       "line_start": 1, "line_end": 1, "page": 1,
                       "reference": "page 1, line 1"})
    return chunks


_UNIT_NORMALIZATION = {
    "%": ("percent", 1.0), "percent": ("percent", 1.0), "per cent": ("percent", 1.0),
    "percentage point": ("percentage_points", 1.0),
    "percentage points": ("percentage_points", 1.0),
    "kwh": ("kWh", 1.0), "mwh": ("kWh", 1000.0), "kw": ("kW", 1.0), "mw": ("kW", 1000.0),
    "kl": ("litres", 1000.0), "kilolitre": ("litres", 1000.0), "kilolitres": ("litres", 1000.0),
    "kiloliter": ("litres", 1000.0), "kiloliters": ("litres", 1000.0),
    "m3": ("litres", 1000.0), "m³": ("litres", 1000.0),
    "cubic metre": ("litres", 1000.0), "cubic metres": ("litres", 1000.0),
    "cubic meter": ("litres", 1000.0), "cubic meters": ("litres", 1000.0),
    "litre": ("litres", 1.0), "litres": ("litres", 1.0), "liter": ("litres", 1.0), "liters": ("litres", 1.0),
    "kg": ("kg", 1.0), "tonne": ("kg", 1000.0), "tonnes": ("kg", 1000.0),
    "ton": ("kg", 1000.0), "tons": ("kg", 1000.0),
    "km": ("km", 1.0), "kilometre": ("km", 1.0), "kilometres": ("km", 1.0),
    "kilometer": ("km", 1.0), "kilometers": ("km", 1.0),
}


def _normalize_denominator(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    cleaned = re.sub(r"[\s]+", "-", value.strip().lower())
    return cleaned.rstrip("s") if cleaned not in {"guest-night"} else cleaned


def extract_measurements(text: str) -> List[Dict[str, Any]]:
    """Extract values with normalised units, ranges and intensity denominators.

    Ranges ("40-50%", "40 to 50 percent") keep both bounds; ``value`` is the
    conservative lower bound so scoring never credits the optimistic end.
    Denominators ("12.5 kWh per guest-night") are preserved in the unit.
    """
    measurements = []
    for match in MEASUREMENT_RE.finditer(text or ""):
        raw_low = float(match.group(1).replace(",", ""))
        raw_high = float(match.group(2).replace(",", "")) if match.group(2) else None
        raw_unit = re.sub(r"\s+", " ", match.group(3).strip().lower())
        unit, factor = _UNIT_NORMALIZATION.get(raw_unit, (raw_unit, 1.0))
        denominator = _normalize_denominator(match.group(4))
        if denominator:
            unit = f"{unit}/{denominator}"
        item: Dict[str, Any] = {
            "value": _round(raw_low * factor, 3),
            "unit": unit,
            "raw_value": raw_low,
            "raw_unit": match.group(3),
            "text": match.group(0).strip(),
        }
        if raw_high is not None:
            item["value_low"] = _round(min(raw_low, raw_high) * factor, 3)
            item["value_high"] = _round(max(raw_low, raw_high) * factor, 3)
            item["value"] = item["value_low"]
            item["is_range"] = True
        if denominator:
            item["denominator"] = denominator
        measurements.append(item)
    return measurements[:40]


# Preferred measurement families per indicator, so a claim attaches its own
# value (62% renewable share) rather than an unrelated count in the chunk.
_MEASUREMENT_PREFERENCES: Dict[str, Tuple[str, ...]] = {
    "renewable_energy": ("percent", "kWh"),
    "energy_consumption": ("kWh", "percent"),
    "energy_efficiency": ("percent", "kWh"),
    "water_consumption": ("litres", "percent"),
    "water_recycling": ("percent", "litres"),
    "rainwater_harvesting": ("percent", "litres"),
    "water_efficiency": ("percent", "litres"),
    "recycling_composting": ("percent", "kg"),
    "plastic_reduction": ("percent", "kg"),
    "food_waste": ("percent", "kg"),
    "waste_segregation": ("percent", "kg", "bins"),
    "local_sourcing": ("percent", "suppliers"),
    "certified_products": ("percent",),
    "local_employment": ("percent", "employees", "staff"),
    "staff_welfare": ("percent", "employees", "staff"),
}


def select_measurement(
    indicator_id: str, measurements: Sequence[Dict[str, Any]]
) -> Optional[Dict[str, Any]]:
    if not measurements:
        return None
    preferences = _MEASUREMENT_PREFERENCES.get(indicator_id, ("percent",))
    for preferred in preferences:
        for item in measurements:
            base_unit = str(item.get("unit", "")).split("/")[0]
            if base_unit == preferred:
                return item
    return measurements[0]


def extract_temporal_entities(text: str) -> List[Dict[str, str]]:
    entities = []
    for match in DATE_RE.finditer(text or ""):
        context = (text[max(0, match.start() - 30):match.end() + 10]).lower()
        kind = "validity" if re.search(r"valid|expir|renew", context) else "date"
        entities.append({"value": match.group(1), "kind": kind})
    return entities[:25]


def detect_anomalies(measurements: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Benchmark + IsolationForest/robust-z anomaly flags for auditor review."""
    flags: List[Dict[str, Any]] = []
    numeric: List[Tuple[float, str, str]] = []
    for item in measurements:
        value, unit = float(item.get("value", 0)), str(item.get("unit", ""))
        numeric.append((value, unit, str(item.get("text", ""))))
        if unit == "percent" and (value < 0 or value > 100):
            flags.append({"code": "ANOMALY_REVIEW", "severity": "major",
                          "message": f"Percentage value {value:g}% is outside 0-100 and needs auditor review.",
                          "method": "benchmark-range"})
        if value < 0:
            flags.append({"code": "ANOMALY_REVIEW", "severity": "major",
                          "message": f"Negative measurement {item.get('text')} needs auditor review.",
                          "method": "benchmark-range"})
    # IsolationForest over log-scaled values grouped by broad unit family.
    by_unit: Dict[str, List[Tuple[float, str]]] = {}
    for value, unit, text in numeric:
        if value > 0:
            by_unit.setdefault(unit, []).append((value, text))
    for unit, values in by_unit.items():
        if len(values) >= 8:
            features = np.log1p(np.array([v for v, _ in values], dtype=float)).reshape(-1, 1)
            model = IsolationForest(n_estimators=120, contamination=0.12, random_state=42)
            predictions = model.fit_predict(features)
            scores = model.decision_function(features)
            for (value, text), pred, score in zip(values, predictions, scores):
                if pred == -1:
                    flags.append({"code": "ANOMALY_REVIEW", "severity": "minor",
                                  "message": f"Measurement '{text}' is an outlier among {unit} values; auditor should verify it.",
                                  "method": "isolation-forest", "anomaly_score": _round(float(score))})
        elif len(values) >= 4:
            arr = np.log1p(np.array([v for v, _ in values], dtype=float))
            median = np.median(arr)
            mad = np.median(np.abs(arr - median)) or 1e-9
            for (value, text), logged in zip(values, arr):
                robust_z = 0.6745 * abs(logged - median) / mad
                if robust_z > 3.5:
                    flags.append({"code": "ANOMALY_REVIEW", "severity": "minor",
                                  "message": f"Measurement '{text}' is far from other {unit} values; auditor should verify it.",
                                  "method": "robust-z-score", "robust_z": _round(float(robust_z), 2)})
    # Deduplicate identical messages.
    unique, seen = [], set()
    for flag in flags:
        if flag["message"] not in seen:
            seen.add(flag["message"])
            unique.append(flag)
    return unique[:20]


def _source_quality(file_name: str, structured: Dict[str, Any]) -> Tuple[str, float]:
    haystack = f"{file_name} {structured.get('document_type','')} {structured.get('title','')}".lower()
    if re.search(r"certificate|auditor|audit|iso 14001|gstc|licence|license", haystack):
        return "independent", 0.95
    if re.search(r"bill|invoice|receipt|utility|vendor|statement", haystack):
        return "third_party", 0.90
    if re.search(r"photo|log|register|record", haystack):
        return "hotel_record", 0.70
    if re.search(r"policy|commitment|report", haystack):
        return "self_declared", 0.45
    return "unknown", 0.55


def _llm_claims(text: str) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Optional Gemini/OpenAI adapter. Off unless an API key is configured."""
    provider = os.getenv("AI_LLM_PROVIDER", "auto").strip().lower()
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    openai_key = os.getenv("OPENAI_API_KEY", "").strip()
    if provider == "auto":
        provider = "gemini" if gemini_key else "openai" if openai_key else "off"
    info: Dict[str, Any] = {"llm_provider": provider, "llm_status": "off"}
    if provider == "off" or (provider == "gemini" and not gemini_key) or (provider == "openai" and not openai_key):
        return [], info
    prompt = (
        "Extract sustainability claims from the hotel document text. Return ONLY JSON "
        '{"claims":[{"indicator_id":"one of ' + ", ".join(INDICATOR_IDS) + '",'
        '"evidence_snippet":"verbatim quote copied exactly from the text",'
        '"confidence":0.0}]}. Do not invent evidence. Text:\n' + text[:12000]
    )
    timeout = float(os.getenv("AI_LLM_TIMEOUT_SECONDS", "12"))
    try:
        if provider == "gemini":
            model = os.getenv("AI_LLM_MODEL", "gemini-1.5-flash")
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            payload = {"contents": [{"parts": [{"text": prompt}]}],
                       "generationConfig": {"responseMimeType": "application/json", "temperature": 0}}
            request = urllib.request.Request(
                url, data=json.dumps(payload).encode(), method="POST",
                headers={"Content-Type": "application/json", "x-goog-api-key": gemini_key},
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = json.loads(response.read().decode())
            content = data["candidates"][0]["content"]["parts"][0]["text"]
        else:
            model = os.getenv("AI_LLM_MODEL", "gpt-4o-mini")
            payload = {"model": model, "temperature": 0,
                       "response_format": {"type": "json_object"},
                       "messages": [{"role": "user", "content": prompt}]}
            request = urllib.request.Request(
                "https://api.openai.com/v1/chat/completions",
                data=json.dumps(payload).encode(), method="POST",
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {openai_key}"},
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = json.loads(response.read().decode())
            content = data["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        normalized_doc = normalize_text(text)
        valid = []
        for claim in parsed.get("claims", []):
            indicator = claim.get("indicator_id")
            snippet = str(claim.get("evidence_snippet", "")).strip()
            # Citation validation: snippet must exist in the document (normalised).
            if indicator in INDICATORS and snippet and normalize_text(snippet) in normalized_doc:
                valid.append({"indicator_id": indicator, "evidence_snippet": snippet,
                              "confidence": _clip(float(claim.get("confidence", 0.6)))})
        info.update({"llm_status": "ok", "llm_model": model, "llm_valid_claims": len(valid)})
        return valid, info
    except Exception as exc:
        info.update({"llm_status": "fallback_local_ai", "llm_error": f"{type(exc).__name__}: {exc}"[:240]})
        return [], info


class HybridAIEngine:
    def __init__(self) -> None:
        self.classifier = train_claim_classifier()
        self.retriever = SemanticRetriever()
        self.entailment = EntailmentChecker()

    @property
    def model_info(self) -> Dict[str, Any]:
        return {
            "engine_version": AI_ENGINE_VERSION,
            "classifier": "scikit-learn OneVsRest LogisticRegression (word+char TF-IDF)",
            "classifier_version": CLASSIFIER_VERSION,
            "training_examples": self.classifier.training_examples,
            "training_data": "curated seed/synthetic examples; not real hotel documents",
            "calibration_version": CALIBRATION_VERSION,
            "auto_accept_safety_version": AUTO_ACCEPT_SAFETY_VERSION,
            "auto_accept_gates": {
                "min_confidence": AUTO_ACCEPT_MIN_CONFIDENCE,
                "min_classifier": AUTO_ACCEPT_MIN_CLASSIFIER,
                "min_entailment": AUTO_ACCEPT_MIN_ENTAILMENT,
                "max_neutral": AUTO_ACCEPT_MAX_NEUTRAL,
                "max_contradiction": AUTO_ACCEPT_MAX_CONTRADICTION,
                "min_semantic_calibrated": AUTO_ACCEPT_MIN_SEMANTIC_CALIBRATED,
                "min_source_quality": AUTO_ACCEPT_MIN_SOURCE_QUALITY,
                "min_extraction_confidence": AUTO_ACCEPT_MIN_EXTRACTION_CONFIDENCE,
                "presence_only": "independent or very strong third-party source with stronger confidence/classifier/entailment/semantic thresholds",
            },
            "confidence_weights": CONFIDENCE_WEIGHTS,
            "semantic_calibration": {
                backend: {"midpoint": midpoint, "scale": scale}
                for backend, (midpoint, scale) in SEMANTIC_CALIBRATION.items()
            },
            **self.retriever.model_info,
            **self.entailment.model_info,
        }

    def analyse_document(
        self,
        text: str,
        structured: Optional[Dict[str, Any]] = None,
        file_name: str = "",
        extraction_confidence: float = 0.85,
    ) -> Dict[str, Any]:
        structured = structured or {}
        chunks = segment_evidence(text)
        chunk_texts = [chunk["text"] for chunk in chunks]
        probabilities = self.classifier.predict_probabilities(chunk_texts)
        similarities = self.retriever.similarities(chunk_texts)
        source_type, source_quality = _source_quality(file_name, structured)
        measurements = extract_measurements(text)
        anomaly_flags = detect_anomalies(measurements)
        llm_claims, llm_info = _llm_claims(text)
        llm_by_indicator = {claim["indicator_id"]: claim for claim in llm_claims}

        best: Dict[str, Dict[str, Any]] = {}
        semantic_threshold = 0.34 if self.retriever.backend == "sentence-transformers" else 0.16
        for chunk_index, chunk in enumerate(chunks):
            chunk_measurements = extract_measurements(chunk["text"])
            measurable = bool(chunk_measurements)
            vague = any(phrase in chunk["text"].lower() for phrase in VAGUE_PHRASES)
            for indicator_index, indicator_id in enumerate(INDICATOR_IDS):
                probability = float(probabilities[chunk_index, indicator_index])
                similarity = float(similarities[chunk_index, indicator_index])
                semantic_calibrated = calibrate_semantic_similarity(
                    similarity, self.retriever.backend
                )
                combined = 0.58 * probability + 0.42 * semantic_calibrated
                if probability < 0.08:
                    continue
                if probability < 0.34 and similarity < semantic_threshold:
                    continue
                if combined < 0.36:
                    continue
                entailment = self.entailment.check(
                    chunk["text"], indicator_id, semantic_calibrated, probability
                )
                entailment_support = float(entailment["scores"].get("entailment", 0))
                contradiction = float(entailment["scores"].get("contradiction", 0))
                confidence = fuse_confidence(
                    probability,
                    semantic_calibrated,
                    entailment_support,
                    extraction_confidence,
                    source_quality,
                )
                flags: List[str] = []
                if vague:
                    flags.append("VAGUE_CLAIM")
                    if not measurable:
                        confidence = min(confidence, 0.42)
                adverse_cues = adverse_evidence_cues(chunk["text"])
                if contradiction >= 0.55 or adverse_cues:
                    flags.append("AI_CONTRADICTION")
                if anomaly_flags:
                    flags.append("ANOMALY_REVIEW")
                llm_claim = llm_by_indicator.get(indicator_id)
                if llm_claim and normalize_text(llm_claim["evidence_snippet"]) in normalize_text(chunk["text"]):
                    confidence = _clip(confidence + 0.06)
                    flags.append("LLM_CITATION_VALIDATED")
                measurement = select_measurement(indicator_id, chunk_measurements)
                other_probabilities = [
                    float(probabilities[chunk_index, other_index])
                    for other_index in range(len(INDICATOR_IDS))
                    if other_index != indicator_index
                ]
                competing_margin = probability - max(other_probabilities, default=0.0)
                decision = route_claim_decision(
                    confidence=confidence,
                    classifier_probability=probability,
                    entailment_label=str(entailment.get("label", "neutral")),
                    contradiction=contradiction,
                    source_type=source_type,
                    vague=vague,
                    has_anomaly=bool(anomaly_flags),
                    entailment_score=entailment_support,
                    neutral_score=float(entailment["scores"].get("neutral", 0)),
                    semantic_calibrated=semantic_calibrated,
                    source_quality=source_quality,
                    extraction_confidence=extraction_confidence,
                    measurable=measurement is not None,
                    evidence_text=chunk["text"],
                    competing_margin=competing_margin,
                )
                routing = decision["routing"]
                if routing == "insufficient_evidence":
                    flags.append("LOW_AI_CONFIDENCE")
                if routing == "auditor_review" and "AUDITOR_REVIEW" not in flags:
                    flags.append("AUDITOR_REVIEW")
                candidate = {
                    "indicator_id": indicator_id,
                    "category": INDICATORS[indicator_id]["category"],
                    "label": INDICATORS[indicator_id]["label"],
                    "evidence_snippet": chunk["text"],
                    "evidence_reference": chunk["reference"],
                    "semantic_similarity": _round(similarity),
                    "semantic_calibrated": _round(semantic_calibrated),
                    "classifier_probability": _round(probability),
                    "entailment": entailment,
                    "confidence": _round(_clip(confidence)),
                    "measurable_value": measurement["value"] if measurement else None,
                    "unit": measurement["unit"] if measurement else None,
                    "measurements": chunk_measurements,
                    "flags": sorted(set(flags)),
                    "routing": routing,
                    "routing_reason": decision["routing_reason"],
                    "safety_gates": decision["safety_gates"],
                    "source_type_hint": source_type,
                    "source_quality": source_quality,
                    "extraction_confidence": _round(_clip(extraction_confidence)),
                    "_rank": combined + (0.25 if contradiction >= 0.55 else 0),
                }
                if indicator_id not in best or candidate["_rank"] > best[indicator_id]["_rank"]:
                    best[indicator_id] = candidate

        # LLM-only claims with validated citations still enter auditor routing;
        # they never auto-verify without local evidence signals.
        for indicator_id, llm_claim in llm_by_indicator.items():
            if indicator_id in best:
                continue
            snippet = llm_claim["evidence_snippet"]
            measurement = select_measurement(indicator_id, extract_measurements(snippet))
            best[indicator_id] = {
                "indicator_id": indicator_id,
                "category": INDICATORS[indicator_id]["category"],
                "label": INDICATORS[indicator_id]["label"],
                "evidence_snippet": snippet,
                "evidence_reference": "LLM citation validated against extracted text",
                "semantic_similarity": None,
                "semantic_calibrated": None,
                "classifier_probability": None,
                "entailment": {"label": "neutral", "scores": {"entailment": 0.4, "neutral": 0.55, "contradiction": 0.05},
                               "backend": "llm-citation-only"},
                "confidence": _round(min(0.68, llm_claim["confidence"])),
                "measurable_value": measurement["value"] if measurement else None,
                "unit": measurement["unit"] if measurement else None,
                "measurements": extract_measurements(snippet),
                "flags": ["LLM_CITATION_VALIDATED", "AUDITOR_REVIEW"],
                "routing": "auditor_review",
                "routing_reason": "Routed to auditor: LLM-only claim has no local auto-accept safety signals.",
                "safety_gates": {"version": AUTO_ACCEPT_SAFETY_VERSION, "passed": False,
                                 "failures": ["LLM-only claim"], "measurable": measurement is not None,
                                 "adverse_cues": adverse_evidence_cues(snippet),
                                 "ocr_noise": has_ocr_noise(snippet), "competing_margin": None},
                "source_type_hint": source_type,
                "source_quality": source_quality,
                "_rank": 0.5,
            }

        claims = []
        for claim in sorted(best.values(), key=lambda item: item["confidence"], reverse=True):
            claim = dict(claim)
            claim.pop("_rank", None)
            claims.append(claim)

        # A purely vague document should surface as low-confidence greenwashing,
        # not disappear silently.
        if not claims and any(phrase in (text or "").lower() for phrase in VAGUE_PHRASES):
            snippet = chunks[0]["text"] if chunks else (text or "")[:300]
            claims.append({
                "indicator_id": "sustainability_policy",
                "category": "management",
                "label": INDICATORS["sustainability_policy"]["label"],
                "evidence_snippet": snippet,
                "evidence_reference": chunks[0]["reference"] if chunks else "page 1, line 1",
                "semantic_similarity": 0.12,
                "semantic_calibrated": _round(calibrate_semantic_similarity(0.12, self.retriever.backend)),
                "classifier_probability": 0.18,
                "entailment": {"label": "neutral",
                               "scores": {"entailment": 0.18, "neutral": 0.77, "contradiction": 0.05},
                               "backend": self.entailment.backend},
                "confidence": 0.32,
                "measurable_value": None,
                "unit": None,
                "measurements": [],
                "flags": ["VAGUE_CLAIM", "LOW_AI_CONFIDENCE", "AUDITOR_REVIEW"],
                "routing": "insufficient_evidence",
                "routing_reason": "Vague claim without a measurable value; insufficient evidence.",
                "safety_gates": {"version": AUTO_ACCEPT_SAFETY_VERSION, "passed": False,
                                 "failures": ["vague claim language"], "measurable": False,
                                 "adverse_cues": adverse_evidence_cues(snippet),
                                 "ocr_noise": has_ocr_noise(snippet), "competing_margin": None},
                "source_type_hint": source_type,
                "source_quality": source_quality,
                "extraction_confidence": _round(_clip(extraction_confidence)),
            })

        model_info = {**self.model_info, **llm_info}
        return {
            "claims": claims,
            "document_ai": {
                "model_info": model_info,
                "embedding_backend": model_info["embedding_backend"],
                "classifier_version": CLASSIFIER_VERSION,
                "anomaly_flags": anomaly_flags,
                "chunk_count": len(chunks),
                "entities": {
                    "measurements": measurements,
                    "temporal": extract_temporal_entities(text),
                    "organization": structured.get("organization", ""),
                },
            },
            "summary": (
                f"Hybrid AI found {len(claims)} claim candidate(s) using "
                f"{model_info['embedding_backend']} semantic retrieval, ML classification, "
                f"{model_info['entailment_backend']} entailment checking and confidence routing."
            ),
        }


_ENGINE: Optional[HybridAIEngine] = None


def get_ai_engine() -> HybridAIEngine:
    global _ENGINE
    if _ENGINE is None:
        _ENGINE = HybridAIEngine()
    return _ENGINE


def analyse_document_ai(
    text: str,
    structured: Optional[Dict[str, Any]] = None,
    file_name: str = "",
    extraction_confidence: float = 0.85,
) -> Dict[str, Any]:
    return get_ai_engine().analyse_document(
        text=text,
        structured=structured,
        file_name=file_name,
        extraction_confidence=extraction_confidence,
    )
