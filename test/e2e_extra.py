"""Cas particuliers : reprendre la photo, bouton retour d'Android, champs obligatoires, ticket d'une autre année."""
import os
import sys

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import APP, FIX, check, problems, routes, save_current, shot, wait_item_ready, watch, console_errors, form_values  # noqa: E402

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(**p.devices['Pixel 7'], locale='fr-CH', service_workers='block', accept_downloads=True)
    routes(ctx)
    page = ctx.new_page()
    watch(page, 'extra')
    page.goto(APP)
    page.wait_for_selector('#dialog:not([hidden])')
    page.click('#dlg-buttons button')

    # 1) reprendre la photo : la nouvelle photo remplace l'ancienne et est relue
    page.set_input_files('#in-camera', os.path.join(FIX, 'parking.jpg'))
    page.wait_for_selector('#review:not([hidden])')
    wait_item_ready(page)
    check(page.is_visible('#rv-retake'), 'bouton "Reprendre la photo" visible pour une photo')
    page.click('#rv-retake')
    page.set_input_files('#in-camera', os.path.join(FIX, 'bahnhof.jpg'))
    page.wait_for_timeout(300)
    wait_item_ready(page)
    v = form_values(page)
    check(v['amount'] == '64.50' and v['date'] == '2026-02-22', f'photo reprise relue : {v["amount"]} {v["date"]}')

    # 2) bouton "retour" d'Android : on demande avant d'abandonner le ticket
    page.go_back()
    page.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Arrêter")', timeout=5000)
    page.click('#dlg-buttons button:has-text("Continuer")')
    page.wait_for_timeout(300)
    check(page.is_visible('#review'), 'la vérification reste ouverte après "Continuer"')
    page.go_back()
    page.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Arrêter")', timeout=5000)
    page.click('#dlg-buttons button:has-text("Arrêter sans enregistrer")')
    page.wait_for_selector('#review', state='hidden', timeout=5000)
    n = page.evaluate('() => window.__mesfrais.state.receipts.length')
    check(n == 0, f'rien ne doit être enregistré ({n})')

    # 3) champs obligatoires : sans montant, on ne peut pas enregistrer
    page.set_input_files('#in-files', os.path.join(FIX, 'notes.txt'))
    page.wait_for_timeout(400)
    check('notes.txt' in page.inner_text('#toasts'), 'fichier non pris en charge signalé')
    page.set_input_files('#in-files', os.path.join(FIX, 'fake_photo.heic'))
    page.wait_for_selector('#review:not([hidden])')
    wait_item_ready(page)
    page.fill('#f-amount', '')
    page.dispatch_event('#f-amount', 'input')
    page.click('#rv-save')
    page.wait_for_timeout(500)
    hint = page.inner_text('#h-amount')
    check('montant' in hint.lower(), f'message montant manquant : {hint!r}')
    check(page.is_visible('#review'), 'pas enregistré sans montant')
    shot(page, '40_montant_manquant')
    page.fill('#f-amount', "1'234,5")
    page.dispatch_event('#f-amount', 'input')
    # 4) ticket de l'année précédente
    page.fill('#f-date', '2025-12-30')
    page.dispatch_event('#f-date', 'change')
    fn = page.inner_text('#rv-filename')
    check(fn == '30.12.2025_1.jpg', f'nom pour 2025 : {fn}')
    save_current(page)
    page.wait_for_timeout(300)
    year = page.inner_text('#year-label')
    check(year == '2025', f"l'accueil passe à l'année du ticket : {year}")
    amt = page.evaluate('() => window.__mesfrais.state.receipts[0].amount')
    check(abs(amt - 1234.5) < 0.001, f'montant saisi "1\'234,5" -> {amt}')
    check(page.is_enabled('#year-next'), 'flèche vers 2026 active')
    page.click('#year-next')
    check(page.inner_text('#year-label') == '2026', 'retour à 2026')
    check(page.is_disabled('#btn-excel'), 'Excel 2026 désactivé tant qu\'il n\'y a pas de ticket')
    shot(page, '41_annee_vide')
    browser.close()

errs = [e for e in console_errors if 'favicon' not in e]
for e in errs:
    print('  console:', e)
print('\nRÉSULTAT :', 'OK' if not problems and not errs else f'{len(problems)} problème(s), {len(errs)} erreur(s) console')
sys.exit(1 if problems or errs else 0)
