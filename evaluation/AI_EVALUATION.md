# GreenTrust Phase 2 AI Evaluation

This evaluation measures the Phase 2 hybrid AI on a frozen, held-out,
curated/synthetic dataset. It is separate from the 360 examples used to train
the claim classifier in `processor/data/claim_training_data.json`.

> Important: these are not real-world hotel-document accuracy figures. They show
> how the prototype behaves on controlled held-out cases, including hard
> negatives and greenwashing-style contradictions.

## Dataset

### Claim-level dataset

`evaluation/data/claim_evaluation.json` contains **540 examples**:
27 sustainability indicators × 20 examples per indicator.

Each indicator includes clear positives, paraphrases, measured percentage and
absolute values, presence-only self-declared and hotel-record evidence,
negatives, contradictions, vague marketing, hard near-misses, OCR-noise cases,
multi-label cases, mixed multi-label cases, borderline presence and dated
measured evidence.

Each record contains the text, file name, source type, expected indicators,
expected entailment, expected routing where deterministic, expected measurable
value/unit where present, case type and group/template ID.

Routing labels follow the current processor rules:

- Auto-accept only for strong measured independent/third-party entailment.
- Self-declared, policy, hotel-record, negative, contradiction and mixed cases
  go to auditor review.
- Vague marketing is insufficient evidence.
- Ambiguous clear/paraphrase/OCR/borderline cases use `expected_routing: null`
  rather than forcing a label the confidence rules cannot determine from text
  alone.

### Document-level dataset

`evaluation/data/document_evaluation.json` contains **60 document cases**:
good full evidence, average partial evidence, vague brochures, expired
certificates, duplicate documents, wrong-hotel documents, contradictory
audits, missing categories, and table/scanned/anomaly cases.

Each case defines expected claims, expected anti-greenwashing flags, an
expected credential-level band and expected score ranges. Score ranges and
level bands are used because exact trust/performance for every synthetic case
would be brittle. The runner therefore reports range hit rate and midpoint MAE;
midpoint MAE is error from the centre of the expected range, not exact
ground-truth score error.

## Leakage controls

- Evaluation texts are not part of the 360 training examples.
- Validation fails on any exact normalized-text overlap with training data.
- Validation reports maximum token-Jaccard similarity to any training example.
- Group/template IDs make repeated template families visible.
- The dataset builder is kept in
  `evaluation/build_ai_evaluation_dataset.py` for auditability, but the JSON
  files are the frozen evaluation inputs. Do not tune the model on this test
  set and then present the same numbers as held-out performance.

## Run on Windows with Python 3.12

From the project root, after downloading/pulling the branch:

```powershell
cd GreenTrust-Tourism
py -3.12 -m venv processor\venv
processor\venv\Scripts\activate
python --version
python -m pip install --upgrade pip
pip install -r processor\requirements.txt
python evaluation\validate_ai_evaluation_dataset.py
python evaluation\run_ai_evaluation.py
```

Default run: TF-IDF hybrid mode plus keyword baseline.

Outputs:

- `evaluation/results/ai_evaluation_results.json`
- `evaluation/results/ai_evaluation_report.md`

Optional transformer embeddings + cross-encoder NLI:

```powershell
pip install -r processor\requirements-ai.txt
python evaluation\run_ai_evaluation.py --mode all
```

Transformer mode is reported only if sentence-transformer embeddings and the
cross-encoder NLI model actually load. If packages/models are unavailable, the
runner reports that mode as unavailable with the reason; it never relabels
TF-IDF results as transformer results.

Node.js is required for document-level scoring because the runner calls the
real backend scorer in `backend/src/phase2/scoring.js` through
`evaluation/score_documents.mjs`. The keyword baseline uses the same indicator
keywords as that scorer, plus deterministic negation, vague-language, source
and measurement rules. It uses no ML classifier, semantic embeddings or NLI.

## Metrics

### Claim detection

Precision, recall and F1 are reported micro, macro, per category and per
indicator.

