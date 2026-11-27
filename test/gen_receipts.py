"""Generate realistic-looking receipt photos and PDFs for testing (test-only code)."""
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else "fixtures"
os.makedirs(OUT, exist_ok=True)
random.seed(7)
np.random.seed(7)

MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_B = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
SANS = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
SANS_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
for f in (MONO, MONO_B, SANS, SANS_B):
    assert os.path.exists(f), f

# Each receipt: list of (text, style) where style in {"n","b","big","c"(centered),"cb"}
RECEIPTS = {
    "migros": {
        "expect": {"date": "2026-02-17", "amount": 23.45, "vat": 0.78, "merchant": "Migros", "currency": "CHF", "payment": "Carte"},
        "lines": [
            ("MIGROS", "cbig"), ("Genossenschaft Migros Genf", "c"), ("M Plainpalais", "c"), ("Rue de Carouge 12, 1205 Genève", "c"), ("", "n"),
            ("Lait entier UHT 1l            1.75", "n"), ("Pain mi-blanc 500g            2.40", "n"), ("Pommes Gala kg                4.95", "n"),
            ("Fromage Gruyère AOP           7.80", "n"), ("Eau minérale 6x1.5l          3.20", "n"), ("Chocolat noir                 3.35", "n"),
            ("", "n"), ("TOTAL CHF                    23.45", "b"), ("", "n"), ("Carte de débit               23.45", "n"), ("", "n"),
            ("TVA   Taux    Montant      TVA", "n"), ("1     2.6%      20.10     0.51", "n"), ("2     8.1%       3.35     0.27", "n"),
            ("", "n"), ("17.02.2026  14:32   Caisse 3  0815", "n"), ("Merci de votre achat", "c"),
        ],
    },
    "coop": {
        "expect": {"date": "2026-03-04", "amount": 45.90, "vat": 1.43, "merchant": "Coop", "currency": "CHF", "payment": "TWINT"},
        "lines": [
            ("Coop", "cbig"), ("Coop City Genève Rive", "c"), ("Tel. 0848 888 444", "c"), ("", "n"),
            ("Café en grains 1kg           14.95", "n"), ("Biscuits beurre                3.90", "n"), ("Thé vert bio                   4.50", "n"),
            ("Papier ménage 8 rlx            9.95", "n"), ("Savon liquide                  4.85", "n"), ("Fruits secs                    7.75", "n"),
            ("", "n"), ("Total CHF                     45.90", "b"), ("TWINT                         45.90", "n"), ("", "n"),
            ("MWST-Nr. CHE-116.320.524 MWST", "n"), ("MWST %    Basis     MWST", "n"), ("2.60      40.00     1.04", "n"), ("8.10       4.85     0.39", "n"),
            ("", "n"), ("04.03.26 12:01:45  K.07  B.123", "n"),
        ],
    },
    "restaurant": {
        "expect": {"date": "2026-03-03", "amount": 51.50, "vat": 3.86, "merchant": "Café du Marché", "currency": "CHF", "payment": "Carte"},
        "lines": [
            ("Café du Marché", "cbig"), ("Place du Marché 4", "c"), ("1227 Carouge", "c"), ("", "n"),
            ("Table 5        Serveur: Julie", "n"), ("Date: 03.03.2026     12:45", "n"), ("", "n"),
            ("2 x Plat du jour             46.00", "n"), ("1 x Eau minérale 50cl         5.50", "n"), ("", "n"),
            ("Total CHF                    51.50", "b"), ("dont TVA 8.1%                 3.86", "n"), ("", "n"),
            ("VISA ************1234        51.50", "n"), ("", "n"), ("Merci de votre visite !", "c"),
        ],
    },
    "shell": {
        "expect": {"date": "2026-03-05", "amount": 79.20, "vat": 5.94, "merchant": "Shell", "currency": "CHF", "payment": "Carte"},
        "lines": [
            ("SHELL", "cbig"), ("Station Shell Genève-Acacias", "c"), ("Route des Acacias 45", "c"), ("", "n"),
            ("Pompe 4  Sans plomb 95", "n"), ("Litres                       42.15", "n"), ("Prix/L                       1.879", "n"), ("", "n"),
            ("Montant CHF                  79.20", "b"), ("TVA 8.1%                      5.94", "n"), ("", "n"),
            ("Mastercard                   79.20", "n"), ("05/03/2026 18:22", "n"), ("Bonne route !", "c"),
        ],
    },
    "parking": {
        "expect": {"date": "2026-02-28", "amount": 12.00, "vat": None, "merchant": "Parking Plainpalais", "currency": "CHF"},
        "lines": [
            ("Parking Plainpalais", "cbig"), ("Fondation des Parkings", "c"), ("", "n"),
            ("Entrée   28.02.2026  09:12", "n"), ("Sortie   28.02.2026  13:40", "n"), ("Durée    4h28", "n"), ("", "n"),
            ("A payer CHF                12.-", "b"), ("Payé espèces", "n"), ("Merci", "c"),
        ],
    },
    "carrefour": {
        "expect": {"date": "2026-02-14", "amount": 34.56, "vat": 5.76, "merchant": "Carrefour", "currency": "EUR", "payment": "Carte"},
        "lines": [
            ("CARREFOUR", "cbig"), ("CARREFOUR ANNEMASSE", "c"), ("74100 ANNEMASSE", "c"), ("", "n"),
            ("JAMBON CUIT X4                 3,99", "n"), ("PATES FUSILLI 500G             1,25", "n"), ("HUILE OLIVE 1L                 9,90", "n"),
            ("CAFE MOULU 250G                4,75", "n"), ("LESSIVE LIQUIDE               14,67", "n"), ("", "n"),
            ("TOTAL A PAYER                34,56 €", "b"), ("CB                           34,56 EUR", "n"), ("", "n"),
            ("TVA 20,0%  HT 28,80  TVA 5,76  TTC 34,56", "n"), ("", "n"), ("Le 14/02/2026 à 15:43", "n"), ("MERCI DE VOTRE VISITE", "c"),
        ],
    },
    "bahnhof": {
        "expect": {"date": "2026-02-22", "amount": 64.50, "vat": 4.84, "merchant": "Restaurant Bahnhof", "currency": "CHF", "payment": "Espèces"},
        "lines": [
            ("Restaurant Bahnhof", "cbig"), ("Bahnhofstrasse 1", "c"), ("3011 Bern", "c"), ("", "n"),
            ("Datum: 22.02.2026   Zeit: 19:58", "n"), ("", "n"), ("2 Rösti mit Spiegelei        42.00", "n"), ("2 Bier 5dl                    15.00", "n"),
            ("1 Espresso                     7.50", "n"), ("", "n"), ("Total CHF                    64.50", "b"), ("inkl. MWST 8.1%               4.84", "n"), ("", "n"),
            ("Bar                         100.00", "n"), ("Rückgeld                     35.50", "n"), ("Vielen Dank", "c"),
        ],
    },
    "hornbach": {
        "expect": {"date": "2026-01-19", "amount": 1245.60, "vat": 93.34, "merchant": "Hornbach", "currency": "CHF", "payment": "Carte"},
        "lines": [
            ("HORNBACH", "cbig"), ("Bau- und Gartenmarkt", "c"), ("Route de Meyrin 200, Vernier", "c"), ("", "n"),
            ("Plaque de plâtre 12.5mm x20  289.00", "n"), ("Vis placo 3.5x25 (1000)       38.90", "n"), ("Rail métallique 48mm x30     347.70", "n"),
            ("Bande à joint 90m             12.95", "n"), ("Enduit 25kg x6               203.40", "n"), ("Peinture blanche 10l x4      353.65", "n"),
            ("", "n"), ("Total CHF                1'245.60", "b"), ("", "n"), ("Maestro                  1'245.60", "n"), ("", "n"),
            ("MwSt 8.1%  Netto 1'152.26  MwSt 93.34", "n"), ("19.01.2026  10:07  Kasse 12", "n"),
        ],
    },
    "split_total": {
        "expect": {"date": "2026-04-09", "amount": 18.70, "vat": None, "merchant": "Boulangerie Fleury", "currency": "CHF", "payment": "Carte"},
        "lines": [
            ("Boulangerie Fleury", "cbig"), ("Rue du Rhône 50, Genève", "c"), ("", "n"),
            ("Croissants x4                  8.80", "n"), ("Pain complet                   4.90", "n"), ("Tarte aux fruits               5.00", "n"), ("", "n"),
            ("TOTAL", "b"), ("                             18.70", "b"), ("", "n"), ("Carte  Visa                    18.70", "n"),
            ("09.04.2026 07:41", "n"),
        ],
    },
}


