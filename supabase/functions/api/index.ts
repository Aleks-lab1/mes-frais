// Mes Frais : service en ligne de l'espace partagé (créer/rejoindre l'espace, synchroniser les tickets).
// Chaque appareil reçoit un jeton personnel ; seule son empreinte (SHA-256) est gardée en base.
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
function secretKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
    if (keys && keys['default']) return keys['default'];
  } catch (_e) {
    /* clé historique ci-dessous */
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
}
const db = createClient(SUPABASE_URL, secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = 'tickets';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-member-token, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % 32];
  return s;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function cleanName(v: unknown, max: number): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  if (!s) throw new HttpError(400, 'name', 'Nom manquant');
  return s;
}

function normCode(v: unknown): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new HttpError(500, 'db', res.error.message);
  return res.data;
}

type Member = { id: string; team_id: string; name: string; is_admin: boolean; revoked: boolean; account_id: string | null };
type Account = { id: string; team_id: string; email: string; name: string; pass_hash: string; is_admin: boolean; revoked: boolean; failed_logins: number; locked_until: string | null };

/* ---- Comptes : e-mail + mot de passe (PBKDF2-SHA256, sel aléatoire) ---- */
const PBKDF2_ITER = 120000;
function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}
function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function pbkdf2(pw: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${b64(await pbkdf2(pw, salt, PBKDF2_ITER))}`;
}
async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const got = await pbkdf2(pw, unb64(parts[2]), parseInt(parts[1], 10));
  const want = unb64(parts[3]);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
function cleanEmail(v: unknown): string {
  const e = String(v ?? '').trim().toLowerCase();
  if (e.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, 'email', 'Adresse e-mail invalide');
  return e;
}
function cleanPassword(v: unknown): string {
  const p = String(v ?? '');
  if (p.length < 8) throw new HttpError(400, 'password', 'Le mot de passe doit faire au moins 8 caractères');
  if (p.length > 200) throw new HttpError(400, 'password', 'Mot de passe trop long');
  return p;
}
const ACCOUNT_FIELDS = 'id, team_id, email, name, pass_hash, is_admin, revoked, failed_logins, locked_until';

async function newAccount(teamId: string, email: string, password: string, name: string, isAdmin: boolean) {
  const taken = check(await db.from('accounts').select('id').eq('email', email).eq('revoked', false).maybeSingle());
  if (taken) throw new HttpError(409, 'email_taken', 'Cette adresse e-mail a déjà un compte. Utilisez « Se connecter ».');
  return check(
    await db.from('accounts').insert({ team_id: teamId, email, name, pass_hash: await hashPassword(password), is_admin: isAdmin }).select('id, email').single()
  ) as { id: string; email: string };
}

async function auth(req: Request): Promise<Member> {
  const token = req.headers.get('x-member-token') || '';
  if (token.length < 20) throw new HttpError(401, 'auth', 'Appareil non connecté');
  const hash = await sha256(token);
  const m = check(await db.from('members').select('id, team_id, name, is_admin, revoked, account_id').eq('token_hash', hash).maybeSingle()) as Member | null;
  if (!m || m.revoked) throw new HttpError(401, 'auth', 'Cet appareil ne fait plus partie de l\'espace');
  if (m.account_id) {
    const a = check(await db.from('accounts').select('name, is_admin, revoked').eq('id', m.account_id).maybeSingle()) as Pick<Account, 'name' | 'is_admin' | 'revoked'> | null;
    if (!a || a.revoked) throw new HttpError(401, 'auth', 'Ce compte ne fait plus partie de l\'espace');
    m.name = a.name;
    m.is_admin = a.is_admin;
  }
  await db.from('members').update({ last_seen: new Date().toISOString() }).eq('id', m.id);
  return m;
}

const TEAM_FIELDS = 'id, name, invite_code, settings, updated_at';

async function newMember(teamId: string, name: string, isAdmin: boolean, accountId: string | null = null) {
  const token = randomToken();
  const member = check(
    await db
      .from('members')
      .insert({ team_id: teamId, name, token_hash: await sha256(token), is_admin: isAdmin, account_id: accountId })
      .select('id, name, is_admin, account_id')
      .single()
  );
  return { token, member };
}

/** Il doit toujours rester au moins un responsable dans l'espace. */
async function adminCount(teamId: string): Promise<number> {
  const accs = check(await db.from('accounts').select('id').eq('team_id', teamId).eq('revoked', false).eq('is_admin', true)) as unknown[];
  const devs = check(await db.from('members').select('id').eq('team_id', teamId).eq('revoked', false).eq('is_admin', true).is('account_id', null)) as unknown[];
  return accs.length + devs.length;
}

function paths(team: string, id: string, ext: string) {
  return { file: `${team}/${id}/file.${ext}`, thumb: `${team}/${id}/thumb.jpg`, preview: `${team}/${id}/preview.jpg` };
}

async function ownedReceipt(m: Member, id: string) {
  if (!isUuid(id)) throw new HttpError(400, 'id', 'Ticket inconnu');
  return check(await db.from('receipts').select('id, team_id, ext').eq('id', id).maybeSingle()) as { id: string; team_id: string; ext: string } | null;
}

async function purgeOld(teamId: string) {
  // tickets supprimés depuis plus de 30 jours : on libère la place
  const limit = new Date(Date.now() - 30 * 86400000).toISOString();
  const old = check(await db.from('receipts').select('id, ext').eq('team_id', teamId).eq('deleted', true).lt('updated_at', limit).limit(50)) as { id: string; ext: string }[];
  if (!old.length) return;
  const files: string[] = [];
  old.forEach((r) => {
    const p = paths(teamId, r.id, r.ext);
    files.push(p.file, p.thumb, p.preview);
  });
  await db.storage.from(BUCKET).remove(files);
  await db.from('receipts').delete().in('id', old.map((r) => r.id));
}

/* ---- Lecture des tickets par IA (Claude Haiku 5.5) : la clé reste sur le serveur ---- */
const AI_MODEL = 'claude-haiku-5-5';
const AI_TOOL = {
  name: 'ticket',
  description: 'Informations du ticket de caisse ou de la facture, pour une note de frais.',
  input_schema: {
    type: 'object',
    properties: {
      amount: { type: ['number', 'null'], description: 'Montant TOTAL payé, TVA comprise, après rabais (pas le sous-total, pas le montant donné en espèces ni la monnaie rendue).' },
      currency: { type: ['string', 'null'], description: 'Code ISO de la devise du total : CHF, EUR, USD...' },
      date: { type: ['string', 'null'], description: "Date d'achat ou de facture au format AAAA-MM-JJ (pas l'échéance, pas la date de livraison)." },
      vat: { type: ['number', 'null'], description: "Montant total de TVA (MWST/IVA/VAT) imprimé sur le document (somme si plusieurs taux). null si aucun montant de TVA n'est imprimé : ne pas le calculer." },
      vat_rates: { type: 'array', items: { type: 'number' }, description: 'Taux de TVA imprimés, en % (ex : 8.1, 2.6).' },
      merchant: { type: ['string', 'null'], description: 'Nom court du commerçant ou du fournisseur (enseigne).' },
      payment: { type: ['string', 'null'], enum: ['carte', 'twint', 'especes', 'virement', 'autre', null], description: 'Moyen de paiement indiqué.' },
      category: { type: ['string', 'null'], description: 'Identifiant de catégorie choisi dans la liste fournie, ou null.' },
      unsure: {
        type: 'array',
        items: { type: 'string', enum: ['amount', 'date', 'vat', 'merchant'] },
        description: 'Champs illisibles, flous ou ambigus, à faire vérifier.',
      },
    },
    required: ['amount', 'currency', 'date', 'vat', 'merchant', 'payment', 'category', 'unsure'],
  },
};

async function aiRead(body: Record<string, unknown>) {
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  if (!key) throw new HttpError(503, 'ai_off', 'La lecture par IA n\'est pas activée sur le serveur');
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 2) as unknown[];
  const text = typeof body.text === 'string' ? body.text.slice(0, 20000) : '';
  let size = 0;
  for (const im of images) {
    if (typeof im !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(im.slice(0, 64))) throw new HttpError(400, 'ai_input', 'Image invalide');
    size += im.length;
  }
  if (!images.length && !text) throw new HttpError(400, 'ai_input', 'Rien à lire');
  if (size > 7_000_000) throw new HttpError(413, 'ai_input', 'Image trop grande');
  const cats = (Array.isArray(body.categories) ? body.categories : []).slice(0, 40).map((c) => {
    const o = (c || {}) as Record<string, unknown>;
    return String(o.id || '').slice(0, 40) + ' = ' + String(o.label || '').slice(0, 60);
  });
  const today = new Date().toISOString().slice(0, 10);
  const content: unknown[] = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: im } }));
  if (text) content.push({ type: 'text', text: 'Texte extrait du document PDF :\n' + text });
  content.push({
    type: 'text',
    text:
      'Lis ce ticket de caisse ou cette facture (Suisse ou pays voisin) et remplis l\'outil "ticket".\n' +
      "- Le total est le montant réellement payé, TVA comprise. S'il y a plusieurs devises, prends celle du total payé.\n" +
      "- Aujourd'hui nous sommes le " + today + ' : la date du ticket ne peut pas être dans le futur.\n' +
      '- Ne devine pas : si un chiffre est illisible, donne ta meilleure lecture et ajoute le champ dans "unsure".\n' +
      '- Si le document n\'est pas un ticket ni une facture, mets tous les champs à null.\n' +
      'Catégories possibles (identifiant = libellé) :\n' + (cats.length ? cats.join('\n') : 'aucune'),
  });
  let r: Response;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 800,
        tools: [AI_TOOL],
        tool_choice: { type: 'tool', name: 'ticket' },
        messages: [{ role: 'user', content }],
      }),
    });
  } catch (_e) {
    throw new HttpError(502, 'ai_error', 'Service de lecture injoignable');
  }
  const data = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok) {
    const msg = String(((data && (data.error as Record<string, unknown>)) || {}).message || '');
    console.error('IA', r.status, msg);
    if (r.status === 401 || r.status === 403) throw new HttpError(502, 'ai_key', 'Clé de lecture IA refusée');
    if (/credit|balance|billing|quota/i.test(msg)) throw new HttpError(502, 'ai_credit', 'Crédit de lecture IA épuisé');
    if (r.status === 429 || r.status === 529) throw new HttpError(503, 'ai_busy', 'Service de lecture occupé');
    throw new HttpError(502, 'ai_error', 'La lecture par IA a échoué');
  }
  const blocks = ((data && data.content) || []) as { type: string; input?: unknown }[];
  const tu = blocks.find((b) => b.type === 'tool_use');
  if (!tu || !tu.input) throw new HttpError(502, 'ai_error', 'Réponse de lecture illisible');
  return { result: tu.input, usage: data && data.usage };
}

const RECEIPT_KEYS = ['id', 'date', 'ext', 'merchant', 'amount', 'vat', 'currency', 'category', 'payment', 'note', 'mime', 'size', 'pages', 'source', 'original_name', 'has_file', 'has_preview', 'created_at'];

async function handle(action: string, body: Record<string, unknown>, req: Request) {
  switch (action) {
    case 'peek': {
      const code = normCode(body.code);
      const t = check(await db.from('teams').select('name').eq('invite_code', code).maybeSingle()) as { name: string } | null;
      if (!t) throw new HttpError(404, 'code', 'Code inconnu');
      return { teamName: t.name };
    }
    case 'create': {
      const teamName = cleanName(body.teamName, 80);
      const memberName = cleanName(body.memberName, 60);
      const settings = typeof body.settings === 'object' && body.settings ? body.settings : {};
      let email = '';
      let password = '';
      if (body.email !== undefined) {
        email = cleanEmail(body.email);
        password = cleanPassword(body.password);
        const taken = check(await db.from('accounts').select('id').eq('email', email).eq('revoked', false).maybeSingle());
        if (taken) throw new HttpError(409, 'email_taken', 'Cette adresse e-mail a déjà un compte. Utilisez « Se connecter ».');
      }
      let team = null;
      for (let i = 0; i < 5 && !team; i++) {
        const res = await db.from('teams').insert({ name: teamName, invite_code: randomCode(), settings }).select(TEAM_FIELDS).single();
        if (!res.error) team = res.data;
      }
      if (!team) throw new HttpError(500, 'db', 'Création impossible');
      const account = email ? await newAccount(team.id, email, password, memberName, true) : null;
      const { token, member } = await newMember(team.id, memberName, true, account ? account.id : null);
      return { token, team, member, account };
    }
    case 'join': {
      const code = normCode(body.code);
      const memberName = cleanName(body.memberName, 60);
      const team = check(await db.from('teams').select(TEAM_FIELDS).eq('invite_code', code).maybeSingle());
      if (!team) throw new HttpError(404, 'code', 'Code inconnu');
      const teamId = (team as { id: string }).id;
      let account = null;
      if (body.email !== undefined) account = await newAccount(teamId, cleanEmail(body.email), cleanPassword(body.password), memberName, false);
      const { token, member } = await newMember(teamId, memberName, false, account ? account.id : null);
      return { token, team, member, account };
    }
    case 'login': {
      const email = cleanEmail(body.email);
      const password = String(body.password ?? '');
      const a = check(await db.from('accounts').select(ACCOUNT_FIELDS).eq('email', email).eq('revoked', false).maybeSingle()) as Account | null;
      const bad = new HttpError(401, 'login', 'E-mail ou mot de passe incorrect');
      if (!a) {
        await hashPassword(password); // même durée de réponse qu'avec un compte existant
        throw bad;
      }
      if (a.locked_until && new Date(a.locked_until).getTime() > Date.now()) {
        throw new HttpError(429, 'locked', 'Trop d\'essais. Réessayez dans quelques minutes.');
      }
      if (!(await checkPassword(password, a.pass_hash))) {
        const n = (a.failed_logins || 0) + 1;
        await db
          .from('accounts')
          .update(n >= 5 ? { failed_logins: 0, locked_until: new Date(Date.now() + 10 * 60000).toISOString() } : { failed_logins: n })
          .eq('id', a.id);
        throw bad;
      }
      await db.from('accounts').update({ failed_logins: 0, locked_until: null }).eq('id', a.id);
      const team = check(await db.from('teams').select(TEAM_FIELDS).eq('id', a.team_id).single());
      const { token, member } = await newMember(a.team_id, a.name, a.is_admin, a.id);
      return { token, team, member, account: { id: a.id, email: a.email } };
    }
  }

  const m = await auth(req);
  switch (action) {
    case 'sync': {
      const team = check(await db.from('teams').select(TEAM_FIELDS).eq('id', m.team_id).single());
      const members = check(
        await db.from('members').select('id, name, is_admin, created_at, last_seen, account_id').eq('team_id', m.team_id).eq('revoked', false).order('created_at')
      );
      const accounts = check(await db.from('accounts').select('id, name, email, is_admin, created_at').eq('team_id', m.team_id).eq('revoked', false).order('created_at'));
      let myAccount = null;
      if (m.account_id) myAccount = (accounts as { id: string; email: string }[]).find((a) => a.id === m.account_id) || null;
      let q = db.from('receipts').select('*').eq('team_id', m.team_id).order('updated_at').limit(5000);
      const since = typeof body.since === 'string' && body.since ? new Date(body.since) : null;
      // 2 minutes de recouvrement : aucune modification ne peut être manquée
      if (since && !isNaN(since.getTime())) q = q.gt('updated_at', new Date(since.getTime() - 120000).toISOString());
      const receipts = check(await q);
      if (Math.random() < 0.05) purgeOld(m.team_id).catch(() => {});
      return {
        now: new Date().toISOString(),
        features: { ai: !!Deno.env.get('ANTHROPIC_API_KEY') },
        team,
        members,
        accounts,
        me: { id: m.id, name: m.name, is_admin: m.is_admin, account: myAccount ? { id: myAccount.id, email: myAccount.email } : null },
        receipts,
      };
    }
    case 'upload_urls': {
      const id = String(body.id || '');
      const ext = String(body.ext || '').toLowerCase();
      if (!isUuid(id) || !/^[a-z0-9]{2,5}$/.test(ext)) throw new HttpError(400, 'id', 'Ticket invalide');
      const existing = await ownedReceipt(m, id);
      if (existing && existing.team_id !== m.team_id) throw new HttpError(403, 'forbidden', 'Interdit');
      const p = paths(m.team_id, id, existing ? existing.ext : ext);
      const kinds = ['file', 'thumb'].concat(body.preview ? ['preview'] : []) as ('file' | 'thumb' | 'preview')[];
      const out: Record<string, string> = {};
      for (const k of kinds) {
        const r = await db.storage.from(BUCKET).createSignedUploadUrl(p[k], { upsert: true });
        if (r.error || !r.data) throw new HttpError(500, 'storage', r.error ? r.error.message : 'stockage');
        out[k] = r.data.signedUrl;
      }
      return { urls: out };
    }
    case 'save': {
      const r = (body.receipt || {}) as Record<string, unknown>;
      if (!isUuid(r.id) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date || ''))) throw new HttpError(400, 'receipt', 'Ticket invalide');
      const existing = await ownedReceipt(m, r.id as string);
      if (existing && existing.team_id !== m.team_id) throw new HttpError(403, 'forbidden', 'Interdit');
      const p: Record<string, unknown> = {};
      RECEIPT_KEYS.forEach((k) => {
        if (r[k] !== undefined && r[k] !== null && r[k] !== '') p[k] = r[k];
      });
      const row = check(await db.rpc('save_receipt', { p_team: m.team_id, p_member: m.id, p_member_name: m.name, p }));
      return { receipt: row };
    }
    case 'delete':
    case 'restore': {
      const id = String(body.id || '');
      const existing = await ownedReceipt(m, id);
      if (!existing || existing.team_id !== m.team_id) throw new HttpError(404, 'id', 'Ticket inconnu');
      const row = check(
        await db.from('receipts').update({ deleted: action === 'delete', updated_at: new Date().toISOString(), updated_by_name: m.name }).eq('id', id).select('*').single()
      );
      return { receipt: row };
    }
    case 'download_urls': {
      const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).filter(isUuid).slice(0, 500) : [];
      const kind = ['file', 'thumb', 'preview'].includes(String(body.kind)) ? (String(body.kind) as 'file' | 'thumb' | 'preview') : 'file';
      if (!ids.length) return { urls: {} };
      const rows = check(await db.from('receipts').select('id, ext').eq('team_id', m.team_id).in('id', ids)) as { id: string; ext: string }[];
      const list = rows.map((r) => ({ id: r.id, path: paths(m.team_id, r.id, r.ext)[kind] }));
      const urls: Record<string, string> = {};
      if (list.length) {
        const res = await db.storage.from(BUCKET).createSignedUrls(list.map((x) => x.path), 3600);
        if (res.error) throw new HttpError(500, 'storage', res.error.message);
        (res.data || []).forEach((d, i) => {
          if (d && d.signedUrl && !d.error) urls[list[i].id] = d.signedUrl;
        });
      }
      return { urls };
    }
    case 'update_team': {
      const team = check(await db.from('teams').select('name, settings').eq('id', m.team_id).single()) as { name: string; settings: Record<string, unknown> };
      const s = { ...(team.settings || {}) } as Record<string, unknown>;
      const inc = (body.settings || {}) as Record<string, unknown>;
      if (typeof inc.currency === 'string') s.currency = inc.currency.slice(0, 5);
      if (Array.isArray(inc.categories)) s.categories = inc.categories.slice(0, 60);
      if (inc.learned && typeof inc.learned === 'object') s.learned = { ...((s.learned as object) || {}), ...(inc.learned as object) };
      const upd: Record<string, unknown> = { settings: s, updated_at: new Date().toISOString() };
      if (body.name !== undefined) upd.name = cleanName(body.name, 80);
      const row = check(await db.from('teams').update(upd).eq('id', m.team_id).select(TEAM_FIELDS).single());
      return { team: row };
    }
    case 'rename_me': {
      const name = cleanName(body.name, 60);
      if (m.account_id) {
        check(await db.from('accounts').update({ name }).eq('id', m.account_id));
        check(await db.from('members').update({ name }).eq('account_id', m.account_id));
      } else check(await db.from('members').update({ name }).eq('id', m.id));
      return { ok: true };
    }
    case 'rotate_code': {
      if (!m.is_admin) throw new HttpError(403, 'admin', 'Réservé au responsable de l\'espace');
      for (let i = 0; i < 5; i++) {
        const res = await db.from('teams').update({ invite_code: randomCode(), updated_at: new Date().toISOString() }).eq('id', m.team_id).select(TEAM_FIELDS).single();
        if (!res.error) return { team: res.data };
      }
      throw new HttpError(500, 'db', 'Impossible de changer le code');
    }
    case 'remove_member': {
      if (!m.is_admin) throw new HttpError(403, 'admin', 'Réservé au responsable de l\'espace');
      if (body.accountId !== undefined) {
        const aid = String(body.accountId || '');
        if (!isUuid(aid) || aid === m.account_id) throw new HttpError(400, 'member', 'Membre invalide');
        check(await db.from('accounts').update({ revoked: true }).eq('id', aid).eq('team_id', m.team_id));
        check(await db.from('members').update({ revoked: true }).eq('account_id', aid).eq('team_id', m.team_id));
        return { ok: true };
      }
      const id = String(body.memberId || '');
      if (!isUuid(id) || id === m.id) throw new HttpError(400, 'member', 'Membre invalide');
      check(await db.from('members').update({ revoked: true }).eq('id', id).eq('team_id', m.team_id));
      return { ok: true };
    }
    case 'register': {
      if (m.account_id) throw new HttpError(400, 'has_account', 'Cet appareil est déjà relié à un compte');
      const account = await newAccount(m.team_id, cleanEmail(body.email), cleanPassword(body.password), m.name, m.is_admin);
      check(await db.from('members').update({ account_id: account.id }).eq('id', m.id));
      return { account };
    }
    case 'change_password': {
      if (!m.account_id) throw new HttpError(400, 'no_account', 'Pas de compte sur cet appareil');
      check(await db.from('accounts').update({ pass_hash: await hashPassword(cleanPassword(body.password)) }).eq('id', m.account_id));
      return { ok: true };
    }
    case 'reset_password': {
      if (!m.is_admin) throw new HttpError(403, 'admin', 'Réservé au responsable de l\'espace');
      const aid = String(body.accountId || '');
      if (!isUuid(aid)) throw new HttpError(400, 'member', 'Compte invalide');
      const pw = await hashPassword(cleanPassword(body.password));
      const rows = check(
        await db.from('accounts').update({ pass_hash: pw, failed_logins: 0, locked_until: null }).eq('id', aid).eq('team_id', m.team_id).eq('revoked', false).select('id')
      ) as unknown[];
      if (!rows.length) throw new HttpError(404, 'member', 'Compte introuvable');
      return { ok: true };
    }
    case 'set_admin': {
      if (!m.is_admin) throw new HttpError(403, 'admin', 'Réservé au responsable de l\'espace');
      const value = !!body.value;
      const aid = body.accountId !== undefined ? String(body.accountId || '') : '';
      const mid = body.memberId !== undefined ? String(body.memberId || '') : '';
      if (!value) {
        const isSelf = (aid && aid === m.account_id) || (mid && mid === m.id);
        if (isSelf || (await adminCount(m.team_id)) <= 1) throw new HttpError(400, 'last_admin', 'Il faut garder au moins un autre responsable');
      }
      if (aid) {
        if (!isUuid(aid)) throw new HttpError(400, 'member', 'Compte invalide');
        check(await db.from('accounts').update({ is_admin: value }).eq('id', aid).eq('team_id', m.team_id));
        check(await db.from('members').update({ is_admin: value }).eq('account_id', aid).eq('team_id', m.team_id));
      } else {
        if (!isUuid(mid)) throw new HttpError(400, 'member', 'Membre invalide');
        check(await db.from('members').update({ is_admin: value }).eq('id', mid).eq('team_id', m.team_id));
      }
      return { ok: true };
    }
    case 'leave': {
      check(await db.from('members').update({ revoked: true }).eq('id', m.id));
      return { ok: true };
    }
    case 'ai_read':
      return await aiRead(body);
  }
  throw new HttpError(400, 'action', 'Action inconnue');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST attendu' }, 405);
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || '');
    return json(await handle(action, body, req));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e);
    return json({ error: 'Erreur du serveur', code: 'server' }, 500);
  }
});
