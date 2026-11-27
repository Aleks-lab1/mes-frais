"""Espace partagé : 3 appareils (téléphone d'Aleks, PC d'Aleks, téléphone de Marc) sur le même tableau Excel."""
import io
import json
import os
import sys
import time
import urllib.request
import zipfile

import openpyxl
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import APP, FIX, OUT, check, problems, routes, save_current, shot, wait_item_ready, watch, console_errors  # noqa: E402

BASE = 'https://igbztluhosmbxwgdkmwp.supabase.co'
LOCAL = 'http://127.0.0.1:8765'


def mock(query=''):
    return json.loads(urllib.request.urlopen(LOCAL + '/__mock' + query).read())


CUT = set()  # appareils dont la connexion au service en ligne est coupée


def cloud_routes(ctx):
    routes(ctx)

    def forward(route):
        if id(ctx) in CUT:
            return route.abort('internetdisconnected')
        req = route.request
        resp = route.fetch(url=req.url.replace(BASE, LOCAL))
        route.fulfill(response=resp)

    ctx.route(BASE + '/**', forward)


def new_device(p, browser, kind, tag):
    if kind == 'phone':
        ctx = browser.new_context(**p.devices['Pixel 7'], locale='fr-CH', service_workers='block', accept_downloads=True)
    else:
        ctx = browser.new_context(viewport={'width': 1280, 'height': 860}, locale='fr-CH', service_workers='block', accept_downloads=True)
    cloud_routes(ctx)
    page = ctx.new_page()
    watch(page, tag)
    return ctx, page


def sync(page):
    page.evaluate('() => window.__mesfrais.cloud.syncNow()')
    page.wait_for_timeout(400)


def receipts(page):
    return page.evaluate("""() => window.__mesfrais.state.receipts
        .filter(r => !r.pendingDelete && r.team === window.__mesfrais.cloud.teamId())
        .map(r => ({n: r.fileName, a: r.amount, by: r.addedBy, s: r.sync || null, m: r.merchant, d: r.date}))""")


def fill_account(page, email, pw='motdepasse1'):
    page.fill('#dlg-f-email', email)
    page.fill('#dlg-f-password', pw)
    if page.locator('#dlg-f-password2').count():
        page.fill('#dlg-f-password2', pw)


def login(page, email, pw='motdepasse1'):
    page.click('#tm-login')
    page.wait_for_selector('#dlg-f-email')
    page.fill('#dlg-f-email', email)
    page.fill('#dlg-f-password', pw)
    page.click('#dlg-buttons button:has-text("Se connecter")')


def add_photo(page, name, input_id='#in-camera'):
    page.set_input_files(input_id, os.path.join(FIX, name))
    page.wait_for_selector('#review:not([hidden])')
    wait_item_ready(page)
    save_current(page)