def font(path, size):
    return ImageFont.truetype(path, size)


def render_thermal(lines, width_chars=36, fsize=30):
    f_n = font(MONO, fsize)
    f_b = font(MONO_B, fsize)
    f_big = font(MONO_B, int(fsize * 1.6))
    char_w = f_n.getbbox("M")[2]
    W = int(char_w * width_chars + 80)
    lh = int(fsize * 1.35)
    H = 80 + sum(int(lh * (1.7 if "big" in s else 1)) for _, s in lines) + 80
    img = Image.new("L", (W, H), 250)
    d = ImageDraw.Draw(img)
    y = 50
    for text, style in lines:
        f = f_big if "big" in style else (f_b if "b" in style else f_n)
        tw = d.textlength(text, font=f)
        x = (W - tw) / 2 if "c" in style else 40
        ink = random.randint(25, 60)
        d.text((x, y), text, font=f, fill=ink)
        y += int(lh * (1.7 if "big" in style else 1))
    # thermal fade: lighten some columns randomly
    arr = np.asarray(img).astype(np.float32)
    fade = np.linspace(0, random.uniform(0, 40), arr.shape[1])[None, :]
    arr = np.clip(arr + fade * (arr < 200), 0, 255)
    return Image.fromarray(arr.astype(np.uint8))


