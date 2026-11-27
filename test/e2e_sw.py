"""Test du mode hors connexion (service worker) et du partage de fichiers vers l'appli (Android)."""
import os
import sys
import time

os.environ.setdefault('PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS', '1')
from playwright.sync_api import sync_playwright  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import APP, FIX, OUT, SHOTS, check, problems, routes, save_current, shot, wait_item_ready, watch, console_errors  # noqa: E402


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(**p.devices['Pixel 7'], locale='fr-CH', accept_downloads=True)
        routes(ctx)
        page = ctx.new_page()
        watch(page, 'sw')
        page.goto(APP)
        page.wait_for_selector('#dialog:not([hidden])')
        page.click('#dlg-buttons button')
        # attendre que le service worker contrôle la page
        page.wait_for_function('() => navigator.serviceWorker && navigator.serviceWorker.controller', timeout=30000)
        cached = page.evaluate("""async () => {
            const keys = await caches.keys();
            const out = {};
            for (const k of keys) out[k] = (await (await caches.open(k)).keys()).map(r => r.url.replace(location.origin, ''));
            return out;
        }""")
        for k, v in cached.items():
            print(' cache', k, len(v), 'fichiers')
        app_cache = [v for k, v in cached.items() if k.startswith('mesfrais-app-')]
        check(app_cache and any(u.endswith('/js/main.js') for u in app_cache[0]), "l'appli doit être en cache")
        rt = [v for k, v in cached.items() if k.startswith('mesfrais-runtime')]
        check(rt and any('pdf.worker.min.js' in u for u in rt[0]), 'pdf.js doit être en cache pour le hors-ligne')

        # un ticket en ligne
        page.set_input_files('#in-camera', os.path.join(FIX, 'shell.jpg'))
        page.wait_for_selector('#review:not([hidden])')
        wait_item_ready(page)
        save_current(page)

        # hors connexion : l'appli s'ouvre et l'Excel se crée
        ctx.set_offline(True)
        page.reload()
        page.wait_for_selector('#year-label')
        page.wait_for_timeout(500)
        n = page.evaluate('() => window.__mesfrais.state.receipts.length')
        check(n == 1, f'hors connexion : le ticket doit être là ({n})')
        shot(page, '30_hors_connexion')
        page.click('#btn-excel')
        page.wait_for_selector('#dialog:not([hidden])', timeout=20000)
        with page.expect_download() as d:
            page.click('#dlg-buttons button:has-text("Télécharger")')
        check(d.value.suggested_filename == 'Frais_2026.xlsx', 'Excel hors connexion')
        # une facture PDF hors connexion (lecture du texte du PDF, sans internet)
        page.set_input_files('#in-files', os.path.join(FIX, 'facture_swisscom.pdf'))
        page.wait_for_selector('#dialog:not([hidden])', timeout=20000)
        page.click('#dlg-buttons button:has-text("seul document")')
        page.wait_for_selector('#review:not([hidden])')
        st = wait_item_ready(page)
        amount = page.input_value('#f-amount')
        check(amount == '89.90', f'PDF lu hors connexion : {amount} / {st["txt"]}')
        save_current(page)
        ctx.set_offline(False)

        # partage depuis une autre appli (Android) : formulaire envoyé à ./partage
        res = page.evaluate("""async () => {
            const blob = await (await fetch('/__fixtures/parking.webp')).blob();
            const fd = new FormData();
            fd.append('files', new File([blob], 'parking.webp', { type: 'image/webp' }));
            const r = await fetch('partage', { method: 'POST', body: fd });
            return { status: r.status, redirected: r.redirected, url: r.url };
        }""")
        print(' partage :', res)
        check(res['status'] == 200, 'le service worker doit accepter le partage')
        page.goto(APP + '?partage=1')
        page.wait_for_selector('#review:not([hidden])', timeout=20000)
        wait_item_ready(page)
        amount = page.input_value('#f-amount')
        check(amount == '12.00', f'fichier partagé lu : {amount}')
        check('partage' not in page.url, "l'adresse est nettoyée")
        shot(page, '31_partage')
        save_current(page)
        n = page.evaluate('() => window.__mesfrais.state.receipts.length')
        check(n == 3, f'3 tickets attendus ({n})')
        browser.close()
    errs = [e for e in console_errors if 'favicon' not in e]
    for e in errs:
        print('  console:', e)
    print('\nRÉSULTAT :', 'OK' if not problems and not errs else f'{len(problems)} problème(s), {len(errs)} erreur(s) console')
    sys.exit(1 if problems or errs else 0)


if __name__ == '__main__':
    main()
