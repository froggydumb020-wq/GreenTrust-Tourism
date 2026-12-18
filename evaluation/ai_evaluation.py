"""Evaluate the GreenTrust ML claim classifier on held-out seed examples.

Honest scope: the dataset is curated seed/synthetic data shipped with the
prototype. These metrics show the pipeline learns the seed taxonomy; they are
not real-world hotel-document accuracy.
"""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "processor"))
os.environ.setdefault("AI_EMBEDDING_BACKEND", "tfidf")

from ai_engine import evaluate_claim_classifier  # noqa: E402


if __name__ == "__main__":
    print(json.dumps(evaluate_claim_classifier(), indent=2))
