"""Banc d'essai de lecture : tickets thermiques difficiles (polices fines, encre pâle, petites photos floues).
Usage : python3 bench_gen.py <dossier>  -> images + expected.json"""
import json
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else 'bench'
HARD = len(sys.argv) > 2 and sys.argv[2] == 'hard'
os.makedirs(OUT, exist_ok=True)
rng = random.Random(42)
np.random.seed(42)

FONTS = [
    '/usr/share/fonts/truetype/freefont/FreeMono.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf',
    '/usr/share/texmf/fonts/opentype/public/lm/lmmonolt10-regular.otf',
]
FONTS = [f for f in FONTS if os.path.exists(f)]

MERCHANTS = [
    ('Restaurant-Pizzeria du Camp', 'Route du Camp 13', '1145 Bière'),
    ('Café de la Gare', 'Place de la Gare 6', '1260 Nyon'),
    ('Boulangerie Moret', 'Rue du Bourg 28', '1003 Lausanne'),
    ('Garage du Lac SA', 'Route de Genève 85', '1028 Préverenges'),
    ('Pharmacie Centrale', 'Rue Neuve 9', '1020 Renens'),
    ('Auberge de Commune', 'Grand-Rue 2', '1095 Lutry'),
    ('Brico-Loisirs Sàrl', 'Ch. des Esserts 3', '1024 Ecublens'),
    ('Kiosque Mobile', 'Avenue de Morges 58', '1004 Lausanne'),
]


def money(v):
    return f'{v:.2f}'


def rnd_amount(lo, hi):
    # favorise les chiffres que l'OCR confond (5/6/8/9/3/0)
    v = rng.uniform(lo, hi)
    cents = rng.choice([0, 0, 50, 90, 95, 55, 65, 85, 35, 60, 80])
    return round(math.floor(v) + cents / 100, 2)


def rnd_date():
    y = rng.choice([2025, 2025, 2025, 2026])
    m = rng.randint(1, 12 if y == 2025 else 10)
    d = rng.randint(1, 28)
    return y, m, d


def pad(left, right, width=32):
    return left + ' ' * max(1, width - len(left) - len(right)) + right


def slip(merchant, total, ymd, hms):
    """Ticket de terminal de paiement (comme Nexi / Worldline)."""
    y, m, d = ymd
    card = rng.choice(['Debit Mastercard contactless', 'VISA Debit contactless', 'Maestro', 'PostFinance Card'])
    lines = [(merchant[0], 'c'), (merchant[1], 'c'), (merchant[2], 'c'), ('', 'n'), ('*** Reçu du Client ***', 'c'), ('', 'n'),
             ('Vente', 'c'), (card, 'c'), (f'{rng.randint(4000, 5999)} {rng.randint(10, 99)}XX XXXX {rng.randint(1000, 9999)}', 'n'), ('', 'n'),
             (pad(f'{d:02d}.{m:02d}.{y}', hms), 'n'),
             (pad('Trm-Id:', str(rng.randint(10000000, 99999999))), 'n'),
             (pad('AID:', 'A00000000' + str(rng.randint(10000, 99999))), 'n'),
             (pad('Trx. Seq-No:', str(rng.randint(1000, 99999))), 'n'),
             (pad('Trx. Ref-No:', str(rng.randint(100000000, 999999999))), 'n'),
             (pad('Code Auth:', rng.choice(['0U28T6', '8K3P2Q', '5Z9B1D', '6H0Q8S'])), 'n'),
             ('', 'n'), (pad('Total EFT CHF:', money(total)), 'b'), ('', 'n'), ('Powered by ' + rng.choice(['Nexi', 'Worldline', 'SIX']), 'c')]
    return lines, None


