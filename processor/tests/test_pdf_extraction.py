import io
import unittest
from unittest.mock import patch

import fitz
from PIL import Image, ImageDraw

import app


def _image_bytes() -> bytes:
    image = Image.new("RGB", (600, 220), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((5, 5, 595, 215), outline="black", width=3)
    draw.text((30, 80), "Scanned solar evidence 62%", fill="black")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class MixedPdfExtractionTests(unittest.TestCase):
    def test_digital_text_and_embedded_scanned_image_are_merged(self):
        doc = fitz.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 72), "Azure Mornings sustainability invoice")
        page.insert_image(fitz.Rect(72, 120, 472, 320), stream=_image_bytes())
        pdf = doc.tobytes()
        doc.close()

        ocr_text = (
            "Azure Mornings sustainability invoice\n"
            "Scanned solar evidence: renewable energy supplied 62% of power"
        )
        with patch.object(
            app.pytesseract, "image_to_string", return_value=ocr_text
        ) as ocr:
            result = app.extract_pdf(pdf)

        self.assertEqual(ocr.call_count, 1)
        self.assertIn("Azure Mornings sustainability invoice", result["text"])
        self.assertIn("renewable energy supplied 62% of power", result["text"])
        self.assertEqual(
            result["text"].count("Azure Mornings sustainability invoice"), 1
        )
        self.assertEqual(result["details"]["ocr_image_regions"], 1)
        self.assertIn("Tesseract OCR", result["method"])

    def test_fully_scanned_page_uses_full_page_ocr(self):
        doc = fitz.open()
        page = doc.new_page(width=595, height=842)
        page.insert_image(fitz.Rect(72, 72, 523, 300), stream=_image_bytes())
        pdf = doc.tobytes()
        doc.close()

        with patch.object(
            app.pytesseract,
            "image_to_string",
            return_value="Scanned water recycling evidence 48%",
        ) as ocr:
            result = app.extract_pdf(pdf)

        self.assertEqual(ocr.call_count, 1)
        self.assertIn("water recycling evidence 48%", result["text"])
        self.assertEqual(result["details"]["ocr_pages"], 1)

    def test_digital_table_rows_are_preserved(self):
        doc = fitz.open()
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 60), "Monthly sustainability measurements")

        x0, y0, col_w, row_h = 72, 100, 180, 36
        rows = [
            ("Metric", "Value"),
            ("Renewable energy", "62%"),
            ("Water recycling", "48%"),
        ]
        for row_index, row in enumerate(rows):
            y = y0 + row_index * row_h
            for col_index, value in enumerate(row):
                x = x0 + col_index * col_w
                page.draw_rect(
                    fitz.Rect(x, y, x + col_w, y + row_h), color=(0, 0, 0)
                )
                page.insert_text((x + 8, y + 23), value)
        pdf = doc.tobytes()
        doc.close()

        result = app.extract_pdf(pdf)

        self.assertGreaterEqual(result["details"]["table_rows"], 3)
        self.assertIn("Renewable energy | 62%", result["text"])
        self.assertIn("Water recycling | 48%", result["text"])


if __name__ == "__main__":
    unittest.main()
