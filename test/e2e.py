"""Test de bout en bout de Mes Frais dans Chromium (téléphone puis ordinateur)."""
import json
import os
import re
import sys
import time
import zipfile

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, 'fixtures')
OUT = os.path.join(HERE, 'out')
SHOTS = os.path.join(OUT, 'shots')
os.makedirs(SHOTS, exist_ok=True)
APP = 'http://127.0.0.1:8765/'
MAN = json.load(open(os.path.join(FIX, 'manifest.json')))

problems = []
console_errors = []


def check(cond, msg):
    if not cond:
        problems.append(msg)
        print('  ✗', msg)
    return cond


def routes(ctx):
    mocks = os.path.join(HERE, 'mocks')
    cors = {'Access-Control-Allow-Origin': '*'}
    ctx.route('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
              lambda r: r.fulfill(path=os.path.join(mocks, 'tesseract.mock.js'), content_type='text/javascript', headers=cors))
    ctx.route('https://cdnjs.cloudflare.com/ajax/libs/heic2any/0.0.4/heic2any.min.js',
              lambda r: r.fulfill(path=os.path.join(mocks, 'heic2any.mock.js'), content_type='text/javascript', headers=cors))
    ctx.route('https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js',
              lambda r: r.fulfill(path=os.path.join(mocks, 'utif.mock.js'), content_type='text/javascript', headers=cors))
    ctx.route('**/__fixtures/*', lambda r: r.fulfill(path=os.path.join(FIX, r.request.url.split('/__fixtures/')[1])))


def watch(page, tag):
    page.on('console', lambda m: console_errors.append(f'[{tag}] {m.text}') if m.type == 'error' else None)
    page.on('pageerror', lambda e: console_errors.append(f'[{tag}] pageerror {e}'))


def shot(page, name, full=False):
    page.screenshot(path=os.path.join(SHOTS, name + '.png'), full_page=full)


