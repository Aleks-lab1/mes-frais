"""Python mirror of the browser preprocessing pipeline (to tune it quickly with native tesseract)."""
import subprocess
import sys

import numpy as np
from PIL import Image


def otsu(values):
    hist, _ = np.histogram(values, bins=256, range=(0, 256))
    total = values.size
    sum_all = np.dot(np.arange(256), hist)
    wb = 0
    sb = 0
    best = 0
    thr = 127
    for t in range(256):
        wb += hist[t]
        if wb == 0:
            continue
        wf = total - wb
        if wf == 0:
            break
        sb += t * hist[t]
        mb = sb / wb
        mf = (sum_all - sb) / wf
        between = wb * wf * (mb - mf) ** 2
        if between > best:
            best = between
            thr = t
    return thr


def find_paper(rgb):
    """Return bbox (x0,y0,x1,y1) in full-res coords of the largest bright, low-saturation region."""
    H, W, _ = rgb.shape
    s = 400 / max(H, W)
    small = np.asarray(Image.fromarray(rgb).resize((max(1, int(W * s)), max(1, int(H * s))), Image.BILINEAR)).astype(np.float32)
    lum = 0.299 * small[..., 0] + 0.587 * small[..., 1] + 0.114 * small[..., 2]
    mx = small.max(-1)
    mn = small.min(-1)
    sat = (mx - mn) / np.maximum(mx, 1)
    t = otsu(lum.astype(np.uint8).ravel())
    mask = (lum > t) & (sat < 0.35)
    h, w = mask.shape
    seen = np.zeros_like(mask)
    best = None
    best_n = 0
    for y0 in range(h):
        for x0 in range(w):
            if mask[y0, x0] and not seen[y0, x0]:
                stack = [(y0, x0)]
                seen[y0, x0] = True
                n = 0
                bx0, by0, bx1, by1 = x0, y0, x0, y0
                while stack:
                    y, x = stack.pop()
                    n += 1
                    bx0 = min(bx0, x); bx1 = max(bx1, x); by0 = min(by0, y); by1 = max(by1, y)
                    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        yy, xx = y + dy, x + dx
                        if 0 <= yy < h and 0 <= xx < w and mask[yy, xx] and not seen[yy, xx]:
                            seen[yy, xx] = True
                            stack.append((yy, xx))
                if n > best_n:
                    best_n = n
                    best = (bx0, by0, bx1, by1)
                    best_seed = (y0, x0)
    if best is None or best_n < 0.12 * h * w:
        return (0, 0, W, H), None
    bx0, by0, bx1, by1 = best
    if (bx1 - bx0) * (by1 - by0) > 0.97 * w * h:
        return (0, 0, W, H), None
    # component mask: re-flood from a point of the best component
    comp = np.zeros_like(mask)
    sy, sx = best_seed
    stack = [(sy, sx)]; comp[sy, sx] = True
    while stack:
        y, x = stack.pop()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            yy, xx = y + dy, x + dx
            if 0 <= yy < h and 0 <= xx < w and mask[yy, xx] and not comp[yy, xx]:
                comp[yy, xx] = True; stack.append((yy, xx))
    # outside = non-comp pixels connected to the border
    outside = np.zeros_like(mask)
    stack = [(y, x) for y in range(h) for x in (0, w - 1)] + [(y, x) for x in range(w) for y in (0, h - 1)]
    stack = [(y, x) for y, x in stack if not comp[y, x]]
    for y, x in stack: outside[y, x] = True
    while stack:
        y, x = stack.pop()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            yy, xx = y + dy, x + dx
            if 0 <= yy < h and 0 <= xx < w and not comp[yy, xx] and not outside[yy, xx]:
                outside[yy, xx] = True; stack.append((yy, xx))
    inside = ~outside
    # erode by 1
    p = np.pad(inside, 1, constant_values=False)
    inside = np.min([p[dy:dy + h, dx:dx + w] for dy in range(3) for dx in range(3)], axis=0)
    m = 0.01
    x0 = max(0, int((bx0 / w - m) * W)); y0 = max(0, int((by0 / h - m) * H))
    x1 = min(W, int(((bx1 + 1) / w + m) * W)); y1 = min(H, int(((by1 + 1) / h + m) * H))
    return (x0, y0, x1, y1), (inside, w, h)


def normalize(gray, block=16):
    """Divide by an estimate of the paper brightness (block max, dilated, smoothed)."""
    H, W = gray.shape
    gh, gw = (H + block - 1) // block, (W + block - 1) // block
    pad = np.full((gh * block, gw * block), 0, np.float32)
    pad[:H, :W] = gray
    blocks = pad.reshape(gh, block, gw, block).max(axis=(1, 3))
    # dilate 3x3
    p = np.pad(blocks, 1, mode="edge")
    dil = np.max([p[dy:dy + gh, dx:dx + gw] for dy in range(3) for dx in range(3)], axis=0)
    # blur 3x3 twice
    for _ in range(2):
        p = np.pad(dil, 1, mode="edge")
        dil = np.mean([p[dy:dy + gh, dx:dx + gw] for dy in range(3) for dx in range(3)], axis=0)
    bg = np.asarray(Image.fromarray(dil.astype(np.float32), "F").resize((W, H), Image.BILINEAR))
    out = gray / np.maximum(bg, 1) * 255.0
    return np.clip(out, 0, 255)


def stretch(img):
    lo = np.percentile(img, 1.0)
    hi = np.percentile(img, 60)  # paper is the majority -> white
    out = (img - lo) / max(hi - lo, 1) * 255
    return np.clip(out, 0, 255)


def preprocess(path, max_side=2200, crop=True):
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im)
    inside = None
    if crop:
        (x0, y0, x1, y1), inside = find_paper(rgb)
        fullH, fullW = rgb.shape[:2]
        rgb = rgb[y0:y1, x0:x1]
    H, W, _ = rgb.shape
    s = min(1.0, max_side / max(H, W))
    im2 = Image.fromarray(rgb).resize((int(W * s), int(H * s)), Image.LANCZOS) if s < 1 else Image.fromarray(rgb)
    a = np.asarray(im2).astype(np.float32)
    gray = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
    blk = max(8, int(max(gray.shape) / 120))
    n = normalize(gray, block=blk)
    n = stretch(n)
    if inside is not None:
        m, w, h = inside
        hh, ww = n.shape
        # map each output pixel to low-res mask coords (crop offset + scale)
        ys = ((np.arange(hh) / s + y0) / fullH * h).astype(int).clip(0, h - 1)
        xs = ((np.arange(ww) / s + x0) / fullW * w).astype(int).clip(0, w - 1)
        keep = m[ys[:, None], xs[None, :]]
        n = np.where(keep, n, 255)
    return Image.fromarray(n.astype(np.uint8))


if __name__ == "__main__":
    for p in sys.argv[1:]:
        out = preprocess(p)
        tmp = "/tmp/claude-0/-home-claude/c53ab62e-7559-5d22-8aa6-c5618efb54b7/scratchpad/prep.png"
        out.save(tmp)
        txt = subprocess.run(["tesseract", tmp, "-", "-l", "fra", "--psm", "4", "-c", "preserve_interword_spaces=1"],
                             capture_output=True, text=True).stdout
        print("=====", p, out.size)
        print(txt)
