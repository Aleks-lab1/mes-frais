"""Mesure la précision de lecture (montant, date, TVA) de l'appli sur le banc d'essai.
Usage : python3 bench_run.py [dossier] [étiquette]"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import routes, wait_item_ready, form_values  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

D = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bench')
TAG = sys.argv[2] if len(sys.argv) > 2 else 'run'
exp = json.load(open(os.path.join(D, 'expected.json')))
only = sys.argv[3].split(',') if len(sys.argv) > 3 else None

res = {}
ok = {'amount': 0, 'date': 0, 'vat': 0}
nvat = 0
t0 = time.time()
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, is_mobile=True, has_touch=True)
    routes(ctx)
    for name, e in sorted(exp.items()):
        if only and name not in only:
            continue
        page = ctx.new_page()
        page.goto('http://127.0.0.1:8765/')
        page.wait_for_function('window.__mesfrais')
        page.evaluate("() => { window.__mesfrais.state.settings.onboarded = true; }")
        t1 = time.time()
        page.set_input_files('#in-files', os.path.join(D, name))
        try:
            wait_item_ready(page, 240)
        except Exception as ex:  # noqa: BLE001
            print(name, 'TIMEOUT', ex)
        dt = time.time() - t1
        v = form_values(page)
        calls = page.evaluate('() => window.__tessCalls || 0')
        amt = v['amount']
        try:
            amt = float(amt) if amt else None
        except ValueError:
            amt = None
        vat = v['vat']
        try:
            vat = float(vat) if vat else None
        except ValueError:
            vat = None
        good_a = amt is not None and abs(amt - e['amount']) < 0.005
        good_d = v['date'] == e['date']
        ok['amount'] += good_a
        ok['date'] += good_d
        if e.get('vat') is not None:
            nvat += 1
            ok['vat'] += vat is not None and abs(vat - e['vat']) < 0.005
        res[name] = {'amount': amt, 'date': v['date'], 'vat': vat, 'ok_amount': good_a, 'ok_date': good_d, 'secs': round(dt, 1), 'ocr_calls': calls}
        print(f"{name:20s} montant {('OK ' if good_a else 'XX ')}{amt!s:>8} (attendu {e['amount']:.2f})  date {('OK ' if good_d else 'XX ')}{v['date']:10s} (attendu {e['date']})  {dt:4.1f}s  {calls} lectures  [{e.get('font')}, w={e.get('w')}]", flush=True)
        page.close()
    b.close()
n = len(res)
print(f"\n{TAG} : montant {ok['amount']}/{n}, date {ok['date']}/{n}, TVA {ok['vat']}/{nvat}  ({time.time() - t0:.0f}s)")
json.dump(res, open(os.path.join(D, f'result_{TAG}.json'), 'w'), indent=1)