with sync_playwright() as p:
    mock('?reset=1')
    browser = p.chromium.launch()

    # ---------- 1. Aleks crée l'espace sur son téléphone ----------
    print('1. création de l\'espace')
    ca, a = new_device(p, browser, 'phone', 'aleks-tel')
    a.goto(APP)
    a.wait_for_selector('#dialog:not([hidden])')
    shot(a, '60_bienvenue_espace')
    a.click('#dlg-buttons button:has-text("Créer l\'espace")')
    a.wait_for_selector('#dlg-f-team')
    a.fill('#dlg-f-team', 'Dupont Rénovation Sàrl')
    a.fill('#dlg-f-name', 'Aleks')
    fill_account(a, 'Aleks@Exemple.ch')
    a.fill('#dlg-f-password2', 'autre-chose')
    a.click('#dlg-buttons button:has-text("Créer l\'espace")')
    check('pas identiques' in a.inner_text('#dlg-error'), 'mots de passe différents refusés')
    fill_account(a, 'Aleks@Exemple.ch')
    shot(a, '61_creer_espace')
    a.click('#dlg-buttons button:has-text("Créer l\'espace")')
    a.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("invitez")', timeout=15000)
    code = a.inner_text('.invite-code').replace('-', '').strip()
    check(len(code) == 12, f'code d\'invitation : {code}')
    check(a.locator('.qr svg').count() == 1, 'QR code affiché')
    shot(a, '62_inviter')
    a.click('#dlg-buttons button:has-text("Fermer")')
    check(a.is_visible('#team-bar') and 'Dupont' in a.inner_text('#team-name'), 'barre de l\'espace visible')
    t = mock()['teams']
    check(len(t) == 1 and t[0]['name'] == 'Dupont Rénovation Sàrl', 'espace créé sur le serveur')
    check(len((t[0]['settings'] or {}).get('categories') or []) == 10, 'catégories partagées envoyées')
    accs = mock()['accounts']
    check(len(accs) == 1 and accs[0]['email'] == 'aleks@exemple.ch' and accs[0]['is_admin'], f'compte d\'Aleks créé : {accs}')

    # ---------- 2. Aleks photographie un ticket ----------
    print('2. ticket d\'Aleks')
    add_photo(a, 'migros.jpg')
    a.wait_for_function('() => window.__mesfrais.cloud.getStatus().state === "ok" && window.__mesfrais.cloud.getStatus().pending === 0', timeout=15000)
    m = mock()
    check(len(m['receipts']) == 1 and m['receipts'][0]['file_name'] == '17.02.2026_1.jpg', f"ticket sur le serveur : {[r['file_name'] for r in m['receipts']]}")
    check(any(k.endswith('/file.jpg') for k in m['storage']) and any(k.endswith('/thumb.jpg') for k in m['storage']), f'photo + vignette envoyées : {m["storage"]}')
    check(a.inner_text('#sync-pill') == 'À jour', f'état : {a.inner_text("#sync-pill")}')
    shot(a, '63_accueil_espace')

    # ---------- 3. Marc rejoint avec le lien ----------
    print('3. Marc rejoint')
    cm, mc = new_device(p, browser, 'phone', 'marc-tel')
    mc.goto(APP + '#rejoindre=' + code)
    mc.wait_for_selector('#dlg-f-code')
    mc.wait_for_selector('#dlg-h-code.is-ok', timeout=8000)
    check('Dupont' in mc.inner_text('#dlg-h-code'), 'nom de l\'espace trouvé avec le code')
    mc.fill('#dlg-f-name', 'Marc')
    fill_account(mc, 'marc@exemple.ch')
    shot(mc, '64_rejoindre')
    mc.click('#dlg-buttons button:has-text("Rejoindre")')
    mc.wait_for_selector('#busy', state='hidden', timeout=15000)
    mc.wait_for_timeout(600)
    r = receipts(mc)
    check(len(r) == 1 and r[0]['by'] == 'Aleks', f'Marc voit le ticket d\'Aleks : {r}')
    check('par Aleks' in mc.inner_text('#list'), 'mention « par Aleks » dans la liste')
    mc.wait_for_function("() => { const i = document.querySelector('img.row-thumb'); return i && i.src && i.naturalWidth > 0; }", timeout=8000)
    check('#rejoindre' not in mc.url, 'lien nettoyé après avoir rejoint')

    # ---------- 4. Marc ajoute 2 tickets, dont un le même jour qu'Aleks ----------
    print('4. tickets de Marc')
    mc.set_input_files('#in-files', [os.path.join(FIX, 'restaurant.jpg'), os.path.join(FIX, 'scan_3_tickets.pdf')])
    mc.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("3 pages")', timeout=20000)
    mc.click('#dlg-buttons button:has-text("Chaque page")')
    mc.wait_for_selector('#review:not([hidden])')
    n = 0
    while mc.is_visible('#review') and n < 6:
        wait_item_ready(mc)
        name = mc.evaluate('() => window.__mesfrais.state.queue[window.__mesfrais.state.qi].name')
        if 'page 2' in name or 'page 3' in name:
            mc.click('#rv-skip')
            mc.wait_for_timeout(300)
        else:
            save_current(mc)
        n += 1
    mc.wait_for_function('() => window.__mesfrais.cloud.getStatus().pending === 0 && window.__mesfrais.cloud.getStatus().state === "ok"', timeout=20000)
    names = sorted(x['file_name'] for x in mock()['receipts'])
    print('   serveur :', names)
    check(names == ['03.03.2026_1.jpg', '17.02.2026_1.jpg', '17.02.2026_2.pdf'], f'numéros attribués sans doublon : {names}')

    # ---------- 5. Aleks voit les tickets de Marc ----------
    print('5. synchronisation chez Aleks')
    a.click('#sync-pill')
    a.wait_for_timeout(800)
    r = receipts(a)
    check(len(r) == 3 and sorted(x['by'] for x in r) == ['Aleks', 'Marc', 'Marc'], f'Aleks voit tout : {r}')

    # ---------- 6. Le PC d'Aleks : un ticket local, puis rejoint l'espace ----------
    print('6. PC d\'Aleks')
    cb, b = new_device(p, browser, 'pc', 'aleks-pc')
    b.goto(APP)
    b.wait_for_selector('#dialog:not([hidden])')
    b.click('#dlg-buttons button:has-text("Commencer")')
    b.set_input_files('#in-files', os.path.join(FIX, 'shell.jpg'))
    b.wait_for_selector('#review:not([hidden])')
    wait_item_ready(b)
    save_current(b)
    b.click('#btn-settings')
    b.wait_for_selector('#settings:not([hidden])')
    shot(b, '65_reglages_sans_espace')
    login(b, 'aleks@exemple.ch', 'mauvais-mdp')
    b.wait_for_function("() => document.getElementById('dlg-error').textContent.includes('incorrect')", timeout=8000)
    check(True, 'mauvais mot de passe refusé')
    b.fill('#dlg-f-email', ' ALEKS@exemple.ch ')
    b.fill('#dlg-f-password', 'motdepasse1')
    b.click('#dlg-buttons button:has-text("Se connecter")')
    b.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Ajouter vos tickets")', timeout=15000)
    b.click('#dlg-buttons button:has-text("Oui, les ajouter")')
    b.wait_for_function("() => window.__mesfrais.state.receipts.filter(r => r.team && !r.pendingDelete).length === 4 && window.__mesfrais.cloud.getStatus().pending === 0", timeout=20000)
    b.wait_for_selector('#busy', state='hidden', timeout=20000)
    r = receipts(b)
    check(len(r) == 4, f'le PC voit 4 tickets : {[x["n"] for x in r]}')
    check(len(mock()['receipts']) == 4, 'le ticket du PC est envoyé dans l\'espace')
    b.wait_for_timeout(300)
    shot(b, '66_reglages_espace')
    members = b.inner_text('.st-members')
    check('Marc' in members and members.count('Aleks') == 1 and '2 appareils' in members, f'membres (Aleks = 1 compte, 2 appareils) : {members!r}')
    check(b.is_visible('#tm-rotate'), 'le PC a les droits de responsable grâce au compte')
    check('aleks@exemple.ch' in b.inner_text('#st-team'), 'e-mail du compte affiché')
    b.click('#st-close')

    # Excel commun + photos de tout le monde
    with b.expect_download() as d:
        b.click('#btn-excel')
    xl = os.path.join(OUT, 'Frais_2026_espace.xlsx')
    d.value.save_as(xl)
    ws = openpyxl.load_workbook(xl)['Frais 2026']
    head = [c.value for c in ws[4]]
    check(head[-1] == 'Ajouté par', f'colonne « Ajouté par » : {head}')
    rows = [[c.value for c in row] for row in ws.iter_rows(min_row=5, max_row=8)]
    check(sorted((x[9], x[10]) for x in rows) == [('03.03.2026_1.jpg', 'Marc'), ('05.03.2026_1.jpg', 'Aleks'), ('17.02.2026_1.jpg', 'Aleks'), ('17.02.2026_2.pdf', 'Marc')],
          f'lignes Excel : {[(x[9], x[10]) for x in rows]}')
    check(ws['A1'].value.endswith('Dupont Rénovation Sàrl'), f'titre : {ws["A1"].value}')
    with b.expect_download(timeout=30000) as d:
        b.click('#btn-zip')
    zpath = os.path.join(OUT, 'Frais_2026_espace_photos.zip')
    d.value.save_as(zpath)
    z = zipfile.ZipFile(zpath)
    photos = sorted(n for n in z.namelist() if n.startswith('Photos_2026/') and not n.endswith('/'))
    check(photos == ['Photos_2026/03.03.2026_1.jpg', 'Photos_2026/05.03.2026_1.jpg', 'Photos_2026/17.02.2026_1.jpg', 'Photos_2026/17.02.2026_2.pdf'], f'ZIP : {photos}')
    sizes = {n: z.getinfo(n).file_size for n in photos}
    check(all(v > 1000 for v in sizes.values()), f'photos complètes dans le ZIP : {sizes}')
    check(z.read('Photos_2026/17.02.2026_2.pdf')[:4] == b'%PDF', 'le PDF de Marc est un vrai PDF')

    # ---------- 7. Marc hors connexion ----------
    print('7. hors connexion')
    CUT.add(id(cm))
    add_photo(mc, 'parking.jpg')
    mc.wait_for_timeout(1500)
    pill = mc.inner_text('#sync-pill')
    check('Hors connexion' in pill and '1 en attente' in pill, f'état hors connexion : {pill!r}')
    check('À envoyer' in mc.inner_text('#list'), 'ticket marqué « À envoyer »')
    shot(mc, '67_hors_connexion')
    check(len(mock()['receipts']) == 4, 'rien envoyé pendant la coupure')
    CUT.discard(id(cm))
    mc.evaluate('() => window.dispatchEvent(new Event("online"))')
    mc.wait_for_function('() => window.__mesfrais.cloud.getStatus().pending === 0 && window.__mesfrais.cloud.getStatus().state === "ok"', timeout=20000)
    check(len(mock()['receipts']) == 5, 'envoyé au retour de la connexion')

    # ---------- 8. Aleks modifie le ticket de Marc (tout le monde peut tout modifier) ----------
    print('8. modification croisée')
    sync(a)
    a.click('.row:has-text("Parking")')
    a.wait_for_selector('#review:not([hidden])')
    a.wait_for_function("() => !document.getElementById('rv-img').hidden", timeout=10000)
    check('Ajouté par Marc' in a.inner_text('#rv-status'), 'on voit qui a ajouté le ticket')
    shot(a, '68_ticket_de_marc')
    a.fill('#f-amount', '14.00')
    a.dispatch_event('#f-amount', 'input')
    a.click('#rv-save')
    a.wait_for_selector('#review', state='hidden')
    for _ in range(50):
        if any((x.get('merchant') or '').startswith('Parking') and float(x['amount']) == 14.0 for x in mock()['receipts']):
            break
        time.sleep(0.2)
    sync(mc)
    park = [x for x in receipts(mc) if x['m'].startswith('Parking')]
    check(park and park[0]['a'] == 14.0, f'Marc voit le nouveau montant : {park}')

    # ---------- 9. Marc supprime un ticket ----------
    print('9. suppression')
    mc.click('.row:has-text("Café du Marché")')
    mc.wait_for_selector('#review:not([hidden])')
    mc.click('#rv-delete')
    mc.wait_for_selector('#review', state='hidden')
    mc.evaluate('() => window.__mesfrais.cloud.syncNow()')
    mc.wait_for_function('() => window.__mesfrais.cloud.getStatus().pending === 0', timeout=15000)
    sync(a)
    check(not any(x['m'].startswith('Café') for x in receipts(a)), 'supprimé aussi chez Aleks')

    # ---------- 10. Aleks change le code et retire Marc ----------
    print('10. code et membres')
    a.click('#btn-settings')
    a.wait_for_selector('#tm-rotate')
    a.click('#tm-rotate')
    a.click('#dlg-buttons button:has-text("Changer le code")')
    a.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("Inviter")')
    new_code = a.inner_text('.invite-code').replace('-', '')
    check(new_code != code, 'nouveau code')
    a.click('#dlg-buttons button:has-text("Fermer")')
    a.locator('.st-members li:has-text("Marc") [data-admin]').click()
    a.click('#dlg-buttons button:has-text("Nommer responsable")')
    a.wait_for_timeout(600)
    check([x for x in mock()['accounts'] if x['name'] == 'Marc'][0]['is_admin'], 'Marc nommé responsable')
    check('responsable' in a.locator('.st-members li:has-text("Marc")').inner_text(), 'étiquette responsable pour Marc')
    a.locator('.st-members li:has-text("Marc") [data-admin]').click()
    a.click('#dlg-buttons button:has-text("Retirer les droits")')
    a.wait_for_timeout(600)
    check(not [x for x in mock()['accounts'] if x['name'] == 'Marc'][0]['is_admin'], 'droits de Marc retirés')
    a.locator('.st-members li:has-text("Marc") [data-reset]').click()
    a.fill('#dlg-f-password', 'provisoire9')
    a.click('#dlg-buttons button:has-text("Enregistrer")')
    a.wait_for_selector('#dialog', state='hidden')
    # Marc se connecte sur un 2e appareil avec le mot de passe provisoire
    cm2, mc2 = new_device(p, browser, 'pc', 'marc-pc')
    mc2.goto(APP)
    mc2.wait_for_selector('#dialog:not([hidden])')
    mc2.click('#dlg-buttons button:has-text("Se connecter")')
    mc2.wait_for_selector('#dlg-f-email')
    mc2.fill('#dlg-f-email', 'marc@exemple.ch')
    mc2.fill('#dlg-f-password', 'provisoire9')
    mc2.click('#dlg-buttons button:has-text("Se connecter")')
    mc2.wait_for_selector('#busy', state='hidden', timeout=15000)
    mc2.wait_for_timeout(600)
    check(len(receipts(mc2)) == 4 and mc2.is_visible('#team-bar'), f'Marc retrouve l\'espace sur son PC : {len(receipts(mc2))}')
    a.locator('.st-members li:has-text("Marc") [data-remove]').click()
    a.click('#dlg-buttons button:has-text("Retirer Marc")')
    a.wait_for_timeout(500)
    check('Marc' not in a.inner_text('.st-members'), 'Marc retiré de la liste')
    mc.evaluate('() => window.__mesfrais.cloud.syncNow()')
    mc.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("ne fait plus partie")', timeout=10000)
    shot(mc, '69_retire')
    mc.click('#dlg-buttons button')
    check(mc.is_hidden('#team-bar'), 'plus de barre d\'espace chez Marc')
    check(mc.evaluate('() => window.__mesfrais.state.receipts.filter(r => r.team).length') == 0, 'tickets de l\'espace retirés du téléphone de Marc')
    mc2.evaluate('() => window.__mesfrais.cloud.syncNow()')
    mc2.wait_for_selector('#dialog:not([hidden]) #dlg-title:has-text("ne fait plus partie")', timeout=10000)
    check(True, 'le PC de Marc est aussi déconnecté')
    mc.click('#btn-settings')
    login(mc, 'marc@exemple.ch', 'provisoire9')
    mc.wait_for_function("() => document.getElementById('dlg-error').textContent.includes('incorrect')", timeout=8000)
    check(True, 'compte de Marc fermé : connexion refusée')
    mc.click('#dlg-buttons button:has-text("Annuler")')

    # ancien code refusé, nouveau accepté
    cd, dpage = new_device(p, browser, 'phone', 'nouveau')
    dpage.goto(APP + '#rejoindre=' + code)
    dpage.wait_for_selector('#dlg-h-code.is-bad', timeout=8000)
    check('aucun espace' in dpage.inner_text('#dlg-h-code'), 'ancien code refusé')
    dpage.fill('#dlg-f-code', new_code)
    dpage.dispatch_event('#dlg-f-code', 'input')
    dpage.wait_for_selector('#dlg-h-code.is-ok', timeout=8000)

    # ---------- 11. Le PC quitte l'espace ----------
    print('11. quitter')
    b.click('#btn-settings')
    b.wait_for_selector('#tm-leave')
    b.click('#tm-leave')
    b.click('#dlg-buttons button:has-text("Se déconnecter")')
    b.wait_for_selector('#busy', state='hidden', timeout=10000)
    b.wait_for_timeout(400)
    check(b.is_hidden('#team-bar'), 'le PC n\'est plus dans l\'espace')
    check(b.evaluate('() => window.__mesfrais.state.receipts.length') == 0, 'données de l\'espace retirées du PC')
    check(len([x for x in mock()['receipts'] if not x['deleted']]) == 4, 'les tickets restent en ligne pour les autres')
    login(b, 'aleks@exemple.ch')
    b.wait_for_selector('#busy', state='hidden', timeout=15000)
    b.wait_for_function('() => window.__mesfrais.state.receipts.length === 4', timeout=10000)
    check(b.is_visible('#tm-rotate'), 'reconnexion : tickets et droits retrouvés')

    # ---------- 12. Ancien appareil sans compte : création du compte ----------
    print('12. créer son compte sur un appareil déjà dans l\'espace')
    dpage.click('#dlg-buttons button:has-text("Annuler")')
    dpage.evaluate("(c) => window.__mesfrais.cloud.join(c, 'Léa')", new_code)
    dpage.evaluate('() => window.__mesfrais.cloud.syncNow()')
    dpage.click('#btn-settings')
    dpage.wait_for_selector('#tm-register')
    shot(dpage, '70_creer_compte')
    check('sans compte' in dpage.inner_text('.st-members'), 'appareil marqué « sans compte »')
    dpage.click('#tm-register')
    fill_account(dpage, 'aleks@exemple.ch')
    dpage.click('#dlg-buttons button:has-text("Créer mon compte")')
    dpage.wait_for_function("() => document.getElementById('dlg-error').textContent.includes('déjà un compte')", timeout=8000)
    check(True, 'e-mail déjà utilisé refusé')
    fill_account(dpage, 'lea@exemple.ch')
    dpage.click('#dlg-buttons button:has-text("Créer mon compte")')
    dpage.wait_for_selector('#dialog', state='hidden')
    dpage.wait_for_timeout(500)
    check('lea@exemple.ch' in dpage.inner_text('#st-team') and not dpage.is_visible('#tm-register'), 'compte de Léa créé')
    shot(dpage, '71_compte_cree')
    browser.close()

# erreurs réseau voulues : coupure simulée, appareil retiré (401), ancien code (404)
errs = [e for e in console_errors if 'favicon' not in e and 'Failed to load resource' not in e]
for e in errs:
    print('  console:', e)
print('\nRÉSULTAT :', 'OK' if not problems and not errs else f'{len(problems)} problème(s), {len(errs)} erreur(s) console')
sys.exit(1 if problems or errs else 0)