def bill(merchant, total_items, ymd, hms):
    """Note de restaurant ou de magasin avec la TVA comprise."""
    y, m, d = ymd
    rate = rng.choice([8.1, 8.1, 2.6])
    lines = [(merchant[0], 'cbig'), (merchant[1], 'c'), (merchant[2], 'c'), ('', 'n'),
             (pad(f'Date: {d:02d}.{m:02d}.{y}', hms[:5]), 'n'), (pad('Table ' + str(rng.randint(1, 30)), 'Caisse ' + str(rng.randint(1, 4))), 'n'), ('', 'n')]
    total = 0
    for name, price in total_items:
        lines.append((pad(name, money(price)), 'n'))
        total += price
    total = round(total, 2)
    vat = round(total * rate / (100 + rate), 2)
    lines += [('', 'n'), (pad('TOTAL CHF', money(total)), 'b'), (pad(f'dont TVA {rate}%', money(vat)), 'n'), ('', 'n'),
              (pad(rng.choice(['Carte de débit', 'TWINT', 'Espèces']), money(total)), 'n'), ('', 'n'), ('Merci et à bientôt', 'c')]
    return lines, (total, vat)


ITEMS = ['Menu du jour', 'Café crème', 'Eau minérale 50cl', 'Croissant', 'Pizza Margherita', 'Salade mêlée', 'Ristretto', 'Bière 33cl',
         'Pain complet', 'Tarte aux pommes', 'Vis 4x40 (100)', 'Ruban adhésif', 'Pinceau 50mm', 'Journal', 'Parking 2h', 'Aspirine 20 cp']


def render_bitmap(lines, font_path, ink, width_chars=34):
    """Imprimante thermique : petite police sans lissage, agrandie en gros pixels (points de la tête d'impression)."""
    small = render(lines, font_path, 15, 0, width_chars, aa=False, effects=False)
    big = small.resize((small.width * 2, small.height * 2), Image.NEAREST)
    a = np.array(big).astype(np.float32)
    ink_mask = a < 128
    a[:] = 255
    a[ink_mask] = ink
    # points de la tête d'impression : petits trous réguliers dans les traits
    yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]]
    holes = ((yy % 2 == 1) & (xx % 2 == 1)) & (np.random.rand(*a.shape) < 0.55)
    a[ink_mask & holes] = 160
    fade = 1 + 0.45 * np.abs(np.sin(np.linspace(0, rng.uniform(2, 9), a.shape[0])))[:, None]
    a[ink_mask] = np.clip(255 - (255 - a[ink_mask]) / fade.repeat(a.shape[1], 1)[ink_mask], 0, 255)
    return Image.fromarray(a.astype(np.uint8))


def render(lines, font_path, fsize, ink, width_chars=34, aa=True, effects=True):
    f = ImageFont.truetype(font_path, fsize)
    fb = ImageFont.truetype(font_path, int(fsize * 1.0))
    fbig = ImageFont.truetype(font_path, int(fsize * 1.35))
    cw = f.getbbox('M')[2]
    W = int(cw * width_chars + 2 * cw)
    lh = int(fsize * 1.32)
    H = int(lh * (len(lines) + 4))
    img = Image.new('L', (W, H), 255)
    dr = ImageDraw.Draw(img)
    if not aa:
        dr.fontmode = '1'
    y = lh
    for text, st in lines:
        ff = fbig if 'big' in st else (fb if st == 'b' else f)
        w = dr.textlength(text, font=ff)
        x = (W - w) / 2 if st.startswith('c') else cw
        dr.text((x, y), text, font=ff, fill=ink)
        if st == 'b':
            dr.text((x + 1, y), text, font=ff, fill=ink)
        y += int(lh * (1.35 if 'big' in st else 1))
    if not effects:
        return img
    a = np.array(img).astype(np.float32)
    # encre thermique pâle et irrégulière : bandes plus claires et petits manques
    fade = 1 + 0.35 * np.sin(np.linspace(0, rng.uniform(2, 9), a.shape[0]))[:, None] * rng.uniform(0.2, 1)
    ink_mask = a < 200
    a[ink_mask] = np.clip(255 - (255 - a[ink_mask]) / fade.repeat(a.shape[1], 1)[ink_mask], 0, 255)
    drop = np.random.rand(*a.shape) < rng.uniform(0.0, 0.12)
    a[ink_mask & drop] = 200
    return Image.fromarray(a.astype(np.uint8))


