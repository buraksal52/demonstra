"""Visual perception worker. JSON lines on stdin/stdout.
 {"cmd":"rapid","png":path}              -> RapidOCR (PaddleOCR det/rec models, ONNX Runtime CPU) text lines
 {"cmd":"cv","png":path,"dpr":2,"ocr":[..]} -> classical OpenCV control detection (no learned model)
Boxes are returned in screenshot pixels. Timing = wall, process CPU, peak RSS."""
import json
import resource
import sys
import time

import cv2
import numpy as np

_engine = None


def rss_mb():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1048576  # macOS: bytes


def get_engine():
    global _engine
    if _engine is None:
        from rapidocr_onnxruntime import RapidOCR
        import os
        n = os.environ.get("OCR_THREADS")  # optional: pin ONNX Runtime threads (containers with a CPU quota); unset = previous behaviour
        _engine = RapidOCR(intra_op_num_threads=int(n), inter_op_num_threads=1) if n else RapidOCR()
    return _engine


def run_rapid(path):
    t0, c0 = time.perf_counter(), time.process_time()
    eng = get_engine()
    res, _ = eng(path)
    lines = []
    for box, text, score in (res or []):
        xs, ys = [p[0] for p in box], [p[1] for p in box]
        lines.append({"text": text, "conf": float(score), "x": min(xs), "y": min(ys), "w": max(xs) - min(xs), "h": max(ys) - min(ys)})
    return {"ms": (time.perf_counter() - t0) * 1000, "cpu_ms": (time.process_time() - c0) * 1000, "rss_mb": rss_mb(), "lines": lines}


def iou(a, b):
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    iw, ih = max(0, min(ax2, bx2) - max(a[0], b[0])), max(0, min(ay2, by2) - max(a[1], b[1]))
    inter = iw * ih
    return inter / (a[2] * a[3] + b[2] * b[3] - inter + 1e-9)


def med(img, x, y, w, h):
    x, y = max(0, int(x)), max(0, int(y))
    reg = img[y:y + int(h), x:x + int(w)]
    return np.median(reg.reshape(-1, 3), axis=0) if reg.size else np.array([255, 255, 255.0])