def wait_item_ready(page, timeout=90):
    """Attend que la photo soit affichée et que la lecture soit terminée."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        st = page.evaluate("""() => { const s = document.getElementById('rv-status');
            return { cls: s.className, txt: s.textContent, img: !document.getElementById('rv-img').hidden }; }""")
        if ('is-done' in st['cls'] or 'is-warn' in st['cls']) and st['img']:
            return st
        if 'is-warn' in st['cls'] and 'ignorer' in st['txt'].lower():
            return st
        time.sleep(0.15)
    raise TimeoutError('lecture trop longue')


def form_values(page):
    return page.evaluate("""() => ({
        amount: document.getElementById('f-amount').value,
        date: document.getElementById('f-date').value,
        merchant: document.getElementById('f-merchant').value,
        vat: document.getElementById('f-vat').value,
        currency: document.getElementById('f-currency').value,
        filename: document.getElementById('rv-filename').textContent,
        category: (document.querySelector('#f-category .chip[aria-checked=true]') || {}).textContent || null,
        payment: (document.querySelector('#f-payment .chip[aria-checked=true]') || {}).textContent || null,
        dup: !document.getElementById('rv-dup').hidden,
        count: document.getElementById('rv-count').textContent,
        name: (window.__mesfrais.state.queue[window.__mesfrais.state.qi] || {}).name,
    })""")


def expected_for(name):
    if name in MAN:
        return MAN[name]
    m = re.match(r'scan_3_tickets\.pdf \(page (\d)\)', name or '')
    if m:
        return MAN[['migros.jpg', 'restaurant.jpg', 'hornbach.jpg'][int(m.group(1)) - 1]]
    if name == 'fake_photo.heic':
        return MAN['restaurant.jpg']
    if name == 'facture_swisscom.pdf':
        return MAN['facture_swisscom.pdf']
    return None


def compare(v, exp, label):
    if not exp:
        return
    check(abs(float(v['amount'] or 0) - exp['amount']) < 0.005, f'{label}: montant {v["amount"]} ≠ {exp["amount"]}')
    check(v['date'] == exp['date'], f'{label}: date {v["date"]} ≠ {exp["date"]}')
    if exp.get('vat') is not None:
        check(v['vat'] and abs(float(v['vat']) - exp['vat']) < 0.005, f'{label}: TVA {v["vat"]} ≠ {exp["vat"]}')
    check(v['currency'] == (exp.get('currency') or 'CHF'), f'{label}: devise {v["currency"]}')
    check((v['merchant'] or '').lower().startswith(exp['merchant'].lower()[:5]), f'{label}: commerçant "{v["merchant"]}" ≠ "{exp["merchant"]}"')


def save_current(page):
    before = page.evaluate('() => window.__mesfrais.state.queue.length')
    page.click('#rv-save')
    # le tampon s'affiche puis on passe au suivant / on ferme
    page.wait_for_function('(n) => window.__mesfrais.state.queue.length < n || document.getElementById("review").hidden', arg=before, timeout=30000)
    page.wait_for_timeout(150)


def run_mobile(p):
    print('— Téléphone (Pixel 7) —')
    dev = dict(p.devices['Pixel 7'])
    browser = p.chromium.launch()
    ctx = browser.new_context(**dev, locale='fr-CH', timezone_id='Europe/Zurich', service_workers='block', accept_downloads=True)
    routes(ctx)
    page = ctx.new_page()
    watch(page, 'mobile')
    page.goto(APP)
    page.wait_for_selector('#dialog:not([hidden])')
    shot(page, '01_bienvenue')
    page.click('#dlg-buttons button')
    page.wait_for_timeout(300)
    shot(page, '02_accueil_vide')
    check(page.is_visible('#btn-camera'), 'le bouton photo doit être visible sur téléphone')
    check(not page.is_visible('#btn-import-desk'), 'le gros bouton ordinateur doit être caché sur téléphone')

    # 1) une photo prise avec l'appareil
    page.set_input_files('#in-camera', os.path.join(FIX, 'migros.jpg'))
    page.wait_for_selector('#review:not([hidden])')
    page.wait_for_timeout(250)
    shot(page, '03_verification_lecture')
    wait_item_ready(page)
    v = form_values(page)
    print('  photo :', v)
    compare(v, MAN['migros.jpg'], 'migros (photo)')
    check(v['filename'] == '17.02.2026_1.jpg', f'nom de fichier {v["filename"]}')
    check(v['category'] and 'Courses' in v['category'], f'catégorie {v["category"]}')
    shot(page, '04_verification_ok')
    page.click('#rv-save')
    page.wait_for_timeout(300)
    shot(page, '05_tampon')
    page.wait_for_selector('#review', state='hidden', timeout=5000)
    toast = page.inner_text('#toasts')
    check('17.02.2026_1.jpg' in toast, f'message après enregistrement : {toast!r}')
    page.wait_for_timeout(200)
    shot(page, '06_accueil_un_ticket')

    # 2) import de plusieurs fichiers de toutes sortes
    files = ['coop.jpg', 'restaurant.jpg', 'scan_3_tickets.pdf', 'facture_swisscom.pdf', 'shell_scan.tif', 'parking.webp', 'fake_photo.heic', 'notes.txt']
    page.set_input_files('#in-files', [os.path.join(FIX, f) for f in files])
    # PDF de 3 pages -> chaque page est un ticket
    page.wait_for_selector('#dialog:not([hidden])', timeout=20000)
    title = page.inner_text('#dlg-title')
    check('3 pages' in title, f'question PDF : {title}')
    shot(page, '07_question_pdf')
    page.click('#dlg-buttons button:has-text("Chaque page")')
    # facture de 2 pages -> un seul document (bouton proposé en premier car le PDF contient du texte)
    page.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("2 pages")', timeout=20000)
    first_kind = page.get_attribute('#dlg-buttons button:nth-child(2)', 'class')
    check('btn-primary' in (first_kind or ''), 'pour une facture numérique, "un seul document" doit être le choix mis en avant')
    page.click('#dlg-buttons button:has-text("seul document")')
    page.wait_for_selector('#review:not([hidden])', timeout=20000)
    page.wait_for_timeout(500)
    toast = page.inner_text('#toasts')
    check('notes.txt' in toast, f'le fichier texte doit être signalé : {toast!r}')
    n_seen = 0
    while page.is_visible('#review'):
        st = wait_item_ready(page)
        v = form_values(page)
        n_seen += 1
        print(f'  [{v["count"]}] {v["name"]}: {v["amount"]} {v["currency"]} {v["date"]} "{v["merchant"]}" TVA={v["vat"]} {v["category"]} {v["payment"]} -> {v["filename"]} doublon={v["dup"]}')
        exp = expected_for(v['name'])
        compare(v, exp, v['name'])
        if v['name'] and v['name'].startswith('scan_3_tickets.pdf (page 1)'):
            check(v['dup'], 'la page 1 du scan (même ticket Migros) doit être signalée comme doublon')
            check(v['filename'] == '17.02.2026_2.pdf', f'deuxième ticket du 17.02 -> {v["filename"]}')
            shot(page, '08_doublon')
        if v['name'] == 'facture_swisscom.pdf':
            check('PDF' in st['txt'], 'la facture doit être lue depuis le texte du PDF')
            shot(page, '09_facture_pdf')
        if n_seen > 15:
            break
        save_current(page)
    check(n_seen == 9, f'9 tickets à vérifier attendus, vus : {n_seen}')
    state = page.evaluate('() => window.__mesfrais.state.receipts.map(r => ({n: r.fileName, d: r.date, a: r.amount, m: r.merchant, mime: r.mime}))')
    names = sorted(r['n'] for r in state)
    print('  enregistrés :', names)
    check(len(state) == 10, f'10 tickets attendus, {len(state)}')
    for expected in ['17.02.2026_1.jpg', '17.02.2026_2.pdf', '03.03.2026_1.jpg', '03.03.2026_2.pdf', '03.03.2026_3.jpg', '19.01.2026_1.pdf',
                     '05.02.2026_1.pdf', '05.03.2026_1.jpg', '28.02.2026_1.webp', '04.03.2026_1.jpg']:
        check(expected in names, f'nom attendu manquant : {expected}')
    calls = page.evaluate('() => [window.__heicCalls || 0, window.__utifCalls || 0, window.__tessCalls || 0, JSON.stringify(window.__tessParams)]')
    print('  appels heic/utif/ocr :', calls)
    check(calls[0] == 1 and calls[1] >= 1, 'HEIC et TIFF doivent passer par leurs convertisseurs')
    check('"tessedit_pageseg_mode":"4"' in calls[3], 'paramètres OCR')
    page.wait_for_timeout(400)
    shot(page, '10_accueil_rempli', full=True)

    # 3) modification : changer la date renomme le fichier
    page.click('.row:has-text("Swisscom")')
    page.wait_for_selector('#review:not([hidden])')
    page.wait_for_timeout(400)
    shot(page, '11_modification')
    page.fill('#f-date', '2026-02-06')
    page.dispatch_event('#f-date', 'change')
    fn = page.inner_text('#rv-filename')
    check('06.02.2026_1.pdf' in fn, f'aperçu du nouveau nom : {fn}')
    page.click('#rv-save')
    page.wait_for_selector('#review', state='hidden')
    toast = page.inner_text('#toasts')
    check('06.02.2026_1.pdf' in toast, f'message de renommage : {toast!r}')

    # 4) suppression puis annulation
    page.click('.row:has-text("Parking")')
    page.wait_for_selector('#review:not([hidden])')
    page.click('#rv-delete')
    page.wait_for_selector('#review', state='hidden')
    cnt = page.evaluate('() => window.__mesfrais.state.receipts.length')
    check(cnt == 9, f'après suppression : {cnt}')
    page.click('.toast button:has-text("Annuler")')
    page.wait_for_timeout(500)
    cnt = page.evaluate('() => window.__mesfrais.state.receipts.length')
    check(cnt == 10, f'après annulation : {cnt}')

    # 5) Excel de l'année
    page.click('#btn-excel')
    page.wait_for_selector('#dialog:not([hidden])', timeout=20000)
    shot(page, '12_excel_pret')
    with page.expect_download() as d:
        page.click('#dlg-buttons button:has-text("Télécharger")')
    d.value.save_as(os.path.join(OUT, 'Frais_2026.xlsx'))
    check(d.value.suggested_filename == 'Frais_2026.xlsx', f'nom Excel {d.value.suggested_filename}')

    # 6) archive des photos
    page.click('#btn-zip')
    page.wait_for_selector('#dialog:not([hidden])', timeout=30000)
    with page.expect_download() as d:
        page.click('#dlg-buttons button:has-text("Télécharger")')
    d.value.save_as(os.path.join(OUT, 'Frais_2026_photos.zip'))

    # 7) réglages + sauvegarde
    page.click('#btn-settings')
    page.wait_for_selector('#settings:not([hidden])')
    page.fill('#st-company', 'Dupont Rénovation Sàrl')
    page.dispatch_event('#st-company', 'change')
    page.wait_for_timeout(300)
    shot(page, '13_reglages')
    page.click('#st-backup')
    page.wait_for_selector('#dialog:not([hidden])', timeout=30000)
    with page.expect_download() as d:
        page.click('#dlg-buttons button:has-text("Télécharger")')
    backup = os.path.join(OUT, 'sauvegarde.zip')
    d.value.save_as(backup)
    page.click('#st-close')
    page.wait_for_timeout(300)
    # Excel avec le nom de la société
    page.click('#btn-excel')
    page.wait_for_selector('#dialog:not([hidden])', timeout=20000)
    with page.expect_download() as d:
        page.click('#dlg-buttons button:has-text("Télécharger")')
    d.value.save_as(os.path.join(OUT, 'Frais_2026_societe.xlsx'))
    ctx.close()

    # 8) restauration sur un autre appareil (profil vierge)
    ctx2 = browser.new_context(**dev, locale='fr-CH', service_workers='block', accept_downloads=True)
    routes(ctx2)
    p2 = ctx2.new_page()
    watch(p2, 'restore')
    p2.goto(APP)
    p2.wait_for_selector('#dialog:not([hidden])')
    p2.click('#dlg-buttons button')
    p2.click('#btn-settings')
    p2.set_input_files('#in-restore', backup)
    p2.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Restaurer")', timeout=20000)
    p2.click('#dlg-buttons button:has-text("Restaurer")')
    p2.wait_for_function('() => window.__mesfrais.state.receipts.length === 10', timeout=60000)
    p2.wait_for_timeout(600)
    toast = p2.inner_text('#toasts')
    check('10 tickets restaurés' in toast, f'message restauration : {toast!r}')
    comp = p2.input_value('#st-company')
    check(comp == 'Dupont Rénovation Sàrl', f'nom de société restauré : {comp!r}')
    p2.click('#st-close')
    p2.wait_for_timeout(500)
    shot(p2, '14_apres_restauration')
    # restaurer une 2e fois : rien ne doit être dupliqué
    p2.click('#btn-settings')
    p2.set_input_files('#in-restore', backup)
    p2.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Restaurer")', timeout=20000)
    p2.click('#dlg-buttons button:has-text("Restaurer")')
    p2.wait_for_timeout(2500)
    cnt = p2.evaluate('() => window.__mesfrais.state.receipts.length')
    check(cnt == 10, f'pas de doublons après une 2e restauration : {cnt}')
    ctx2.close()
    browser.close()


def run_desktop(p):
    print('— Ordinateur —')
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1366, 'height': 860}, locale='fr-CH', service_workers='block', accept_downloads=True)
    routes(ctx)
    page = ctx.new_page()
    watch(page, 'desktop')
    page.goto(APP)
    page.wait_for_selector('#dialog:not([hidden])')
    page.click('#dlg-buttons button')
    check(page.is_visible('#btn-import-desk'), 'bouton import visible sur ordinateur')
    check(not page.is_visible('#btn-camera'), 'pas de bouton photo sur ordinateur')
    shot(page, '20_ordinateur_vide')
    page.set_input_files('#in-files', [os.path.join(FIX, f) for f in ['hornbach.jpg', 'bahnhof.jpg', 'carrefour.jpg']])
    page.wait_for_selector('#review:not([hidden])')
    wait_item_ready(page)
    shot(page, '21_ordinateur_verification')
    while page.is_visible('#review'):
        wait_item_ready(page)
        v = form_values(page)
        print(f'  {v["name"]}: {v["amount"]} {v["currency"]} {v["date"]} "{v["merchant"]}" TVA={v["vat"]} {v["payment"]}')
        compare(v, MAN.get(v['name']), v['name'])
        save_current(page)
    # tourner une photo de côté : la lecture est relancée et réussit
    page.set_input_files('#in-files', os.path.join(FIX, 'coop_sideways.jpg'))
    page.wait_for_selector('#review:not([hidden])')
    wait_item_ready(page)
    before = form_values(page)
    page.click('#rv-rotate')
    page.wait_for_timeout(200)
    wait_item_ready(page)
    after = form_values(page)
    print('  photo de côté : avant', before['amount'], before['date'], '/ après rotation', after['amount'], after['date'])
    compare(after, MAN['coop.jpg'], 'coop tournée')
    shot(page, '22_ordinateur_rotation')
    save_current(page)
    with page.expect_download() as d:
        page.click('#btn-excel')
    check(d.value.suggested_filename == 'Frais_2026.xlsx', 'téléchargement direct sur ordinateur')
    d.value.save_as(os.path.join(OUT, 'Frais_2026_desktop.xlsx'))
    page.wait_for_timeout(400)
    shot(page, '23_ordinateur_liste', full=True)
    # année précédente : vide, boutons désactivés
    page.click('#year-prev') if page.is_enabled('#year-prev') else None
    ctx.close()
    browser.close()


if __name__ == '__main__':
    with sync_playwright() as p:
        which = sys.argv[1] if len(sys.argv) > 1 else 'all'
        if which in ('all', 'mobile'):
            run_mobile(p)
        if which in ('all', 'desktop'):
            run_desktop(p)
    errs = [e for e in console_errors if 'favicon' not in e]
    if errs:
        print('Erreurs console :')
        for e in errs[:30]:
            print('  ', e)
    print('\nRÉSULTAT :', 'OK' if not problems and not errs else f'{len(problems)} problème(s), {len(errs)} erreur(s) console')
    sys.exit(1 if problems or errs else 0)
