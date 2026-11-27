"""Lecture par IA : image envoyée au serveur, résultat appliqué, interrupteur, secours sur l'appareil."""
import base64
import io
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import routes, wait_item_ready, form_values  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
from PIL import Image  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, 'fixtures')
APP = 'http://127.0.0.1:8765/'
problems = []
errors = []


def check(cond, msg):
    print(('  ✓ ' if cond else '  ✗ ') + msg)
    if not cond:
        problems.append(msg)


BASE = 'https://igbztluhosmbxwgdkmwp.supabase.co'
LOCAL = 'http://127.0.0.1:8765'


def cloud_routes(ctx):
    routes(ctx)

    def forward(route):
        req = route.request
        resp = route.fetch(url=req.url.replace(BASE, LOCAL))
        route.fulfill(response=resp)

    ctx.route(BASE + '/**', forward)


def fill_account(page, email, pw='motdepasse1'):
    page.fill('#dlg-f-email', email)
    page.fill('#dlg-f-password', pw)
    if page.locator('#dlg-f-password2').count():
        page.fill('#dlg-f-password2', pw)


def mock(q=''):
    return json.loads(urllib.request.urlopen('http://127.0.0.1:8765/__mock' + q).read())


def import_file(page, path):
    page.set_input_files('#in-files', path)
    page.wait_for_selector('#review:not([hidden])')
    return wait_item_ready(page, 120)


def close_review(page):
    page.click('#rv-skip')
    page.wait_for_selector('#review', state='hidden', timeout=5000)


with sync_playwright() as p:
    mock('?reset=1&ai=on')
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    cloud_routes(ctx)
    page = ctx.new_page()
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(APP)
    page.wait_for_selector('#dialog:not([hidden])')
    page.click('#dlg-buttons button:has-text("Créer l\'espace")')
    page.fill('#dlg-f-team', 'Test IA Sàrl')
    page.fill('#dlg-f-name', 'Aleks')
    fill_account(page, 'ia@exemple.ch')
    page.click('#dlg-buttons button:has-text("Créer l\'espace")')
    page.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("invitez")', timeout=15000)
    page.click('#dlg-buttons button:has-text("Fermer")')
    page.wait_for_function('() => window.__mesfrais.cloud.aiAvailable()', timeout=10000)

    print('1. photo lue par l\'IA')
    st = import_file(page, os.path.join(FIX, 'coop.jpg'))
    v = form_values(page)
    check("Lu par l'IA" in st['txt'], f"statut : {st['txt']!r}")
    check(v['amount'] == '52.00' and v['date'] == '2025-02-07', f"montant / date : {v['amount']} {v['date']}")
    check(v['merchant'] == 'Restaurant-Pizzeria du Camp' and v['currency'] == 'CHF', f"commerçant / devise : {v['merchant']} {v['currency']}")
    check((v['category'] or '').endswith('Repas') and v['payment'] == 'Carte', f"catégorie / paiement : {v['category']} {v['payment']}")
    check(page.evaluate('() => window.__tessCalls || 0') == 0, 'aucune lecture sur l\'appareil')
    calls = mock()['ai_calls']
    check(len(calls) == 1 and len(calls[0]['images']) == 1 and calls[0]['images'][0] > 20000 and calls[0]['categories'] == 10,
          f"une image envoyée au serveur : {calls}")
    check(calls and calls[0]['head'][0].startswith('/9j/'), 'image au format JPEG')
    # TVA signalée « à vérifier » par l'IA : champ vide, pas rempli de force
    check(v['vat'] == '', f"TVA vide (non imprimée) : {v['vat']!r}")
    page.screenshot(path=os.path.join(HERE, 'out', 'shots', '72_lu_par_ia.png'))
    close_review(page)

    print('2. PDF avec texte : le texte est envoyé, pas d\'image')
    page.set_input_files('#in-files', os.path.join(FIX, 'facture_swisscom.pdf'))
    page.wait_for_selector('#dialog:not([hidden]) #dlg-buttons button:has-text("seul document")', timeout=15000)
    page.click('#dlg-buttons button:has-text("seul document")')
    page.wait_for_selector('#review:not([hidden])')
    st = wait_item_ready(page, 120)
    v = form_values(page)
    calls = mock()['ai_calls']
    check(len(calls) == 2 and calls[1]['text'] > 100 and calls[1]['images'] == [], f"texte du PDF envoyé : {calls[-1]}")
    check(v['amount'] == '1297.20' and v['vat'] == '97.20', f"montant / TVA : {v['amount']} {v['vat']}")
    close_review(page)

    print('3. interrupteur dans les Réglages')
    page.click('#btn-settings')
    page.wait_for_selector('#tm-ai')
    page.screenshot(path=os.path.join(HERE, 'out', 'shots', '73_reglage_ia.png'))
    page.uncheck('#tm-ai')
    page.click('#st-close')
    import_file(page, os.path.join(FIX, 'restaurant.jpg'))
    check(len(mock()['ai_calls']) == 2, 'IA désactivée : rien envoyé')
    check(page.evaluate('() => window.__tessCalls || 0') == 3, f"triple lecture sur l'appareil : {page.evaluate('() => window.__tessCalls')}")
    close_review(page)
    page.click('#btn-settings')
    page.check('#tm-ai')
    page.click('#st-close')

    print('4. crédit épuisé : lecture sur l\'appareil en secours')
    mock('?ai=credit')
    page.evaluate('() => window.__mesfrais.cloud.syncNow()')
    before = page.evaluate('() => window.__tessCalls || 0')
    st = import_file(page, os.path.join(FIX, 'restaurant.jpg'))
    v = form_values(page)
    check(len(mock()['ai_calls']) == 3, 'IA appelée')
    check(page.evaluate('() => window.__tessCalls || 0') - before == 3, 'puis triple lecture sur l\'appareil')
    check(v['amount'] == '51.50', f"montant lu quand même : {v['amount']}")
    toast = page.inner_text('#toasts') if page.locator('#toasts').count() else page.inner_text('body')
    check('crédit' in toast.lower(), 'message « crédit épuisé » affiché')
    close_review(page)
    b.close()

errs = [e for e in errors if 'favicon' not in e]
for e in errs:
    print('  console:', e)
print('\nRÉSULTAT :', 'OK' if not problems and not errs else f'{len(problems)} problème(s), {len(errs)} erreur(s) console')