- Precision: when the system predicts a claim, how often is it expected?
- Recall: how many expected claims did it find?
- F1: combined precision/recall score.

### Entailment and routing

The report includes entailment accuracy, entailment confusion matrix,
contradiction precision/recall/F1, routing accuracy on specified labels,
auto-accept precision, false auto-accept rate, false auto-accept among
non-auto cases, auditor-review recall and insufficient-evidence accuracy.

False auto-accept is the key safety metric: a weak, vague or contradictory
claim should go to an auditor, not become verified automatically.

Auto-accept safety v1 uses principled gates rather than memorizing held-out
examples: independent/third-party source, confidence/classifier/entailment/
semantic/source/extraction thresholds, neutral and contradiction ceilings,
no vague/anomaly/adverse/contrastive cues, OCR-noise routing, and either a
measurable value or very strong independent/third-party presence-only evidence. The
backend repeats the safety check before a claim can become Verified.

### Measurement and calibration

Measurement accuracy checks the primary claim's value within tolerance and its
normalized unit. Calibration uses Brier score, expected calibration error and
reliability bins for emitted primary claims. Claim confidence is conditional on
a candidate being emitted, so missing claims are not treated as 0-confidence
probability forecasts.

### Document level

Document cases are scored with the real backend deterministic scorer. Metrics
include document claim precision/recall/F1, anti-greenwashing flag
precision/recall/F1 overall and per flag, score-range hit rate, midpoint MAE,
credential-level-band accuracy and AI latency per document.

## Current snapshot

The committed report was generated with `--mode all`. Latency is
machine-dependent.

| Mode | Claim F1 | Entailment accuracy | Routing accuracy | False auto-accept | Measurement value+unit | Document flag F1 | Mean claim latency |
|---|---:|---:|---:|---:|---:|---:|---:|
| TF-IDF hybrid | 0.7927 | 0.6167 | 0.6431 | 0.0000 | 0.7593 | 0.9533 | 3.97 ms |
| Keyword baseline | 0.4245 | 0.3148 | 0.5017 | 0.0000 | 0.3704 | 0.8587 | 0.05 ms |
| Transformer + NLI | 0.7432 | 0.4537 | 0.6296 | 0.0000 | 0.8333 | 0.7860 | 203.16 ms |

Interpretation: TF-IDF is currently the best balanced/fast mode on this frozen
set. Auto-accept safety v1 reduced specified-label false auto-accepts to zero
for TF-IDF and transformer modes without changing claim detection F1. The
trade-off is more auditor review: transformer mode auto-accepts only 2 of the
specified auto-accept cases, while TF-IDF retains all 24. Transformer
embeddings improve claim recall and measurement attachment, but produce many
more false-positive claims and flags, and the NLI entailment labels are weaker
here. Zero false auto-accepts on this synthetic set is not proof of real-world
safety.

## Mentor-ready interpretation

Say:

> We created a held-out evaluation set separate from classifier training data:
> 540 claim examples, 20 for each of our 27 indicators, plus 60 document-level
> cases. It includes paraphrases, measured claims, vague greenwashing,
> contradictions, OCR noise, expired evidence, duplicates and wrong-hotel
> documents. We compare the hybrid AI with a keyword baseline using
> precision, recall, F1, entailment accuracy, routing safety, measurement
> accuracy, flag detection and latency. The data is curated/synthetic, so we
> present it as prototype validation, not real-world hotel accuracy.

## Limitations

- Curated/synthetic text cannot prove performance on messy real hotel bills,
  certificates and scans.
- Template families are visible through group IDs; future work should add
  independently labelled real documents grouped by hotel/document source.
- Exact expected trust/performance is not defined for every document case;
  ranges and level bands are used instead.
- Transformer/NLI results depend on optional heavy dependencies and model
  downloads.
- Safety gates were designed from error categories and principled evidence
  requirements, then measured on the frozen set; they were not tuned to exact
  held-out sentences. Real independently labelled documents are still needed.
