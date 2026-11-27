"""Serveur de test : sert l'appli + /__ocr (tesseract natif) qui remplace Tesseract.js (CDN inaccessible ici)."""
import json
import mimetypes
import os
import subprocess
import sys
import tempfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = sys.argv[1]
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
SCRATCH = os.environ.get('SCRATCH', tempfile.gettempdir())

mimetypes.add_type('application/manifest+json', '.webmanifest')
mimetypes.add_type('application/wasm', '.wasm')
mimetypes.add_type('text/javascript', '.js')




# ---------------------------------------------------------------------------
# Faux service en ligne (mêmes règles que la fonction Supabase « api ») pour les tests
# ---------------------------------------------------------------------------
import hashlib
import random
import threading
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs, unquote

LOCK = threading.Lock()
BASE = 'https://igbztluhosmbxwgdkmwp.supabase.co'
ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
DB = {}


def reset_mock():
    DB.clear()
    DB.update(teams={}, members={}, accounts={}, receipts={}, storage={}, tokens={}, calls=[], ai='off', ai_calls=[])


reset_mock()


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


class ApiError(Exception):
    def __init__(self, status, code, msg):
        super().__init__(msg)
        self.status, self.code, self.msg = status, code, msg


def team_out(t):
    return {k: t[k] for k in ('id', 'name', 'invite_code', 'settings', 'updated_at')}


def new_member(team_id, name, admin, account_id=None):
    token = uuid.uuid4().hex + uuid.uuid4().hex
    m = dict(id=str(uuid.uuid4()), team_id=team_id, name=name, token_hash=sha(token), is_admin=admin, revoked=False, created_at=now_iso(), last_seen=None, account_id=account_id)
    DB['members'][m['id']] = m
    return token, {'id': m['id'], 'name': name, 'is_admin': admin, 'account_id': account_id}


def clean_email(v):
    e = str(v or '').strip().lower()
    if '@' not in e or '.' not in e.split('@')[-1] or ' ' in e:
        raise ApiError(400, 'email', 'Adresse e-mail invalide')
    return e


def clean_pw(v):
    p = str(v or '')
    if len(p) < 8:
        raise ApiError(400, 'password', 'Le mot de passe doit faire au moins 8 caractères')
    return p


def active_account(email):
    return next((a for a in DB['accounts'].values() if a['email'] == email and not a['revoked']), None)


def new_account(team_id, email, pw, name, admin):
    if active_account(email):
        raise ApiError(409, 'email_taken', 'Cette adresse e-mail a déjà un compte. Utilisez « Se connecter ».')
    salt = uuid.uuid4().hex
    a = dict(id=str(uuid.uuid4()), team_id=team_id, email=email, name=name, salt=salt, pw=sha(salt + pw), is_admin=admin, revoked=False, failed=0, created_at=now_iso())
    DB['accounts'][a['id']] = a
    return {'id': a['id'], 'email': email}


def admin_count(team):
    return sum(1 for a in DB['accounts'].values() if a['team_id'] == team and not a['revoked'] and a['is_admin']) + sum(
        1 for x in DB['members'].values() if x['team_id'] == team and not x['revoked'] and x['is_admin'] and not x.get('account_id'))


def clean(v, n):
    s = ' '.join(str(v or '').split())[:n]
    if not s:
        raise ApiError(400, 'name', 'Nom manquant')
    return s


def norm(c):
    return ''.join(ch for ch in str(c or '').upper() if ch.isalnum())


def paths(team, rid, ext):
    return {'file': f'{team}/{rid}/file.{ext}', 'thumb': f'{team}/{rid}/thumb.jpg', 'preview': f'{team}/{rid}/preview.jpg'}


