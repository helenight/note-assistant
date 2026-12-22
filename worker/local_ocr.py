"""Free local OCR for text-dominant scanned pages.

RapidOCR runs on the bundled ONNX models. It is deliberately conservative:
only pages whose OCR text covers the page and whose non-text (figure) area is
small are accepted. Figure-heavy pages stay in the existing visual-model path.
"""
import base64
import io
import re

_engine = None
_engine_failed = False


def _get_engine():
    global _engine, _engine_failed
    if _engine is not None or _engine_failed:
        return _engine
    try:
        from rapidocr_onnxruntime import RapidOCR
        _engine = RapidOCR()
    except Exception:
        _engine_failed = True
        _engine = None
    return _engine


def available():
    return _get_engine() is not None


def _polygon_area(box):
    points = [(float(point[0]), float(point[1])) for point in box]
    if len(points) < 3:
        return 0.0
    return abs(sum(points[i][0] * points[(i + 1) % len(points)][1]
                   - points[(i + 1) % len(points)][0] * points[i][1]
                   for i in range(len(points)))) / 2.0


def _image_from_data_url(value):
    from PIL import Image
    if not isinstance(value, str) or ',' not in value:
        raise ValueError('OCR 图片格式无效')
    raw = base64.b64decode(value.split(',', 1)[1])
    image = Image.open(io.BytesIO(raw)).convert('RGB')
    return image


def recognize_data_url(value):
    engine = _get_engine()
    if engine is None:
        return None
    import numpy as np
    from PIL import Image, ImageDraw
    image = _image_from_data_url(value)
    try:
        result, _elapse = engine(np.array(image))
        boxes = [item for item in (result or []) if len(item) >= 3]
        texts = [str(item[1]).strip() for item in boxes]
        text = '\n'.join(value for value in texts if value)
        total = float(image.width * image.height)
        box_area = sum(_polygon_area(item[0]) for item in boxes)
        coverage = min(1.0, box_area / total) if total else 0.0
        weighted = sum(float(item[2]) * _polygon_area(item[0]) for item in boxes)
        confidence = weighted / box_area if box_area else 0.0
        mask = Image.new('1', image.size, 0)
        draw = ImageDraw.Draw(mask)
        for item in boxes:
            draw.polygon([tuple(point) for point in item[0]], fill=1)
        gray = np.asarray(image.convert('L'))
        ink = gray < 245
        covered = np.asarray(mask, dtype=bool)
        nontext = float((ink & ~covered).sum() / max(1, ink.size))
        return dict(text=text, confidence=confidence, coverage=coverage,
                    nontext=nontext, chars=len(re.sub(r'\s+', '', text)), boxes=len(boxes))
    finally:
        image.close()


def text_dominant(result):
    """Conservative acceptance test for a scanned text page."""
    if not result:
        return False
    return (result['chars'] >= 30 and result['confidence'] >= .95
            and result['coverage'] >= .25 and result['nontext'] <= .06)
