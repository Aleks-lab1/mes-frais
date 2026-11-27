/*
 * Espace partagé de la société : synchronisation des tickets entre appareils et collègues.
 * Principe : chaque appareil garde une copie locale (fonctionne sans réseau) ; les changements
 * sont envoyés dès que possible, puis les changements des autres sont récupérés.
 */
import * as db from './db.js';
import { CLOUD } from './config.js';

const API = CLOUD.url + '/functions/v1/api';

export class CloudError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let info = null; // { token, teamId, teamName, inviteCode, me:{id,name,isAdmin}, members:[], settings:{}, lastSync, settingsDirty, learnedDirty }
let hooks = {};
let running = null;
let again = false;
let timer = null;
let interval = null;
let status = { state: 'off', pending: 0, lastOk: null, message: '' };

function setStatus(patch) {
  status = Object.assign({}, status, patch);
  if (hooks.onStatus) hooks.onStatus(status);
}

async function persist() {
  await db.setMeta('cloud', info);
}

async function call(action, body, noAuth) {
  const headers = { 'content-type': 'application/json', apikey: CLOUD.key };
  if (!noAuth && info && info.token) headers['x-member-token'] = info.token;
  let res;
  try {
    res = await fetch(API, { method: 'POST', headers, body: JSON.stringify(Object.assign({ action }, body || {})) });
  } catch (e) {
    throw new CloudError(0, 'network', 'Pas de connexion internet');
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok) throw new CloudError(res.status, (data && data.code) || 'http', (data && data.error) || 'Erreur du serveur (' + res.status + ')');
  return data;
}

async function putFile(url, data, type) {
  let res;
  try {
    res = await fetch(url, { method: 'PUT', body: data, headers: { 'content-type': type || 'application/octet-stream', 'x-upsert': 'true' } });
  } catch (e) {
    throw new CloudError(0, 'network', 'Pas de connexion internet');
  }
  if (!res.ok) throw new CloudError(res.status, 'upload', 'Envoi du fichier impossible (' + res.status + ')');
}

/* ------------------------------------------------------------------ */
/* Correspondance ticket local <-> ticket du serveur                   */
/* ------------------------------------------------------------------ */

function num(v) {
  return v === null || v === undefined || v === '' ? null : Number(v);
}

export function fromServer(row, local) {
  const base = local ? Object.assign({}, local) : {};
  return Object.assign(base, {
    id: row.id,
    team: row.team_id,
    date: row.date,
    year: parseInt(row.date.slice(0, 4), 10),
    seq: row.seq,
    fileName: row.file_name,
    ext: row.ext,
    merchant: row.merchant || '',
    amount: num(row.amount),
    vat: num(row.vat),
    currency: row.currency || null,
    category: row.category || null,
    payment: row.payment || null,
    note: row.note || '',
    mime: row.mime || base.mime || null,
    size: row.size || base.size || null,
    pages: row.pages || base.pages || 1,
    source: row.source || base.source || null,
    originalName: row.original_name || base.originalName || null,
    remotePreview: !!row.has_preview,
    addedBy: row.added_by_name || null,
    updatedBy: row.updated_by_name || null,
    createdAt: Date.parse(row.created_at) || base.createdAt || Date.now(),
    updatedAt: Date.parse(row.updated_at) || Date.now(),
    serverUpdatedAt: row.updated_at,
    sync: null,
    needsUpload: false,
    pendingDelete: false,
    hasLocalFile: local ? local.hasLocalFile !== false : false,
  });
}