def api(action, body, token):
    DB['calls'].append(action)
    T, M, R = DB['teams'], DB['members'], DB['receipts']
    if action == 'peek':
        t = next((t for t in T.values() if t['invite_code'] == norm(body.get('code'))), None)
        if not t:
            raise ApiError(404, 'code', 'Code inconnu')
        return {'teamName': t['name']}
    if action == 'create':
        tn, mn = clean(body.get('teamName'), 80), clean(body.get('memberName'), 60)
        t = dict(id=str(uuid.uuid4()), name=tn, invite_code=''.join(random.choice(ALPHA) for _ in range(12)), settings=body.get('settings') or {}, updated_at=now_iso())
        email = pw = None
        if 'email' in body:
            email, pw = clean_email(body.get('email')), clean_pw(body.get('password'))
            if active_account(email):
                raise ApiError(409, 'email_taken', 'Cette adresse e-mail a déjà un compte. Utilisez « Se connecter ».')
        T[t['id']] = t
        acc = new_account(t['id'], email, pw, mn, True) if email else None
        tok, mem = new_member(t['id'], mn, True, acc['id'] if acc else None)
        return {'token': tok, 'team': team_out(t), 'member': mem, 'account': acc}
    if action == 'join':
        mn = clean(body.get('memberName'), 60)
        t = next((t for t in T.values() if t['invite_code'] == norm(body.get('code'))), None)
        if not t:
            raise ApiError(404, 'code', 'Code inconnu')
        acc = new_account(t['id'], clean_email(body.get('email')), clean_pw(body.get('password')), mn, False) if 'email' in body else None
        tok, mem = new_member(t['id'], mn, False, acc['id'] if acc else None)
        return {'token': tok, 'team': team_out(t), 'member': mem, 'account': acc}
    if action == 'login':
        a = active_account(clean_email(body.get('email')))
        if not a or a['pw'] != sha(a['salt'] + str(body.get('password') or '')):
            if a:
                a['failed'] += 1
            raise ApiError(401, 'login', 'E-mail ou mot de passe incorrect')
        tok, mem = new_member(a['team_id'], a['name'], a['is_admin'], a['id'])
        return {'token': tok, 'team': team_out(T[a['team_id']]), 'member': mem, 'account': {'id': a['id'], 'email': a['email']}}
    m = next((m for m in M.values() if m['token_hash'] == sha(token or '')), None)
    if not m or m['revoked']:
        raise ApiError(401, 'auth', "Cet appareil ne fait plus partie de l'espace")
    A = DB['accounts']
    if m.get('account_id'):
        a = A.get(m['account_id'])
        if not a or a['revoked']:
            raise ApiError(401, 'auth', "Ce compte ne fait plus partie de l'espace")
        m['name'], m['is_admin'] = a['name'], a['is_admin']
    m['last_seen'] = now_iso()
    team = m['team_id']
    if action == 'sync':
        rows = sorted((r for r in R.values() if r['team_id'] == team), key=lambda r: r['updated_at'])
        since = body.get('since')
        if since:
            lim = (datetime.fromisoformat(since.replace('Z', '+00:00')) - timedelta(minutes=2)).isoformat()
            rows = [r for r in rows if r['updated_at'] > lim]
        mem = [dict({k: x[k] for k in ('id', 'name', 'is_admin', 'created_at', 'last_seen')}, account_id=x.get('account_id')) for x in M.values() if x['team_id'] == team and not x['revoked']]
        accs = [{k: a[k] for k in ('id', 'name', 'email', 'is_admin', 'created_at')} for a in A.values() if a['team_id'] == team and not a['revoked']]
        mine = A.get(m.get('account_id')) if m.get('account_id') else None
        me = {'id': m['id'], 'name': m['name'], 'is_admin': m['is_admin'], 'account': {'id': mine['id'], 'email': mine['email']} if mine else None}
        return {'now': now_iso(), 'features': {'ai': DB['ai'] != 'off'}, 'team': team_out(T[team]), 'members': mem, 'accounts': accs, 'me': me, 'receipts': rows}
    if action == 'upload_urls':
        rid, ext = body.get('id'), str(body.get('ext') or '').lower()
        ex = R.get(rid)
        if ex and ex['team_id'] != team:
            raise ApiError(403, 'forbidden', 'Interdit')
        p = paths(team, rid, ex['ext'] if ex else ext)
        out = {}
        for k in ['file', 'thumb'] + (['preview'] if body.get('preview') else []):
            tk = uuid.uuid4().hex
            DB['tokens'][tk] = p[k]
            out[k] = f"{BASE}/storage/v1/object/upload/sign/tickets/{p[k]}?token={tk}"
        return {'urls': out}
    if action == 'save':
        r = body.get('receipt') or {}
        rid, date = r.get('id'), r.get('date')
        old = R.get(rid)
        if old and old['team_id'] != team:
            raise ApiError(403, 'forbidden', 'Interdit')
        ext = old['ext'] if old else (r.get('ext') or 'jpg').lower()
        if old and old['date'] == date:
            seq = old['seq']
        else:
            seq = max([x['seq'] for x in R.values() if x['team_id'] == team and x['date'] == date and x['id'] != rid] or [0]) + 1
        y, mo, d = date.split('-')
        row = dict(old or {})
        row.update(id=rid, team_id=team, date=date, seq=seq, ext=ext, file_name=f'{d}.{mo}.{y}_{seq}.{ext}')
        for k in ('merchant', 'amount', 'vat', 'currency', 'category', 'payment', 'note'):
            row[k] = r.get(k) if r.get(k) not in ('',) else None
        for k in ('mime', 'size', 'pages', 'source', 'original_name'):
            if not old:
                row[k] = r.get(k)
        row['has_file'] = bool((old or {}).get('has_file')) or bool(r.get('has_file'))
        row['has_preview'] = bool((old or {}).get('has_preview')) or bool(r.get('has_preview'))
        if not old:
            row['added_by'] = m['id']
            row['added_by_name'] = m['name']
            row['created_at'] = r.get('created_at') or now_iso()
        row['updated_by_name'] = m['name']
        row['deleted'] = False
        row['updated_at'] = now_iso()
        R[rid] = row
        return {'receipt': row}
    if action in ('delete', 'restore'):
        row = R.get(body.get('id'))
        if not row or row['team_id'] != team:
            raise ApiError(404, 'id', 'Ticket inconnu')
        row.update(deleted=(action == 'delete'), updated_at=now_iso(), updated_by_name=m['name'])
        return {'receipt': row}
    if action == 'download_urls':
        kind = body.get('kind') if body.get('kind') in ('file', 'thumb', 'preview') else 'file'
        urls = {}
        for rid in body.get('ids') or []:
            row = R.get(rid)
            if row and row['team_id'] == team:
                p = paths(team, rid, row['ext'])[kind]
                if p in DB['storage']:
                    tk = uuid.uuid4().hex
                    DB['tokens'][tk] = p
                    urls[rid] = f"{BASE}/storage/v1/object/sign/tickets/{p}?token={tk}"
        return {'urls': urls}
    if action == 'update_team':
        t = T[team]
        s = dict(t['settings'] or {})
        inc = body.get('settings') or {}
        if isinstance(inc.get('currency'), str):
            s['currency'] = inc['currency']
        if isinstance(inc.get('categories'), list):
            s['categories'] = inc['categories']
        if isinstance(inc.get('learned'), dict):
            s['learned'] = dict(s.get('learned') or {}, **inc['learned'])
        t['settings'] = s
        if body.get('name') is not None:
            t['name'] = clean(body.get('name'), 80)
        t['updated_at'] = now_iso()
        return {'team': team_out(t)}
    if action == 'rename_me':
        n = clean(body.get('name'), 60)
        if m.get('account_id'):
            A[m['account_id']]['name'] = n
            for x in M.values():
                if x.get('account_id') == m['account_id']:
                    x['name'] = n
        m['name'] = n
        return {'ok': True}
    if action == 'register':
        if m.get('account_id'):
            raise ApiError(400, 'has_account', 'Cet appareil est déjà relié à un compte')
        acc = new_account(team, clean_email(body.get('email')), clean_pw(body.get('password')), m['name'], m['is_admin'])
        m['account_id'] = acc['id']
        return {'account': acc}
    if action == 'change_password':
        a = A.get(m.get('account_id'))
        if not a:
            raise ApiError(400, 'no_account', 'Pas de compte sur cet appareil')
        a['pw'] = sha(a['salt'] + clean_pw(body.get('password')))
        return {'ok': True}
    if action in ('reset_password', 'set_admin') and not m['is_admin']:
        raise ApiError(403, 'admin', "Réservé au responsable de l'espace")
    if action == 'reset_password':
        a = A.get(body.get('accountId'))
        if not a or a['team_id'] != team or a['revoked']:
            raise ApiError(404, 'member', 'Compte introuvable')
        a['pw'] = sha(a['salt'] + clean_pw(body.get('password')))
        return {'ok': True}
    if action == 'set_admin':
        val = bool(body.get('value'))
        aid, mid = body.get('accountId'), body.get('memberId')
        if not val and ((aid and aid == m.get('account_id')) or (mid and mid == m['id']) or admin_count(team) <= 1):
            raise ApiError(400, 'last_admin', 'Il faut garder au moins un autre responsable')
        if aid:
            a = A.get(aid)
            if a and a['team_id'] == team:
                a['is_admin'] = val
                for x in M.values():
                    if x.get('account_id') == aid:
                        x['is_admin'] = val
        elif mid in M and M[mid]['team_id'] == team:
            M[mid]['is_admin'] = val
        return {'ok': True}
    if action == 'rotate_code':
        if not m['is_admin']:
            raise ApiError(403, 'admin', "Réservé au responsable de l'espace")
        T[team]['invite_code'] = ''.join(random.choice(ALPHA) for _ in range(12))
        return {'team': team_out(T[team])}
    if action == 'remove_member':
        if not m['is_admin']:
            raise ApiError(403, 'admin', "Réservé au responsable de l'espace")
        if 'accountId' in body:
            a = A.get(body.get('accountId'))
            if not a or a['team_id'] != team or a['id'] == m.get('account_id'):
                raise ApiError(400, 'member', 'Membre invalide')
            a['revoked'] = True
            for x in M.values():
                if x.get('account_id') == a['id']:
                    x['revoked'] = True
            return {'ok': True}
        x = M.get(body.get('memberId'))
        if x and x['team_id'] == team and x['id'] != m['id']:
            x['revoked'] = True
        return {'ok': True}
    if action == 'ai_read':
        imgs = body.get('images') or []
        DB['ai_calls'].append({'images': [len(x) for x in imgs], 'text': len(body.get('text') or ''), 'categories': len(body.get('categories') or []),
                               'head': [x[:12] for x in imgs]})
        if DB['ai'] == 'off':
            raise ApiError(503, 'ai_off', "La lecture par IA n'est pas activée sur le serveur")
        if DB['ai'] == 'credit':
            raise ApiError(502, 'ai_credit', 'Crédit de lecture IA épuisé')
        if body.get('text') and not imgs:
            return {'result': {'amount': 1297.2, 'currency': 'CHF', 'date': '2026-03-31', 'vat': 97.2, 'vat_rates': [8.1], 'merchant': 'Swisscom (Suisse) SA',
                               'payment': 'virement', 'category': 'informatique', 'unsure': []}}
        return {'result': {'amount': 52.0, 'currency': 'chf', 'date': '2025-02-07', 'vat': None, 'vat_rates': [], 'merchant': 'Restaurant-Pizzeria du Camp',
                           'payment': 'carte', 'category': 'repas', 'unsure': ['vat']}}
    if action == 'leave':
        m['revoked'] = True
        return {'ok': True}
    raise ApiError(400, 'action', 'Action inconnue')


CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type, x-member-token, apikey, authorization, x-client-info, x-upsert',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def _send(self, status, body, ctype='application/json'):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(200)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_PUT(self):
        u = urlparse(self.path)
        n = int(self.headers.get('Content-Length', '0'))
        data = self.rfile.read(n)
        tk = parse_qs(u.query).get('token', [''])[0]
        with LOCK:
            path = DB['tokens'].pop(tk, None)
            if not path or not u.path.endswith(path):
                return self._send(400, {'error': 'bad token'})
            DB['storage'][path] = data
        return self._send(200, {'Key': 'tickets/' + path})

    def do_GET(self):
        u = urlparse(self.path)
        if u.path.startswith('/storage/v1/object/sign/'):
            tk = parse_qs(u.query).get('token', [''])[0]
            with LOCK:
                path = DB['tokens'].get(tk)
                data = DB['storage'].get(path) if path else None
            if data is None:
                return self._send(404, {'error': 'not found'})
            return self._send(200, data, 'application/octet-stream')
        if u.path == '/__mock':
            with LOCK:
                q = parse_qs(u.query)
                if 'reset' in q:
                    reset_mock()
                if 'ai' in q:
                    DB['ai'] = q['ai'][0]
                out = {'teams': list(DB['teams'].values()), 'members': list(DB['members'].values()), 'accounts': list(DB['accounts'].values()),
                       'receipts': list(DB['receipts'].values()), 'storage': {k: len(v) for k, v in DB['storage'].items()}, 'calls': DB['calls'][-50:], 'ai_calls': DB['ai_calls']}
            return self._send(200, out)
        return super().do_GET()

    def do_POST(self):
        if self.path.startswith('/functions/v1/api'):
            n = int(self.headers.get('Content-Length', '0'))
            try:
                body = json.loads(self.rfile.read(n) or b'{}')
            except Exception:
                body = {}
            with LOCK:
                try:
                    out = api(str(body.get('action') or ''), body, self.headers.get('x-member-token'))
                    return self._send(200, out)
                except ApiError as e:
                    return self._send(e.status, {'error': e.msg, 'code': e.code})
        if not self.path.startswith('/__ocr'):
            self.send_error(404)
            return
        n = int(self.headers.get('Content-Length', '0'))
        data = self.rfile.read(n)
        psm = '4'
        if 'psm=' in self.path:
            psm = self.path.split('psm=')[1].split('&')[0] or '4'
        fd, path = tempfile.mkstemp(suffix='.png', dir=SCRATCH)
        with os.fdopen(fd, 'wb') as fh:
            fh.write(data)
        try:
            text = subprocess.run(['tesseract', path, '-', '-l', 'fra', '--psm', psm, '-c', 'preserve_interword_spaces=1'],
                                  capture_output=True, text=True, timeout=120).stdout
        finally:
            os.remove(path)
        body = json.dumps({'text': text, 'confidence': 80}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    httpd = ThreadingHTTPServer(('127.0.0.1', PORT), partial(Handler, directory=ROOT))
    print('serving', ROOT, PORT, flush=True)
    httpd.serve_forever()
