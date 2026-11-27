"""Generate test PDFs: a digital 2-page invoice and a scanned 3-page PDF of receipt photos."""
import json
import os
import sys

from PIL import Image
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

OUT = sys.argv[1] if len(sys.argv) > 1 else "fixtures"


def invoice_pdf(path):
    c = canvas.Canvas(path, pagesize=A4)
    W, H = A4
    c.setFont("Helvetica-Bold", 20)
    c.drawString(20 * mm, H - 25 * mm, "Swisscom (Suisse) SA")
    c.setFont("Helvetica", 10)
    c.drawString(20 * mm, H - 31 * mm, "Case postale, 3050 Berne")
    c.drawString(120 * mm, H - 50 * mm, "Entreprise Exemple Sàrl")
    c.drawString(120 * mm, H - 55 * mm, "Rue du Mont-Blanc 3")
    c.drawString(120 * mm, H - 60 * mm, "1201 Genève")
    c.setFont("Helvetica-Bold", 14)
    c.drawString(20 * mm, H - 80 * mm, "Facture")
    c.setFont("Helvetica", 10)
    rows = [("N° de facture", "702 118 3345"), ("Date de facture", "05.02.2026"), ("Période", "01.01.2026 - 31.01.2026"),
            ("Échéance", "07.03.2026"), ("N° client", "1-ABCD-778")]
    y = H - 90 * mm
    for k, v in rows:
        c.drawString(20 * mm, y, k)
        c.drawString(70 * mm, y, v)
        y -= 6 * mm
    y -= 6 * mm
    c.setFont("Helvetica-Bold", 10)
    c.drawString(20 * mm, y, "Prestation")
    c.drawRightString(190 * mm, y, "Montant CHF")
    c.setFont("Helvetica", 10)
    for k, v in [("Abonnement inOne mobile", "65.00"), ("Internet Business 500", "19.90"), ("Options et appels", "5.00")]:
        y -= 6 * mm
        c.drawString(20 * mm, y, k)
        c.drawRightString(190 * mm, y, v)
    y -= 10 * mm
    c.drawString(20 * mm, y, "Total hors TVA")
    c.drawRightString(190 * mm, y, "83.16")
    y -= 6 * mm
    c.drawString(20 * mm, y, "TVA 8.1%")
    c.drawRightString(190 * mm, y, "6.74")
    y -= 8 * mm
    c.setFont("Helvetica-Bold", 12)
    c.drawString(20 * mm, y, "Montant total")
    c.drawRightString(190 * mm, y, "CHF 89.90")
    c.setFont("Helvetica", 9)
    c.drawString(20 * mm, 20 * mm, "Payable dans les 30 jours. Merci de votre confiance.")
    c.showPage()
    c.setFont("Helvetica-Bold", 12)
    c.drawString(20 * mm, H - 25 * mm, "Détail des communications")
    c.setFont("Helvetica", 9)
    y = H - 35 * mm
    for i in range(25):
        c.drawString(20 * mm, y, f"{(i % 28) + 1:02d}.01.2026  Appel vers 079 123 45 {i:02d}   00:0{i % 9}:12")
        c.drawRightString(190 * mm, y, f"0.{i % 10}0")
        y -= 5 * mm
    c.showPage()
    c.save()


def scanned_pdf(path, images):
    pages = []
    for p in images:
        im = Image.open(p).convert("RGB")
        im.thumbnail((1600, 1600))
        pages.append(im)
    pages[0].save(path, "PDF", resolution=150, save_all=True, append_images=pages[1:])


if __name__ == "__main__":
    invoice_pdf(os.path.join(OUT, "facture_swisscom.pdf"))
    scanned_pdf(os.path.join(OUT, "scan_3_tickets.pdf"),
                [os.path.join(OUT, f) for f in ("migros.jpg", "restaurant.jpg", "hornbach.jpg")])
    man_p = os.path.join(OUT, "manifest.json")
    man = json.load(open(man_p))
    man["facture_swisscom.pdf"] = {"date": "2026-02-05", "amount": 89.90, "vat": 6.74, "merchant": "Swisscom", "currency": "CHF"}
    json.dump(man, open(man_p, "w"), indent=1, ensure_ascii=False)
    print("pdfs ok")
