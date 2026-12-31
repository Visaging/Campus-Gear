#!/usr/bin/env python3
"""OCR one image file and print the recognized text to stdout.

Primary backend: RapidOCR (PaddleOCR PP-OCR models on ONNX Runtime) — the same
detection/recognition models as PaddleOCR without the heavy PaddlePaddle
runtime. If RapidOCR is not installed, falls back to the official `paddleocr`
package when present.

Usage: rapidocr_cli.py <image-path>

Exit codes:
  0  success (recognized text, possibly empty, printed to stdout)
  1  OCR failed on this image
  2  bad arguments
  3  no OCR backend installed for this interpreter
"""

import sys


def _run_rapidocr(path):
    from rapidocr_onnxruntime import RapidOCR  # type: ignore

    engine = RapidOCR()
    result, _ = engine(path)
    if not result:
        return []
    # Each item: [box, text, score]
    return [str(item[1]) for item in result if len(item) >= 2 and str(item[1]).strip()]


def _run_paddleocr(path):
    from paddleocr import PaddleOCR  # type: ignore

    engine = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
    result = engine.ocr(path, cls=True)
    lines = []
    for page in result or []:
        for item in page or []:
            try:
                lines.append(str(item[1][0]))
            except (IndexError, TypeError):
                continue
    return lines


def main():
    if len(sys.argv) < 2:
        print("usage: rapidocr_cli.py <image-path>", file=sys.stderr)
        return 2
    path = sys.argv[1]

    try:
        lines = _run_rapidocr(path)
    except ImportError:
        try:
            lines = _run_paddleocr(path)
        except ImportError as exc:
            print(
                "no OCR backend installed (rapidocr-onnxruntime / paddleocr): %s" % exc,
                file=sys.stderr,
            )
            return 3
    except Exception as exc:  # noqa: BLE001 - report any OCR runtime failure
        print("OCR failed: %s" % exc, file=sys.stderr)
        return 1

    sys.stdout.write("\n".join(lines))
    if lines:
        sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