function toServer(r) {
  return {
    id: r.id,
    date: r.date,
    ext: r.ext,
    merchant: r.merchant || null,
    amount: r.amount,
    vat: r.vat,
    currency: r.currency || null,
    category: r.category || null,
    payment: r.payment || null,
    note: r.note || null,
    mime: r.mime || null,
    size: r.size || null,
    pages: r.pages || 1,
    source: r.source || null,
    original_name: r.originalName || null,
    has_file: true,
    has_preview: !!r.uploadedPreview,
    created_at: new Date(r.createdAt || Date.now()).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Connexion à l'espace                                                */
/* ------------------------------------------------------------------ */

export function isConnected() {
  return !!(info && info.token);
}

export function getInfo() {
  return info;
}

export function getStatus() {
  return status;
}

export function teamId() {
  return info ? info.teamId : null;
}

export function normalizeCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function formatCode(code) {
  const c = normalizeCode(code);
  return c.replace(/(.{4})(?=.)/g, '$1-');
}

function adopt(res) {
  info = {
    token: res.token,
    teamId: res.team.id,
    teamName: res.team.name,
    inviteCode: res.team.invite_code,
    me: { id: res.member.id, name: res.member.name, isAdmin: !!res.member.is_admin },
    account: res.account ? { id: res.account.id, email: res.account.email } : null,
    accounts: [],
    members: [],
    settings: res.team.settings || {},
    lastSync: null,
    settingsDirty: null,
    learnedDirty: null,
  };
}

export async function peek(code) {
  return call('peek', { code: normalizeCode(code) }, true);
}

async function connected(res) {
  adopt(res);
  await persist();
  startTimers();
  if (hooks.onTeam) hooks.onTeam(info);
  return info;
}

export async function create(teamName, memberName, settings, email, password) {
  return connected(await call('create', { teamName, memberName, settings, email, password }, true));
}

export async function join(code, memberName, email, password) {
  return connected(await call('join', { code: normalizeCode(code), memberName, email, password }, true));
}

/** Connexion à son compte (e-mail + mot de passe) depuis un nouvel appareil. */
export async function login(email, password) {
  return connected(await call('login', { email: String(email || '').trim(), password }, true));
}

/** Crée le compte de la personne qui utilise cet appareil (appareil déjà dans l'espace). */
export async function register(email, password) {
  const res = await call('register', { email: String(email || '').trim(), password });
  info.account = { id: res.account.id, email: res.account.email };
  await persist();
  requestSync(100);
  return info.account;
}

/** Le serveur sait lire les tickets avec l'IA (clé configurée). */
export function aiAvailable() {
  return !!(info && info.token && info.features && info.features.ai);
}

/** Lecture d'un ticket par l'IA : images JPEG en base64 et/ou texte d'un PDF. */
export async function aiRead(payload) {
  const res = await call('ai_read', payload);
  if (!res || !res.result) throw new CloudError(502, 'ai_error', 'Réponse vide');
  return res.result;
}

export async function changePassword(password) {
  await call('change_password', { password });
}

export async function resetPassword(accountId, password) {
  await call('reset_password', { accountId, password });
}

/** target : { accountId } ou { memberId } */
export async function setAdmin(target, value) {
  await call('set_admin', Object.assign({ value: !!value }, target));
  await syncNow();
}

/** Enlève de l'appareil les tickets de l'espace (les tickets pas encore envoyés restent, comme tickets de l'appareil). */
async function dropLocalTeamData(teamIdToDrop) {
  const all = await db.allReceipts();
  let kept = 0;
  for (const r of all) {
    if (r.team !== teamIdToDrop) continue;
    if (r.sync === 'pending' && !r.pendingDelete && r.needsUpload) {
      r.team = null;
      r.sync = null;
      r.needsUpload = false;
      await db.updateReceipt(r);
      kept++;
    } else {
      await db.deleteReceipt(r.id);
    }
  }
  return kept;
}

export async function leave() {
  await call('leave', {});
  const id = info.teamId;
  info = null;
  await persist();
  stopTimers();
  const kept = await dropLocalTeamData(id);
  setStatus({ state: 'off', pending: 0 });
  return kept;
}

async function removedFromTeam() {
  const id = info.teamId;
  const name = info.teamName;
  info = null;
  await persist();
  stopTimers();
  const kept = await dropLocalTeamData(id);
  setStatus({ state: 'off', pending: 0 });
  if (hooks.onRemoved) hooks.onRemoved(name, kept);
}

/** Envoie dans l'espace les tickets qui n'étaient que sur cet appareil. */
export async function adoptLocal(receipts) {
  for (const r of receipts) {
    r.team = info.teamId;
    r.sync = 'pending';
    r.needsUpload = true;
    r.hasLocalFile = true;
    r.addedBy = info.me.name;
    r.localRev = (r.localRev || 0) + 1;
    await db.updateReceipt(r);
  }
  requestSync(50);
}

/* ------------------------------------------------------------------ */
/* Réglages communs                                                    */
/* ------------------------------------------------------------------ */

export async function updateTeam(patch) {
  if (!info) return;
  if (patch.settings) {
    info.settings = Object.assign({}, info.settings, patch.settings);
  }
  if (patch.name) info.teamName = patch.name;
  const d = info.settingsDirty || {};
  if (patch.settings) d.settings = Object.assign({}, d.settings || {}, patch.settings);
  if (patch.name) d.name = patch.name;
  info.settingsDirty = d;
  await persist();
  requestSync(100);
}

export async function learn(key, category) {
  if (!info || !key) return;
  info.learnedDirty = Object.assign({}, info.learnedDirty || {}, { [key]: category });
  info.settings.learned = Object.assign({}, info.settings.learned || {}, { [key]: category });
  await persist();
}

export async function renameMe(name) {
  await call('rename_me', { name });
  info.me.name = name;
  await persist();
}

export async function rotateCode() {
  const res = await call('rotate_code', {});
  info.inviteCode = res.team.invite_code;
  await persist();
  return info.inviteCode;
}

export async function removeMember(id) {
  await call('remove_member', { memberId: id });
  info.members = info.members.filter((m) => m.id !== id);
  await persist();
}

export async function removeAccount(accountId) {
  await call('remove_member', { accountId });
  info.accounts = (info.accounts || []).filter((a) => a.id !== accountId);
  info.members = info.members.filter((m) => m.account_id !== accountId);
  await persist();
}

/* ------------------------------------------------------------------ */
/* Synchronisation                                                     */
/* ------------------------------------------------------------------ */

async function countPending() {
  if (!info) return 0;
  const all = await db.allReceipts();
  return all.filter((r) => r.team === info.teamId && r.sync === 'pending').length;
}

/** Ticket refusé par le serveur (identifiant déjà utilisé ailleurs, ex. sauvegarde d'un autre espace) : nouvel identifiant. */
async function reidentify(r) {
  const nid = crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16));
  const file = await db.getFile(r.id);
  const prev = await db.getPreview(r.id);
  const copy = Object.assign({}, r, { id: nid, needsUpload: true, sync: 'pending', serverUpdatedAt: null });
  await db.putReceipt(copy, file ? Object.assign({}, file, { id: nid }) : null, prev ? Object.assign({}, prev, { id: nid }) : null);
  await db.deleteReceipt(r.id);
}