def run_cv(path, dpr, ocr):
    t0, c0 = time.perf_counter(), time.process_time()
    img = cv2.imread(path)
    H, W = img.shape[:2]
    S = float(dpr)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 25, 80)
    edges = cv2.dilate(edges, np.ones((3, 3), np.uint8))
    cnts, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    rects = []
    for c in cnts:
        x, y, w, h = cv2.boundingRect(c)
        if not (14 * S <= w <= 700 * S and 12 * S <= h <= 140 * S) or w * h > 0.25 * W * H:
            continue
        rects.append((x + 1, y + 1, w - 2, h - 2))
    rects.sort(key=lambda r: -r[2] * r[3])
    kept = []
    for r in rects:  # drop near-duplicate / nested outlines of the same widget
        if all(iou(r, k) < 0.7 for k in kept):
            kept.append(r)
    lines = [(l["x"], l["y"], l["w"], l["h"], l["text"]) for l in (ocr or [])]
    controls, used = [], set()
    for (x, y, w, h) in kept:
        inner_txt = [i for i, l in enumerate(lines) if x - 2 <= l[0] + l[2] / 2 <= x + w + 2 and y - 2 <= l[1] + l[3] / 2 <= y + h + 2 and l[2] <= w * 1.05]
        txt = " ".join(lines[i][4] for i in sorted(inner_txt, key=lambda i: lines[i][0]))
        pad = int(3 * S)
        inner = med(img, x + w * 0.1, y + h * 0.1, w * 0.8, h * 0.8)
        ring = np.median(np.concatenate([med(img, x - pad, y, pad, h), med(img, x + w, y, pad, h), med(img, x, y - pad, w, pad), med(img, x, y + h, w, pad)]).reshape(-1, 3), axis=0)
        filled = float(np.linalg.norm(inner - ring)) > 22
        # inner structure (edges inside box) distinguishes empty fields from icons
        inner_edges = float(edges[int(y + h * 0.2):int(y + h * 0.8), int(x + w * 0.2):int(x + w * 0.8)].mean() / 255) if h > 6 and w > 6 else 0
        aspect = w / max(h, 1)
        # a small candidate that is mostly OCR text is a glyph cluster, not an icon/checkbox
        ocr_cover = max([max(0, min(x + w, l[0] + l[2]) - max(x, l[0])) * max(0, min(y + h, l[1] + l[3]) - max(y, l[1])) / max(w * h, 1) for l in lines] or [0])
        ctype = None
        if txt and filled and 1.2 <= aspect <= 12:
            ctype = "button"
        elif aspect >= 3.2 and w >= 90 * S and not filled:
            ctype = "field"
        elif txt and not filled and 1.2 <= aspect <= 12:
            ctype = "button"
        elif 0.8 <= aspect <= 1.25 and 12 * S <= w <= 30 * S and not txt and ocr_cover < 0.3:
            ctype = "checkbox"
        elif 0.7 <= aspect <= 1.4 and 14 * S <= w <= 72 * S and not txt and inner_edges > 0.02 and ocr_cover < 0.3:
            ctype = "button"  # icon button (no label)
        elif aspect >= 3.2 and w >= 90 * S and filled and not txt:
            ctype = "field"
        if ctype:
            controls.append({"x": x, "y": y, "w": w, "h": h, "ctype": ctype, "text": txt, "why": "rect"})
            used.update(inner_txt)
    # suppress controls nested inside a larger control (chevrons, icon glyphs inside buttons)
    def inside(a, b):
        iw = max(0, min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"]))
        ih = max(0, min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"]))
        return iw * ih >= 0.9 * a["w"] * a["h"]
    controls = [c for c in controls if not any(o is not c and o["w"] * o["h"] > 1.5 * c["w"] * c["h"] and inside(c, o) for o in controls)]
    # text-only links: coloured (blue-ish) or underlined OCR lines outside any detected control
    for i, (x, y, w, h, t) in enumerate(lines):
        if i in used:
            continue
        col = med(img, x, y, w, h)  # median is bg; use darkest 10% for text colour
        reg = img[int(y):int(y + h), int(x):int(x + w)]
        if reg.size == 0:
            continue
        flat = reg.reshape(-1, 3)
        dark = flat[np.argsort(flat.sum(axis=1))[: max(1, len(flat) // 12)]].mean(axis=0)
        b, g, r = dark
        blueish = b > r + 35 and b > g + 10
        strip = gray[int(y + h):int(y + h + 4 * S), int(x):int(x + w)]
        underline = strip.size > 0 and float((strip < 170).mean(axis=1).max()) > 0.7
        if blueish or underline:
            controls.append({"x": x - 2, "y": y - 2, "w": w + 4, "h": h + 4, "ctype": "link", "text": t, "why": "color" if blueish else "underline"})
    return {"ms": (time.perf_counter() - t0) * 1000, "cpu_ms": (time.process_time() - c0) * 1000, "rss_mb": rss_mb(), "controls": controls}


def run_diff(a, b, tau=25, mask=None):
    t0, c0 = time.perf_counter(), time.process_time()
    ia, ib = cv2.imread(a), cv2.imread(b)
    if ia is None or ib is None or ia.shape != ib.shape:
        return {"changed_fraction": 1.0, "bbox": None, "shape_mismatch": True, "ms": (time.perf_counter() - t0) * 1000, "cpu_ms": (time.process_time() - c0) * 1000, "rss_mb": rss_mb()}
    d = cv2.cvtColor(cv2.absdiff(ia, ib), cv2.COLOR_BGR2GRAY)
    m = (d > tau).astype(np.uint8)
    for (x, y, w, h) in (mask or []):  # ignore the target's own box (hover/focus/active styling)
        m[max(0, int(y)):max(0, int(y + h)), max(0, int(x)):max(0, int(x + w))] = 0
    nz = cv2.findNonZero(m)
    bbox = list(cv2.boundingRect(nz)) if nz is not None else None
    return {"changed_fraction": float(m.mean()), "bbox": bbox, "ms": (time.perf_counter() - t0) * 1000, "cpu_ms": (time.process_time() - c0) * 1000, "rss_mb": rss_mb()}


def main():
    t0 = time.perf_counter()
    get_engine()
    print(json.dumps({"ready": True, "model_load_ms": (time.perf_counter() - t0) * 1000, "rss_mb": rss_mb(), "versions": {"opencv": cv2.__version__, "numpy": np.__version__}}), flush=True)
    for line in sys.stdin:
        req = json.loads(line)
        try:
            out = run_rapid(req["png"]) if req["cmd"] == "rapid" else run_diff(req["a"], req["b"], req.get("tau", 25), req.get("mask")) if req["cmd"] == "diff" else run_cv(req["png"], req.get("dpr", 1), req.get("ocr"))
        except Exception as e:  # report, never crash the worker
            out = {"error": repr(e)}
        print(json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
