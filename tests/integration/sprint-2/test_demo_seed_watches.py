"""The deploy seed's three drafts are watches of the repository's 16-watch list, with its facts and photos.

The service tests run inside the image, which holds no copy of demo/listings.json, so this check runs from
the repository. It reads the seed's tables as literals and imports nothing from the service.
"""
import ast
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def literal(path, name):
    for node in ast.parse((ROOT / path).read_text()).body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(f"{name} not found in {path}")


class SeedWatches(unittest.TestCase):
    def test_each_seed_draft_is_its_listed_watch(self):
        watches = literal("services/catalog/modules/listings/deploy_seed.py", "WATCHES")
        photos = literal("services/catalog/modules/media/deploy_seed.py", "PHOTOS")
        listed = {item["id"]: item for item in json.loads((ROOT / "demo/listings.json").read_text())["listings"]}
        self.assertEqual(set(watches), set(photos))
        for slot, watch in watches.items():
            item = listed[watch["reference"]]
            for field in ("brand", "model", "year", "price_minor", "condition", "case_wear"):
                self.assertEqual(watch[field], item[field], (slot, field))
            self.assertEqual(watch["sale_mode"], item["sale_mode"].replace("-", "_"))
            self.assertEqual(item["image_ids"], [photos[slot]])
        # The private seller's auction watch, and two of Watch Me Lebanon's: Buy Now and the spare.
        self.assertEqual(listed[watches["auction"]["reference"]]["seller"], "private-seller-demo-1")
        for slot in ("buy-now", "spare"):
            self.assertEqual(listed[watches[slot]["reference"]]["seller"], "watch-me-lebanon")

    def test_seed_text_carries_no_sample_or_seed_word(self):
        for watch in literal("services/catalog/modules/listings/deploy_seed.py", "WATCHES").values():
            for text in (watch["condition"], watch["case_wear"]):
                self.assertNotIn("sample", text.lower())
                self.assertNotIn("DEMO", text)


if __name__ == "__main__":
    unittest.main()
