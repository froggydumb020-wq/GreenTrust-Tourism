# GreenTrust Phase 2 AI Evaluation Report

> Curated/synthetic held-out evaluation data, separate from the 360 classifier training examples. These metrics measure prototype behaviour on this frozen set; they are not real-world hotel-document accuracy.

- Claim examples: 540
- Document cases: 60
- Exact training-text overlap: 0
- Maximum training token Jaccard similarity: 0.6667

## Mode comparison

| Mode | Claim P | Claim R | Claim F1 | Entailment acc. | Routing acc. | Auto-accept precision | False auto-accept | Measurement value+unit | Brier | ECE | Mean latency |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| tfidf | 0.8270 | 0.7611 | 0.7927 | 0.5796 | 0.6061 | 0.6667 | 0.3333 | 0.7593 | 0.1017 | 0.2631 | 3.78 ms |
| keyword | 0.8000 | 0.2889 | 0.4245 | 0.3148 | 0.5017 | 1.0 | 0.0 | 0.3704 | 0.0683 | 0.2581 | 0.05 ms |
| transformer | 0.6424 | 0.8815 | 0.7432 | 0.4315 | 0.6195 | 0.5 | 0.5 | 0.8333 | 0.1215 | 0.2870 | 231.98 ms |

## Document-level results

### tfidf

- Document claim detection: P 0.9322, R 0.9556, F1 0.9438
- Flag detection: P 0.9358, R 0.9714, F1 0.9533
- Level-band accuracy: 1.0000
- coverage: range hit rate 0.9167, midpoint MAE 4.5667 over 60 cases
- index: range hit rate 1.0000, midpoint MAE 4.6142 over 60 cases
- performance: range hit rate 1.0000, midpoint MAE 4.7797 over 60 cases
- trust: range hit rate 1.0000, midpoint MAE 8.3040 over 60 cases

### keyword

- Document claim detection: P 0.9515, R 0.5444, F1 0.6926
- Flag detection: P 1.0000, R 0.7524, F1 0.8587
- Level-band accuracy: 0.9167
- coverage: range hit rate 0.8667, midpoint MAE 9.3667 over 60 cases
- index: range hit rate 0.9167, midpoint MAE 8.3570 over 60 cases
- performance: range hit rate 0.9167, midpoint MAE 8.3997 over 60 cases
- trust: range hit rate 1.0000, midpoint MAE 11.6018 over 60 cases

### transformer

- Document claim detection: P 0.8480, R 0.9611, F1 0.9010
- Flag detection: P 0.6645, R 0.9619, F1 0.7860
- Level-band accuracy: 1.0000
- coverage: range hit rate 0.8333, midpoint MAE 5.7667 over 60 cases
- index: range hit rate 1.0000, midpoint MAE 4.9940 over 60 cases
- performance: range hit rate 1.0000, midpoint MAE 5.0708 over 60 cases
- trust: range hit rate 1.0000, midpoint MAE 6.8040 over 60 cases

## Interpretation

- Precision answers: when the system predicts a claim, how often is it expected?
- Recall answers: how many expected claims did it find?
- False auto-accept is the key safety risk: weak or wrong claims should go to an auditor, not verify automatically.
- Document score ranges are used because exact trust/performance for every synthetic case would be brittle; midpoint MAE is therefore a range-centre error, not a claim of exact ground-truth scores.
- Transformer mode is only reported when sentence-transformer embeddings and cross-encoder NLI actually load.