def as_photo(paper, angle=None, bg_size=None, light=True, blur=0.8, noise=6, quality=85):
    """Put a paper on a textured background, rotate a bit, add lighting gradient and noise."""
    paper = paper.convert("RGB")
    pw, ph = paper.size
    angle = random.uniform(-3.5, 3.5) if angle is None else angle
    paper_rgba = paper.convert("RGBA")
    rot = paper_rgba.rotate(angle, expand=True, resample=Image.BICUBIC)
    BW, BH = bg_size or (int(rot.width * 1.35), int(rot.height * 1.18))
    # wooden-ish background
    yy, xx = np.mgrid[0:BH, 0:BW]
    base = 120 + 25 * np.sin(xx / 37.0 + np.sin(yy / 90.0) * 2) + np.random.normal(0, 6, (BH, BW))
    bg = np.stack([base * 1.05, base * 0.8, base * 0.55], -1).clip(0, 255).astype(np.uint8)
    bgimg = Image.fromarray(bg, "RGB")
    ox = (BW - rot.width) // 2 + random.randint(-20, 20)
    oy = (BH - rot.height) // 2 + random.randint(-20, 20)
    bgimg.paste(rot, (ox, oy), rot)
    arr = np.asarray(bgimg).astype(np.float32)
    if light:
        # diagonal lighting + a soft shadow blob
        g = (0.72 + 0.35 * (xx / BW) * (1 - 0.35 * yy / BH))[..., None]
        cx, cy = BW * random.uniform(0.2, 0.8), BH * random.uniform(0.2, 0.8)
        r = math.hypot(BW, BH) * 0.25
        shadow = 1 - 0.28 * np.exp(-(((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r)))[..., None]
        arr = arr * g * shadow
    arr += np.random.normal(0, noise, arr.shape)
    out = Image.fromarray(arr.clip(0, 255).astype(np.uint8), "RGB")
    if blur:
        out = out.filter(ImageFilter.GaussianBlur(blur))
    return out


def save_jpeg(img, name, quality=85):
    p = os.path.join(OUT, name)
    img.save(p, "JPEG", quality=quality)
    return p


if __name__ == "__main__":
    import json

    manifest = {}
    for key, r in RECEIPTS.items():
        paper = render_thermal(r["lines"])
        photo = as_photo(paper)
        # simulate a phone photo resolution (long side ~ 3000-4000)
        scale = random.uniform(2400, 3600) / max(photo.size)
        photo = photo.resize((int(photo.width * scale), int(photo.height * scale)), Image.LANCZOS)
        p = save_jpeg(photo, f"{key}.jpg")
        manifest[f"{key}.jpg"] = r["expect"]
    # A PNG "screenshot" style receipt (clean, no photo effects)
    clean = render_thermal(RECEIPTS["restaurant"]["lines"]).convert("RGB")
    clean.save(os.path.join(OUT, "restaurant_clean.png"))
    manifest["restaurant_clean.png"] = RECEIPTS["restaurant"]["expect"]
    # A sideways photo (rotated 90°) to test manual rotation
    side = as_photo(render_thermal(RECEIPTS["coop"]["lines"]), angle=1).rotate(90, expand=True)
    save_jpeg(side, "coop_sideways.jpg")
    manifest["coop_sideways.jpg"] = dict(RECEIPTS["coop"]["expect"], note="rotated 90")
    # TIFF (uncompressed) and WEBP variants
    render_thermal(RECEIPTS["shell"]["lines"]).convert("RGB").save(os.path.join(OUT, "shell_scan.tif"))
    manifest["shell_scan.tif"] = RECEIPTS["shell"]["expect"]
    as_photo(render_thermal(RECEIPTS["parking"]["lines"])).save(os.path.join(OUT, "parking.webp"), "WEBP", quality=85)
    manifest["parking.webp"] = RECEIPTS["parking"]["expect"]
    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=1, ensure_ascii=False)
    print("ok", len(manifest))