async function pushReceipt(r) {
  try {
    return await pushReceiptOnce(r);
  } catch (e) {
    if (e.status === 403 && !r.pendingDelete) {
      await reidentify(r);
      return true;
    }
    throw e;
  }
}

async function pushReceiptOnce(r) {
  if (r.pendingDelete) {
    try {
      await call('delete', { id: r.id });
    } catch (e) {
      if (e.status !== 404) throw e; // jamais arrivé sur le serveur : rien à effacer
    }
    await db.deleteReceipt(r.id);
    return true;
  }
  const rev = r.localRev || 0;
  if (r.needsUpload) {
    const file = await db.getFile(r.id);
    const prev = await db.getPreview(r.id);
    const hasPreview = !!(prev && prev.preview);
    const { urls } = await call('upload_urls', { id: r.id, ext: r.ext, preview: hasPreview });
    if (file && file.data) await putFile(urls.file, file.data, file.mime || r.mime);
    if (prev && prev.thumb) await putFile(urls.thumb, prev.thumb, 'image/jpeg');
    if (hasPreview) await putFile(urls.preview, prev.preview, 'image/jpeg');
    const cur = (await db.getReceipt(r.id)) || r;
    cur.needsUpload = false;
    cur.uploadedPreview = hasPreview;
    await db.updateReceipt(cur);
    r = cur;
  }
  const { receipt: row } = await call('save', { receipt: toServer(r) });
  const cur = await db.getReceipt(r.id);
  if (!cur) return true;
  if ((cur.localRev || 0) !== rev) {
    // modifié pendant l'envoi : on garde la nouvelle version en attente, avec le numéro du serveur
    cur.seq = row.seq;
    cur.fileName = row.file_name;
    await db.updateReceipt(cur);
    return true;
  }
  const merged = fromServer(row, cur);
  merged.hasLocalFile = cur.hasLocalFile !== false;
  merged.uploadedPreview = cur.uploadedPreview;
  merged.localRev = rev;
  await db.updateReceipt(merged);
  return true;
}

async function pull() {
  const res = await call('sync', { since: info.lastSync });
  let changed = false;
  for (const row of res.receipts || []) {
    const local = await db.getReceipt(row.id);
    if (local && local.sync === 'pending') continue;
    if (row.deleted) {
      if (local) {
        await db.deleteReceipt(row.id);
        changed = true;
      }
      continue;
    }
    if (local && local.serverUpdatedAt === row.updated_at) continue;
    await db.updateReceipt(fromServer(row, local));
    changed = true;
  }
  info.lastSync = res.now;
  info.teamName = res.team.name;
  info.inviteCode = res.team.invite_code;
  info.members = res.members || [];
  info.accounts = res.accounts || [];
  info.features = res.features || {};
  info.me = { id: res.me.id, name: res.me.name, isAdmin: !!res.me.is_admin };
  info.account = res.me.account ? { id: res.me.account.id, email: res.me.account.email } : null;
  if (!info.settingsDirty) info.settings = Object.assign({}, res.team.settings || {});
  await persist();
  return changed;
}