def photo(paper, target_w, angle, blur, noise, quality, name):
    """Le ticket, petit dans une photo de 1200x1600, posé sur une table."""
    s = target_w / paper.width
    p = paper.resize((int(paper.width * s), int(paper.height * s)), Image.LANCZOS)
    p = p.convert('RGB')
    p = Image.blend(p, Image.new('RGB', p.size, (246, 244, 238)), 0.0)
    W, H = 1200, 1600
    if p.height > H - 120:
        k = (H - 120) / p.height
        p = p.resize((int(p.width * k), int(p.height * k)), Image.LANCZOS)
    bg = np.zeros((H, W, 3), np.float32)
    base = np.array(rng.choice([(150, 140, 120), (95, 85, 75), (185, 180, 172), (120, 110, 95)]), np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    bg[:] = base
    bg += (np.sin(xx / rng.uniform(40, 90)) * np.cos(yy / rng.uniform(50, 120)))[..., None] * 18
    bgi = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8))
    rot = p.convert('RGBA').rotate(angle, expand=True, resample=Image.BICUBIC)
    ox = (W - rot.width) // 2 + rng.randint(-60, 60)
    oy = (H - rot.height) // 2 + rng.randint(-40, 40)
    bgi.paste(rot, (ox, oy), rot)
    a = np.array(bgi).astype(np.float32)
    # éclairage inégal (ombre de la main / du téléphone)
    light = 0.78 + 0.32 * (xx / W) * (1 - 0.5 * yy / H) + rng.uniform(-0.06, 0.06)
    a *= light[..., None]
    a += np.random.normal(0, noise, a.shape)
    img = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    if blur:
        img = img.filter(ImageFilter.GaussianBlur(blur))
    img.save(os.path.join(OUT, name), 'JPEG', quality=quality)


expected = {}
n = 0
for i in range(28):
    merchant = MERCHANTS[i % len(MERCHANTS)]
    ymd = rnd_date()
    hms = f'{rng.randint(7, 22):02d}:{rng.randint(0, 59):02d}:{rng.randint(0, 59):02d}'
    if i % 2 == 0:
        total = rnd_amount(4, 260)
        lines, _ = slip(merchant, total, ymd, hms)
        vat = None
    else:
        items = [(rng.choice(ITEMS), rnd_amount(2, 48)) for _ in range(rng.randint(2, 5))]
        lines, (total, vat) = bill(merchant, items, ymd, hms)
    font = FONTS[i % len(FONTS)]
    if HARD:
        ink = rng.randint(50, 120)
        paper = render_bitmap(lines, font, ink)
        target_w = rng.choice([330, 370, 410, 450, 500])
        blur = rng.choice([0.9, 1.1, 1.3, 1.5])
        quality = rng.randint(55, 80)
        name = f'h{i:02d}.jpg'
    else:
        ink = rng.randint(25, 105)
        paper = render(lines, font, 30, ink)
        target_w = rng.choice([380, 430, 480, 540, 600])
        blur = rng.choice([0.5, 0.8, 1.0, 1.2])
        quality = rng.randint(70, 88)
        name = f'b{i:02d}.jpg'
    photo(paper, target_w, rng.uniform(-4, 4), blur, rng.uniform(3, 8), quality, name)
    expected[name] = {'amount': total, 'date': f'{ymd[0]}-{ymd[1]:02d}-{ymd[2]:02d}', 'vat': vat, 'font': os.path.basename(font), 'w': target_w, 'blur': blur, 'ink': ink}
    n += 1
json.dump(expected, open(os.path.join(OUT, 'expected.json'), 'w'), indent=1, ensure_ascii=False)
print('ok', n)
