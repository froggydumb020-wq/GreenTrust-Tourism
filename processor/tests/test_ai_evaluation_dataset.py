import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "evaluation"))

from validate_ai_evaluation_dataset import validate  # noqa: E402


class AIEvaluationDatasetTests(unittest.TestCase):
    def test_dataset_is_valid_and_held_out(self):
        result = validate()
        self.assertTrue(result["valid"], result["errors"])
        self.assertEqual(result["claim_examples"], 540)
        self.assertEqual(result["document_cases"], 60)
        self.assertEqual(result["exact_training_overlap"], 0)
        self.assertTrue(all(count == 20 for count in result["examples_per_indicator"].values()))


if __name__ == "__main__":
    unittest.main()