async function runSync() {
  if (!info) return;
  setStatus({ state: 'syncing' });
  let changed = false;
  try {
    if (info.settingsDirty || info.learnedDirty) {
      const d = info.settingsDirty || {};
      const settings = Object.assign({}, d.settings || {}, info.learnedDirty ? { learned: info.learnedDirty } : {});
      await call('update_team', Object.assign({ settings }, d.name ? { name: d.name } : {}));
      info.settingsDirty = null;
      info.learnedDirty = null;
      await persist();
    }
    const all = await db.allReceipts();
    const pending = all
      .filter((r) => r.team === info.teamId && r.sync === 'pending')
      .sort((a, b) => (a.pendingDelete === b.pendingDelete ? (a.createdAt || 0) - (b.createdAt || 0) : a.pendingDelete ? -1 : 1));
    for (let i = 0; i < pending.length; i++) {
      setStatus({ state: 'syncing', pending: pending.length - i, message: 'Envoi des tickets…' });
      await pushReceipt(pending[i]);
      changed = true;
    }
    if (await pull()) changed = true;
    if (hooks.onTeam) hooks.onTeam(info);
    setStatus({ state: 'ok', pending: await countPending(), lastOk: Date.now(), message: '' });
  } catch (e) {
    if (e.status === 401 && info) {
      await removedFromTeam();
      changed = true;
    } else {
      setStatus({
        state: e.code === 'network' || !navigator.onLine ? 'offline' : 'error',
        pending: await countPending(),
        message: e.message,
      });
    }
  }
  if (changed && hooks.onReceiptsChanged) hooks.onReceiptsChanged();
}

/** Lance une synchronisation (une seule à la fois ; une autre est relancée si on en demande pendant). */
export function syncNow() {
  if (!info) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = runSync().finally(() => {
    running = null;
    if (again && info) {
      again = false;
      requestSync(200);
    }
  });
  return running;
}

export function requestSync(delay) {
  if (!info) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, delay === undefined ? 400 : delay);
}

function startTimers() {
  stopTimers();
  interval = setInterval(() => {
    if (document.visibilityState === 'visible') syncNow();
  }, 45000);
}

function stopTimers() {
  clearTimeout(timer);
  clearInterval(interval);
  interval = null;
}

/* ------------------------------------------------------------------ */
/* Fichiers des tickets des autres                                     */
/* ------------------------------------------------------------------ */

export async function downloadUrls(ids, kind) {
  if (!ids.length) return {};
  const urls = {};
  for (let i = 0; i < ids.length; i += 400) {
    const res = await call('download_urls', { ids: ids.slice(i, i + 400), kind });
    Object.assign(urls, res.urls || {});
  }
  return urls;
}

export async function fetchBytes(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new CloudError(0, 'network', 'Pas de connexion internet');
  }
  if (!res.ok) throw new CloudError(res.status, 'download', 'Fichier introuvable');
  return res.arrayBuffer();
}

/* vignettes demandées par la liste : regroupées en une seule demande */
const thumbWaiters = new Map();
let thumbTimer = null;
export function wantThumb(id) {
  return new Promise((resolve) => {
    if (!thumbWaiters.has(id)) thumbWaiters.set(id, []);
    thumbWaiters.get(id).push(resolve);
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(flushThumbs, 120);
  });
}

async function flushThumbs() {
  const batch = new Map(thumbWaiters);
  thumbWaiters.clear();
  const ids = Array.from(batch.keys());
  let urls = {};
  try {
    urls = await downloadUrls(ids, 'thumb');
  } catch (e) {
    urls = {};
  }
  await Promise.all(
    ids.map(async (id) => {
      let buf = null;
      if (urls[id]) {
        try {
          buf = await fetchBytes(urls[id]);
          await db.putPreviewPart(id, { thumb: buf });
        } catch (e) {
          buf = null;
        }
      }
      batch.get(id).forEach((r) => r(buf));
    })
  );
}

/* ------------------------------------------------------------------ */

export async function init(h) {
  hooks = h || {};
  info = (await db.getMeta('cloud')) || null;
  window.addEventListener('online', () => requestSync(200));
  window.addEventListener('offline', () => {
    if (info) setStatus({ state: 'offline' });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestSync(200);
  });
  if (info) {
    startTimers();
    setStatus({ state: navigator.onLine ? 'syncing' : 'offline', pending: await countPending() });
  }
  return info;
}

/** Pour les tests automatisés. */
export function _debug() {
  return { info, status };
}
