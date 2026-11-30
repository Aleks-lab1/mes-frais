/* Mes Frais : écran principal, import, vérification, enregistrement, exports. */
import * as db from './db.js';
import { parseReceipt, CATEGORIES_DEFAULT, parseUserAmount, merchantKey } from './parser.js';
import {
  MONTHS_FR,
  fmtAmount,
  fmtDate,
  fmtDateShort,
  todayIso,
  receiptFileName,
  extFromMime,
  uid,
  escapeHtml,
  fmtBytes,
  platform,
  getJSZip,
  blobToArrayBuffer,
  downloadBlob,
  canShareFile,
  shareFile,
  nextFrame,
} from './util.js';
import { decodeImageFile, drawScaled, canvasToBlob, makeThumb, prepareForOcr, ocrVariants, releaseSource, sourceSize, isTiff } from './imaging.js';
import { fuseReadings } from './fusion.js';
import { recognize, warmUp } from './ocr.js';
import { openPdf, closePdf, renderPage, pageText, extractPage, rotatePdf, PdfPasswordError } from './pdftools.js';
import { buildYearWorkbook, buildYearZip, buildBackup, restoreBackup, BACKUP_MARKER } from './exporter.js';
import * as cloud from './cloud.js';
import { qrSvg } from './qr.js';

export const VERSION = '1.4.1';
const PAYMENTS = ['Carte', 'TWINT', 'Espèces', 'Virement', 'Autre'];
const CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP'];

const $ = (id) => document.getElementById(id);

const state = {
  receipts: [],
  year: new Date().getFullYear(),
  settings: null,
  queue: [],
  qi: 0,
  mode: 'new', // 'new' | 'edit'
  editing: null,
  editUrl: null,
  thumbUrls: new Map(),
  overlays: [],
  deferredInstall: null,
  pendingReload: false,
  persisted: false,
  retakeKey: null,
  savingCount: 0,
  savedInSession: 0,
};

/* ================================================================== */
/* Réglages                                                            */
/* ================================================================== */

async function loadSettings() {
  const s = (await db.getMeta('settings')) || {};
  state.settings = {
    company: s.company || '',
    currency: s.currency || 'CHF',
    categories: Array.isArray(s.categories) && s.categories.length ? s.categories : CATEGORIES_DEFAULT.map((c) => Object.assign({}, c)),
    learned: s.learned || {},
    onboarded: !!s.onboarded,
    installDismissed: s.installDismissed || 0,
    myName: s.myName || '',
  };
}

function saveSettings() {
  return db.setMeta('settings', state.settings).catch(() => {});
}

function catById(id) {
  return state.settings.categories.find((c) => c.id === id) || null;
}

/* ================================================================== */
/* Petits composants : messages, attente, dialogues                     */
/* ================================================================== */

function toast(msg, opts) {
  const o = opts || {};
  const el = document.createElement('div');
  el.className = 'toast' + (o.kind === 'error' ? ' is-error' : o.kind === 'ok' ? ' is-ok' : '');
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  let timer;
  const close = () => {
    clearTimeout(timer);
    el.remove();
  };
  if (o.action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = o.action.label;
    b.addEventListener('click', () => {
      close();
      o.action.run();
    });
    el.appendChild(b);
  }
  $('toasts').appendChild(el);
  timer = setTimeout(close, o.ms || (o.action ? 8000 : 4500));
  return close;
}

const busy = {
  show(text) {
    $('busy-text').textContent = text || 'Un instant…';
    $('busy-bar').style.width = '0%';
    $('busy-bar').parentElement.hidden = true;
    $('busy').hidden = false;
  },
  set(text, p) {
    if (text) $('busy-text').textContent = text;
    if (typeof p === 'number') {
      $('busy-bar').parentElement.hidden = false;
      $('busy-bar').style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%';
    }
  },
  hide() {
    $('busy').hidden = true;
  },
  get on() {
    return !$('busy').hidden;
  },
};

let dialogResolve = null;
/**
 * Boîte de dialogue. buttons: [{label, value, kind:'primary'|'secondary'|'danger'|'text', run?:fn}]
 * `run` est appelé directement dans le clic (nécessaire pour Partager sur iPhone).
 */
function ask(opts) {
  return new Promise((resolve) => {
    if (dialogResolve) dialogResolve(null);
    dialogResolve = resolve;
    $('dlg-title').textContent = opts.title || '';
    const body = $('dlg-body');
    body.innerHTML = opts.html || (opts.text ? '<p>' + escapeHtml(opts.text) + '</p>' : '');
    const box = $('dlg-buttons');
    box.innerHTML = '';
    (opts.buttons || [{ label: 'OK', value: true, kind: 'primary' }]).forEach((b) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = b.kind === 'text' ? 'btn-text' : 'btn ' + (b.kind === 'danger' ? 'btn-danger' : b.kind === 'secondary' ? 'btn-secondary' : 'btn-primary');
      el.textContent = b.label;
      el.addEventListener('click', () => {
        if (b.run) {
          try {
            b.run();
          } catch (e) {
            /* ignoré */
          }
        }
        closeDialog(b.value);
      });
      box.appendChild(el);
    });
    $('dialog').hidden = false;
    $('dialog').dataset.cancel = opts.cancelValue === undefined ? '' : String(opts.cancelValue);
    // au clavier (ordinateur), le premier bouton reçoit le focus
    const first = box.querySelector('button');
    if (first && !platform.touch) setTimeout(() => first.focus(), 30);
  });
}

function closeDialog(value) {
  $('dialog').hidden = true;
  const r = dialogResolve;
  dialogResolve = null;
  if (r) r(value === undefined ? null : value);
}

/* Feuilles plein écran + bouton "retour" d'Android */
function openOverlay(name) {
  state.overlays.push(name);
  document.body.classList.add('locked');
  try {
    history.pushState({ mesfrais: name }, '');
  } catch (e) {
    /* certains navigateurs refusent */
  }
}

function requestClose(name) {
  if (state.overlays[state.overlays.length - 1] === name) {
    if (history.state && history.state.mesfrais === name) history.back();
    else popOverlay();
  }
}

function popOverlay() {
  const name = state.overlays.pop();
  if (!state.overlays.length) document.body.classList.remove('locked');
  if (name === 'review') closeReviewNow();
  else if (name === 'settings') $('settings').hidden = true;
  else if (name === 'viewer') closeViewerNow();
  if (!state.overlays.length && state.pendingReload) location.reload();
}

window.addEventListener('popstate', () => {
  const top = state.overlays[state.overlays.length - 1];
  if (!top) return;
  if (top === 'review' && state.mode === 'new' && state.queue.length && !state.closingReview) {
    // l'utilisateur a appuyé sur "retour" : on confirme avant d'abandonner des tickets non enregistrés
    try {
      history.pushState({ mesfrais: 'review' }, '');
    } catch (e) {
      /* ignoré */
    }
    confirmCloseReview();
    return;
  }
  popOverlay();
});

/* ================================================================== */
/* Accueil                                                             */
/* ================================================================== */

/** Tickets affichés : ceux de l'espace partagé si l'appareil en fait partie, sinon ceux de l'appareil. */
function isVisible(r) {
  if (r.pendingDelete) return false;
  const t = cloud.teamId();
  return t ? r.team === t : !r.team;
}

function activeReceipts() {
  return state.receipts.filter(isVisible);
}

async function reloadReceipts() {
  state.receipts = await db.allReceipts();
}

function yearsAvailable() {
  const set = new Set(activeReceipts().map((r) => r.year));
  set.add(new Date().getFullYear());
  set.add(state.year);
  return Array.from(set).sort((a, b) => b - a);
}

function receiptsOfYear(y) {
  return activeReceipts().filter((r) => r.year === y);
}

function totalsByCurrency(list) {
  const t = {};
  list.forEach((r) => {
    const c = r.currency || state.settings.currency;
    t[c] = (t[c] || 0) + (r.amount || 0);
  });
  return t;
}

function renderHome() {
  const y = state.year;
  const years = yearsAvailable();
  const idx = years.indexOf(y);
  $('year-label').textContent = y;
  $('year-prev').disabled = idx === years.length - 1;
  $('year-next').disabled = idx === 0;
  $('year-prev').setAttribute('aria-label', idx < years.length - 1 ? 'Voir ' + years[idx + 1] : 'Pas d\'année précédente');
  $('year-next').setAttribute('aria-label', idx > 0 ? 'Voir ' + years[idx - 1] : 'Pas d\'année suivante');

  const list = receiptsOfYear(y);
  const totals = totalsByCurrency(list);
  const curs = Object.keys(totals);
  if (!curs.length) curs.push(state.settings.currency);
  curs.sort((a, b) => (a === state.settings.currency ? -1 : b === state.settings.currency ? 1 : a.localeCompare(b)));
  let html =
    '<div class="t-line"><dt>Tickets enregistrés</dt><span class="leader" aria-hidden="true"></span><dd>' + list.length + '</dd></div>';
  curs.forEach((c, i) => {
    html +=
      '<div class="t-line' +
      (i === 0 ? ' t-total' : '') +
      '"><dt>Total ' +
      c +
      '</dt><span class="leader" aria-hidden="true"></span><dd>' +
      fmtAmount(totals[c] || 0) +
      '</dd></div>';
  });
  $('ticket-lines').innerHTML = html;
  $('btn-excel-label').textContent = 'Tableau Excel ' + y;
  $('btn-zip-label').textContent = 'Photos ' + y;
  $('btn-excel').disabled = !list.length;
  $('btn-zip').disabled = !list.length;

  renderList(list);
}

let thumbObserver = null;

function renderList(list) {
  const box = $('list');
  if (!list.length) {
    box.innerHTML =
      '<div class="empty"><p class="empty-title">Aucun ticket en ' +
      state.year +
      ' pour l\'instant</p><p>' +
      (platform.touch
        ? 'Touchez « Photographier un ticket » en bas de l\'écran pour commencer.'
        : 'Cliquez sur « Importer des tickets ou des factures », ou glissez vos fichiers dans cette fenêtre.') +
      '</p></div>';
    return;
  }
  const sorted = list.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.seq - a.seq));
  const byMonth = new Map();
  sorted.forEach((r) => {
    const m = parseInt(r.date.slice(5, 7), 10) - 1;
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(r);
  });
  let html = '';
  byMonth.forEach((rows, m) => {
    const tot = totalsByCurrency(rows);
    const sums = Object.keys(tot)
      .map((c) => fmtAmount(tot[c]) + ' ' + c)
      .join('<br>');
    html +=
      '<section class="month"><div class="month-head"><h2>' +
      MONTHS_FR[m] +
      ' ' +
      state.year +
      '</h2><span class="month-sum">' +
      sums +
      '</span></div><ul class="rows">';
    rows.forEach((r) => {
      const cat = catById(r.category);
      html +=
        '<li><button type="button" class="row" data-id="' +
        r.id +
        '"><img class="row-thumb" alt="" data-thumb="' +
        r.id +
        '"><span class="row-main"><span class="row-title">' +
        escapeHtml(r.merchant || 'Sans nom') +
        '</span><span class="row-meta"><span>' +
        fmtDateShort(r.date) +
        '</span>' +
        (cat ? '<span class="row-cat"><span aria-hidden="true">' + cat.icon + '</span>' + escapeHtml(cat.label) + '</span>' : '') +
        (r.ext === 'pdf' ? '<span class="row-badge">PDF</span>' : '') +
        (cloud.isConnected() && r.addedBy ? '<span class="row-by">par ' + escapeHtml(r.addedBy) + '</span>' : '') +
        (r.sync === 'pending' ? '<span class="row-badge row-wait">À envoyer</span>' : '') +
        '</span></span><span class="row-amount">' +
        fmtAmount(r.amount) +
        (r.currency && r.currency !== state.settings.currency ? '<small>' + r.currency + '</small>' : '') +
        '</span></button></li>';
    });
    html += '</ul></section>';
  });
  box.innerHTML = html;
  const imgs = box.querySelectorAll('img[data-thumb]');
  if ('IntersectionObserver' in window) {
    if (thumbObserver) thumbObserver.disconnect();
    thumbObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            thumbObserver.unobserve(e.target);
            loadThumb(e.target);
          }
        });
      },
      { rootMargin: '300px' }
    );
    imgs.forEach((img) => thumbObserver.observe(img));
  } else {
    imgs.forEach(loadThumb);
  }
}

async function loadThumb(img) {
  const id = img.dataset.thumb;
  let url = state.thumbUrls.get(id);
  if (!url) {
    const p = await db.getPreview(id).catch(() => null);
    let buf = p && p.thumb;
    if (!buf) {
      const r = state.receipts.find((x) => x.id === id);
      if (!r || !r.team || !navigator.onLine) return;
      buf = await cloud.wantThumb(id);
      if (!buf) return;
    }
    url = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
    state.thumbUrls.set(id, url);
  }
  img.src = url;
}

function dropThumb(id) {
  const u = state.thumbUrls.get(id);
  if (u) URL.revokeObjectURL(u);
  state.thumbUrls.delete(id);
}

/* ================================================================== */
/* Import de fichiers                                                  */
/* ================================================================== */

const IMAGE_EXT = /\.(jpe?g|jfif|pjpeg|png|gif|webp|bmp|heic|heif|tiff?|avif)$/i;

function classify(file) {
  const t = (file.type || '').toLowerCase();
  const n = file.name || '';
  if (t === 'application/pdf' || /\.pdf$/i.test(n)) return 'pdf';
  if (/zip/.test(t) || /\.zip$/i.test(n)) return 'zip';
  if (t.indexOf('image/') === 0 || IMAGE_EXT.test(n)) return 'image';
  return 'other';
}

function mimeFromName(name) {
  const e = (name.split('.').pop() || '').toLowerCase();
  return (
    {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      jfif: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp',
      heic: 'image/heic',
      heif: 'image/heif',
      tif: 'image/tiff',
      tiff: 'image/tiff',
      avif: 'image/avif',
      pdf: 'application/pdf',
    }[e] || ''
  );
}

function newItem(base) {
  return Object.assign(
    {
      key: uid(),
      name: '',
      source: 'import',
      kind: 'image',
      rotation: 0,
      displayBlob: null,
      displayUrl: null,
      thumbBlob: null,
      ocrBlob: null,
      text: null,
      ready: false,
      preparing: false,
      ext: 'jpg',
      fields: { date: '', amount: '', currency: state.settings.currency, merchant: '', category: null, vat: '', payment: null, note: '' },
      sure: {},
      auto: {},
      touched: {},
      ocr: { state: 'pending', progress: 0, conf: null, phase: '' },
      error: null,
      token: 0,
    },
    base
  );
}

async function expandZip(file) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(file);
  if (zip.file(BACKUP_MARKER)) {
    busy.hide();
    await doRestore(zip);
    return [];
  }
  const out = [];
  const entries = [];
  zip.forEach((path, entry) => {
    const base = path.split('/').pop();
    if (entry.dir || path.indexOf('__MACOSX') === 0 || !base || base.charAt(0) === '.') return;
    if (/\.pdf$/i.test(base) || IMAGE_EXT.test(base)) entries.push({ entry, base });
  });
  for (const { entry, base } of entries) {
    const blob = await entry.async('blob');
    out.push(new File([blob], base, { type: mimeFromName(base) }));
  }
  return out;
}

async function pdfItems(file) {
  const bytes = await blobToArrayBuffer(file);
  let doc;
  try {
    doc = await openPdf(bytes);
  } catch (e) {
    if (e instanceof PdfPasswordError) throw new Error('« ' + file.name + ' » est protégé par un mot de passe : impossible de l\'ouvrir.');
    throw new Error('« ' + file.name + ' » n\'a pas pu être ouvert (PDF abîmé ?).');
  }
  const n = doc.numPages;
  const group = { bytes, doc, pages: n, name: file.name, refs: 0 };
  if (n === 1) {
    group.refs = 1;
    return [newItem({ kind: 'pdfdoc', pdf: group, name: file.name, pageNo: 1, ext: 'pdf' })];
  }
  let hasText = false;
  try {
    hasText = (await pageText(doc, 1)).replace(/\s/g, '').length > 60;
  } catch (e) {
    hasText = false;
  }
  const wasBusy = busy.on;
  busy.hide();
  const choice = await ask({
    title: 'Ce PDF contient ' + n + ' pages',
    html:
      '<p class="mono">' +
      escapeHtml(file.name) +
      '</p><p>Chaque page est-elle un ticket différent, ou est-ce un seul document de plusieurs pages ?</p>',
    buttons: [
      { label: 'Chaque page est un ticket différent', value: 'pages', kind: hasText ? 'secondary' : 'primary' },
      { label: 'C\'est un seul document', value: 'doc', kind: hasText ? 'primary' : 'secondary' },
      { label: 'Ne pas importer ce PDF', value: null, kind: 'text' },
    ],
  });
  if (wasBusy) busy.show('Ouverture des fichiers…');
  if (choice === 'pages') {
    group.refs = n;
    const items = [];
    for (let p = 1; p <= n; p++) items.push(newItem({ kind: 'pdfpage', pdf: group, pageNo: p, name: file.name + ' (page ' + p + ')', ext: 'pdf' }));
    return items;
  }
  if (choice === 'doc') {
    group.refs = 1;
    return [newItem({ kind: 'pdfdoc', pdf: group, pageNo: 1, name: file.name, ext: 'pdf' })];
  }
  closePdf(doc);
  return [];
}

async function imageItems(file, source) {
  // TIFF à plusieurs pages (scanner) : une entrée par page
  if (isTiff(file) && !platform.safari) {
    const pages = await decodeImageFile(file);
    return pages.map((c, i) =>
      newItem({ kind: 'image', canvasSrc: c, file, name: file.name + (pages.length > 1 ? ' (page ' + (i + 1) + ')' : ''), source })
    );
  }
  return [newItem({ kind: 'image', file, name: file.name || 'photo.jpg', source })];
}

async function handleFiles(fileList, source) {
  let files = Array.from(fileList || []).filter((f) => f && f.size !== 0);
  if (!files.length) return;
  const items = [];
  const errors = [];
  const showBusy = files.length > 1 || files.some((f) => classify(f) !== 'image');
  if (showBusy) busy.show(files.length > 1 ? 'Ouverture de ' + files.length + ' fichiers…' : 'Ouverture du fichier…');
  try {
    // les ZIP sont ouverts et remplacés par leur contenu
    const expanded = [];
    for (const f of files) {
      if (classify(f) === 'zip') {
        try {
          expanded.push.apply(expanded, await expandZip(f));
        } catch (e) {
          errors.push('« ' + f.name + ' » n\'a pas pu être ouvert.');
        }
      } else expanded.push(f);
    }
    files = expanded;
    for (const f of files) {
      const kind = classify(f);
      try {
        if (kind === 'pdf') items.push.apply(items, await pdfItems(f));
        else if (kind === 'image') items.push.apply(items, await imageItems(f, source));
        else errors.push('« ' + f.name + ' » n\'est pas une photo ni un PDF : il a été ignoré.');
      } catch (e) {
        errors.push(e && e.message ? e.message : '« ' + f.name + ' » n\'a pas pu être ouvert.');
      }
    }
  } finally {
    busy.hide();
  }
  if (errors.length) {
    if (errors.length === 1) toast(errors[0], { kind: 'error', ms: 7000 });
    else
      ask({
        title: errors.length + ' fichiers n\'ont pas été importés',
        html: '<ul>' + errors.map((e) => '<li>' + escapeHtml(e) + '</li>').join('') + '</ul>',
      });
  }
  if (items.length) startReview(items);
}

/* ================================================================== */
/* Vérification (file d'attente)                                       */
/* ================================================================== */

function startReview(items) {
  if (state.overlays.indexOf('review') !== -1 && state.mode === 'new') {
    state.queue.push.apply(state.queue, items);
    updateCount();
    pump();
    return;
  }
  if (state.overlays.indexOf('review') !== -1) return;
  state.mode = 'new';
  state.queue = items;
  state.qi = 0;
  state.savedInSession = 0;
  state.closingReview = false;
  $('review').hidden = false;
  openOverlay('review');
  setReviewMode();
  showItem(0);
  pump();
}

function setReviewMode() {
  const edit = state.mode === 'edit';
  $('rv-save').disabled = false;
  $('rv-rotate').hidden = edit;
  $('rv-retake').hidden = true;
  $('rv-download').hidden = !edit;
  $('rv-skip').hidden = edit;
  $('rv-delete').hidden = !edit;
}

function currentItem() {
  return state.mode === 'new' ? state.queue[state.qi] : null;
}

function updateCount() {
  const n = state.queue.length;
  $('rv-count').textContent = state.mode === 'new' && n > 1 ? state.qi + 1 + ' sur ' + n : '';
  const last = state.qi >= n - 1;
  $('rv-save').textContent = state.mode === 'edit' ? 'Enregistrer les modifications' : n > 1 && !last ? 'Enregistrer et passer au suivant' : 'Enregistrer';
}

function showItem(i) {
  state.qi = i;
  const item = state.queue[i];
  if (!item) return;
  $('rv-title').textContent = 'Vérifiez le ticket';
  updateCount();
  $('rv-retake').hidden = item.source !== 'photo';
  $('rv-stamp').classList.remove('on');
  $('review').querySelector('.sheet-body').scrollTop = 0;
  setImage(item.displayUrl);
  fillForm(item.fields, item);
  renderStatus(item);
  updateFilename();
  checkDuplicate();
  $('rv-save').disabled = false;
}

function setImage(url) {
  const img = $('rv-img');
  if (url) {
    img.src = url;
    img.hidden = false;
    $('rv-loading').hidden = true;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
    $('rv-loading').hidden = false;
  }
}

/* ---- remplissage du formulaire ---- */

function renderChips(box, options, selected, onPick) {
  box.innerHTML = '';
  options.forEach((o) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', o.value === selected ? 'true' : 'false');
    b.innerHTML = (o.icon ? '<span aria-hidden="true">' + o.icon + '</span>' : '') + escapeHtml(o.label);
    b.addEventListener('click', () => onPick(o.value));
    box.appendChild(b);
  });
}

function setFieldState(name, level, hint) {
  const field = document.querySelector('.field[data-field="' + name + '"]');
  if (!field) return;
  field.classList.toggle('is-check', level === 'check');
  const h = $('h-' + name);
  if (h) h.textContent = hint || '';
}

function fillForm(f, item) {
  $('f-amount').value = f.amount === null || f.amount === undefined ? '' : f.amount;
  $('f-currency').value = CURRENCIES.indexOf(f.currency) !== -1 ? f.currency : state.settings.currency;
  $('f-date').value = f.date || '';
  $('f-merchant').value = f.merchant || '';
  $('f-vat').value = f.vat === null || f.vat === undefined ? '' : f.vat;
  $('f-note').value = f.note || '';
  renderCategoryChips(f.category);
  renderPaymentChips(f.payment);
  // ouvre "TVA, paiement..." si quelque chose y a été lu ou saisi
  $('rv-more').open = !!(f.vat || f.payment || f.note);
  refreshFieldHints(item);
}

function renderCategoryChips(selected) {
  renderChips(
    $('f-category'),
    state.settings.categories.map((c) => ({ value: c.id, label: c.label, icon: c.icon })),
    selected,
    (v) => {
      const f = formTarget();
      f.category = v;
      markTouched('category');
      renderCategoryChips(v);
    }
  );
}

function renderPaymentChips(selected) {
  renderChips(
    $('f-payment'),
    PAYMENTS.map((p) => ({ value: p, label: p })),
    selected,
    (v) => {
      const f = formTarget();
      f.payment = f.payment === v ? null : v;
      markTouched('payment');
      renderPaymentChips(f.payment);
    }
  );
}

function formTarget() {
  return state.mode === 'edit' ? state.editFields : currentItem().fields;
}

function markTouched(name) {
  const item = currentItem();
  if (item) item.touched[name] = true;
  setFieldState(name, null, '');
}

function refreshFieldHints(item) {
  if (!item) {
    ['amount', 'date', 'merchant', 'vat'].forEach((n) => setFieldState(n, null, ''));
    return;
  }
  const done = item.ocr.state === 'done' || item.ocr.state === 'error';
  const f = item.fields;
  const hint = (name, missingMsg, checkMsg, okMsg) => {
    if (item.touched[name]) return setFieldState(name, null, '');
    const empty = f[name] === '' || f[name] === null || f[name] === undefined;
    if (!done) return setFieldState(name, null, '');
    if (empty) return setFieldState(name, missingMsg ? 'check' : null, missingMsg || '');
    if (item.auto[name] && !item.sure[name]) return setFieldState(name, checkMsg ? 'check' : null, checkMsg || okMsg || '');
    if (item.auto[name]) return setFieldState(name, null, okMsg || '');
    return setFieldState(name, null, '');
  };
  hint('amount', 'Indiquez le montant total payé.', 'Vérifiez ce montant : il a été lu automatiquement.', 'Lu sur le ticket.');
  hint('date', 'Indiquez la date du ticket.', 'Vérifiez cette date : elle a été lue automatiquement.', 'Lue sur le ticket.');
  hint('merchant', '', '', 'Lu sur le ticket, corrigez si besoin.');
  hint('vat', '', 'Vérifiez la TVA.', '');
}

function renderStatus(item) {
  const el = $('rv-status');
  el.className = 'status';
  if (!item) {
    el.innerHTML = '';
    return;
  }
  const s = item.ocr;
  if (item.error) {
    el.classList.add('is-warn');
    el.textContent = item.error;
    return;
  }
  if (s.state === 'pending' || s.state === 'working') {
    const pct = Math.round((s.progress || 0) * 100);
    const label =
      s.phase === 'ai'
        ? 'Lecture du ticket par l\'IA…'
        : s.phase === 'loading'
        ? 'Préparation de la lecture automatique…'
        : s.phase === 'reading'
          ? 'Lecture du ticket… ' + pct + ' %'
          : !item.ready
            ? 'Ouverture de la photo…'
            : 'Lecture du ticket…';
    el.innerHTML =
      '<span class="spinner" aria-hidden="true"></span><span>' +
      escapeHtml(label) +
      '</span>' +
      (s.phase === 'reading' ? '<span class="bar" aria-hidden="true"><span class="bar-fill" style="display:block;width:' + pct + '%"></span></span>' : '');
    return;
  }
  if (s.state === 'error') {
    el.classList.add('is-warn');
    el.textContent = s.message || 'La lecture automatique n\'a pas pu démarrer. Remplissez les informations vous-même.';
    return;
  }
  const found = item.auto.amount || item.auto.date;
  if (!found) {
    el.classList.add('is-warn');
    el.textContent =
      item.source === 'photo'
        ? 'Le ticket n\'a pas pu être lu. Remplissez les informations, ou reprenez la photo avec plus de lumière.'
        : 'Le ticket n\'a pas pu être lu. Remplissez les informations vous-même.';
    return;
  }
  el.classList.add('is-done');
  el.textContent =
    (item.aiUsed ? 'Lu par l\'IA.' : item.fromPdfText ? 'Informations lues dans le PDF.' : 'Informations lues sur le ticket.') +
    ' Vérifiez avant d\'enregistrer.';
}

function readNumberField(id) {
  const v = $(id).value.trim();
  if (!v) return null;
  return parseUserAmount(v);
}

/* ---- nom du fichier et doublons ---- */

function nextSeqLocal(date, excludeId) {
  let max = 0;
  activeReceipts().forEach((r) => {
    if (r.date === date && r.id !== excludeId && r.seq > max) max = r.seq;
  });
  return max + 1;
}

function updateFilename() {
  const el = $('rv-filename');
  if (state.mode === 'edit') {
    const r = state.editing;
    const date = $('f-date').value;
    if (date && date !== r.date) el.textContent = receiptFileName(date, nextSeqLocal(date, r.id), r.ext) + ' (au lieu de ' + r.fileName + ')';
    else el.textContent = r.fileName;
    return;
  }
  const item = currentItem();
  const date = $('f-date').value;
  if (!item) return;
  el.textContent = date ? receiptFileName(date, nextSeqLocal(date), item.ext) : 'JJ.MM.AAAA_1.' + item.ext + ' (indiquez la date)';
}

function checkDuplicate() {
  const date = $('f-date').value;
  const amount = readNumberField('f-amount');
  const box = $('rv-dup');
  const excl = state.mode === 'edit' ? state.editing.id : null;
  const dup =
    date && amount !== null
      ? activeReceipts().find((r) => r.id !== excl && r.date === date && Math.abs((r.amount || 0) - amount) < 0.005)
      : null;
  if (dup) {
    box.hidden = false;
    box.textContent =
      'Attention : un ticket du ' +
      fmtDate(date) +
      ' de ' +
      fmtAmount(dup.amount) +
      ' ' +
      (dup.currency || '') +
      (dup.merchant ? ' (' + dup.merchant + ')' : '') +
      ' est déjà enregistré. Vérifiez qu\'il ne s\'agit pas du même ticket.';
  } else {
    box.hidden = true;
  }
}

/* ---- préparation des images et lecture automatique ---- */

function letters(s) {
  return (String(s || '').match(/[A-Za-zÀ-ÿ]/g) || []).length;
}

async function prepareDisplay(item) {
  if (item.ready || item.preparing) return;
  item.preparing = true;
  const token = item.token;
  const out = {};
  let full = null;
  let ocrSrc = null;
  let ocrSrcOwned = false;
  try {
    if (item.kind === 'image') {
      let src;
      let fromCanvas = false;
      if (item.canvasSrc) {
        src = item.canvasSrc;
        fromCanvas = true;
      } else {
        const srcs = await decodeImageFile(item.file);
        src = srcs[0];
        srcs.slice(1).forEach(releaseSource);
        if (src._converted) {
          // photo HEIC convertie : on garde la version JPEG
          item.file = new File([src._converted], (item.file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
        }
      }
      const { w, h } = sourceSize(src);
      const mime = (item.file && item.file.type) || '';
      out.keepOriginal =
        !fromCanvas &&
        item.rotation === 0 &&
        /^image\/(jpeg|png|webp)$/.test(mime) &&
        item.file.size <= 2.5 * 1024 * 1024 &&
        Math.max(w, h) <= 3200 &&
        item.source !== 'photo';
      out.ext = out.keepOriginal ? extFromMime(mime) : 'jpg';
      full = drawScaled(src, 2400, item.rotation);
      // la photo d'origine sert encore à la lecture (petit ticket dans une grande photo)
      ocrSrc = src;
      ocrSrcOwned = !fromCanvas;
    } else {
      full = await renderPage(item.pdf.doc, item.pageNo || 1, 2200, item.rotation);
      out.ext = 'pdf';
    }
    if (token !== item.token) return;
    const disp = drawScaled(full, 1600, 0);
    out.displayBlob = await canvasToBlob(disp, 'image/jpeg', 0.86);
    disp.width = disp.height = 0;
    out.thumbBlob = await makeThumb(full);
    // texte des PDF numériques (factures envoyées par e-mail...)
    if (item.kind !== 'image') {
      let text = '';
      const first = item.kind === 'pdfdoc' ? 1 : item.pageNo;
      const last = item.kind === 'pdfdoc' ? Math.min(item.pdf.pages, 12) : item.pageNo;
      for (let p = first; p <= last; p++) text += (await pageText(item.pdf.doc, p)) + '\n';
      if (letters(text) >= 40) out.pdfText = text;
    }
    if (!out.pdfText) {
      if (token !== item.token) return;
      const prep = prepareForOcr(full, { src: ocrSrc, rotation: item.rotation });
      if (aiEnabled()) {
        // lecture par IA : une image du ticket ; la triple lecture sur l'appareil reste prête en secours
        out.aiImages = [canvasToB64Jpeg(prep)];
        out.prepCanvas = prep;
      } else {
        out.ocrBlobs = await makeOcrBlobs(prep, token, item);
        out.ocrBlob = out.ocrBlobs.length ? out.ocrBlobs[0].blob : null;
        prep.width = prep.height = 0;
      }
      // document scanné de plusieurs pages : le total est souvent sur la dernière page
      if (item.kind === 'pdfdoc' && item.pdf.pages > 1) {
        const lastPage = await renderPage(item.pdf.doc, item.pdf.pages, 2200, item.rotation);
        const prep2 = prepareForOcr(lastPage);
        if (out.aiImages) out.aiImages.push(canvasToB64Jpeg(prep2));
        out.ocrBlob2 = await canvasToBlob(prep2, 'image/png');
        prep2.width = prep2.height = 0;
        lastPage.width = lastPage.height = 0;
      }
    }
    if (token !== item.token) return;
    Object.assign(item, out);
    if (item.displayUrl) URL.revokeObjectURL(item.displayUrl);
    item.displayUrl = URL.createObjectURL(item.displayBlob);
    item.ready = true;
    item.error = null;
  } catch (e) {
    if (token !== item.token) return;
    item.error = e && e.message && e.message.indexOf('«') !== -1 ? e.message : 'Ce fichier n\'a pas pu être affiché. Vous pouvez l\'ignorer.';
    item.ocr.state = 'error';
  } finally {
    item.preparing = false;
    if (full) full.width = full.height = 0;
    if (ocrSrc && ocrSrcOwned) releaseSource(ocrSrc);
  }
  if (currentItem() === item) {
    setImage(item.displayUrl);
    renderStatus(item);
    updateFilename();
  }
}

async function readItem(item) {
  const token = item.token;
  item.ocr.state = 'working';
  item.ocr.phase = '';
  if (currentItem() === item) renderStatus(item);
  let text = '';
  let texts = null;
  // 1) lecture par IA, si l'espace l'a activée
  if ((item.aiImages || (item.pdfText && aiEnabled())) && aiEnabled()) {
    item.ocr.phase = 'ai';
    if (currentItem() === item) renderStatus(item);
    try {
      const res = await cloud.aiRead({
        images: item.aiImages || [],
        text: item.pdfText ? item.pdfText.slice(0, 20000) : '',
        categories: state.settings.categories.map((c) => ({ id: c.id, label: c.label })),
      });
      if (token !== item.token) return;
      const p = fromAi(res);
      if (p.amount !== null || p.date !== null) {
        releasePrep(item);
        item.ocrBlob = item.ocrBlob2 = item.ocrBlobs = null;
        item.text = item.pdfText || '';
        item.fromPdfText = !!item.pdfText;
        item.aiUsed = true;
        applyParsed(item, p);
        item.ocr.state = 'done';
        if (currentItem() === item) {
          fillForm(item.fields, item);
          renderStatus(item);
          updateFilename();
          checkDuplicate();
        }
        return;
      }
    } catch (e) {
      if (token !== item.token) return;
      if ((e.code === 'ai_credit' || e.code === 'ai_key' || e.code === 'ai_off') && !state.aiWarned) {
        state.aiWarned = true;
        toast(
          (e.code === 'ai_credit' ? 'Le crédit de lecture par IA est épuisé' : 'La lecture par IA n\'est pas disponible') +
            ' : les tickets sont lus sur l\'appareil, de façon moins précise.',
          { kind: 'error', ms: 8000 }
        );
      }
    }
    // secours : triple lecture sur l'appareil
    if (item.prepCanvas) {
      item.ocrBlobs = await makeOcrBlobs(item.prepCanvas, token, item);
      item.ocrBlob = item.ocrBlobs.length ? item.ocrBlobs[0].blob : null;
    }
    releasePrep(item);
    if (token !== item.token) return;
    item.ocr.phase = '';
  }
  try {
    if (item.pdfText) {
      text = item.pdfText;
      item.fromPdfText = true;
    } else {
      const onProgress = (phase, p) => {
        if (token !== item.token) return;
        item.ocr.phase = phase;
        item.ocr.progress = p;
        if (currentItem() === item) renderStatus(item);
      };
      const blobs = item.ocrBlobs && item.ocrBlobs.length ? item.ocrBlobs : [{ blob: item.ocrBlob, psm: '4' }];
      const n = blobs.length + (item.ocrBlob2 ? 1 : 0);
      texts = [];
      for (let k = 0; k < blobs.length; k++) {
        const res = await recognize(blobs[k].blob, (phase, p) => onProgress(phase, phase === 'reading' ? (k + p) / n : p), { psm: blobs[k].psm });
        texts.push(res.text);
        if (k === 0) item.ocr.conf = res.confidence;
        if (token !== item.token) return;
      }
      if (item.ocrBlob2) {
        const res2 = await recognize(item.ocrBlob2, (phase, p) => onProgress(phase, phase === 'reading' ? (n - 1 + p) / n : p));
        texts = texts.map((t) => t + '\n' + res2.text);
      }
      text = texts[0];
    }
  } catch (e) {
    if (token !== item.token) return;
    item.ocr.state = 'error';
    item.ocr.message = navigator.onLine
      ? 'La lecture automatique n\'a pas fonctionné. Remplissez les informations vous-même.'
      : 'Pas de connexion internet : la lecture automatique n\'est pas disponible. Remplissez les informations vous-même.';
    item.ocrBlob = item.ocrBlob2 = item.ocrBlobs = null;
    releasePrep(item);
    if (currentItem() === item) {
      renderStatus(item);
      refreshFieldHints(item);
    }
    return;
  }
  if (token !== item.token) return;
  item.ocrBlob = item.ocrBlob2 = item.ocrBlobs = null;
  releasePrep(item);
  item.text = text;
  item.texts = texts;
  applyParsed(
    item,
    texts && texts.length > 1
      ? fuseReadings(texts, { learned: state.settings.learned, yearHint: yearHint() })
      : parseReceipt(text, { learned: state.settings.learned })
  );
  item.ocr.state = 'done';
  if (currentItem() === item) {
    fillForm(item.fields, item);
    renderStatus(item);
    updateFilename();
    checkDuplicate();
  }
}

function applyParsed(item, p) {
  const f = item.fields;
  const set = (name, value, sure) => {
    if (item.touched[name]) return;
    if (value === null || value === undefined || value === '') {
      return;
    }
    f[name] = value;
    item.auto[name] = true;
    item.sure[name] = !!sure;
  };
  set('amount', p.amount !== null ? p.amount.toFixed(2) : null, p.sure.amount);
  set('date', p.date, p.sure.date);
  set('merchant', p.merchant, p.sure.merchant);
  set('vat', p.vat !== null ? p.vat.toFixed(2) : null, p.sure.vat);
  set('currency', p.currency, true);
  set('payment', p.payment, true);
  if (p.category && catById(p.category)) set('category', p.category, true);
}

/* ---- lecture par IA (Claude Haiku, via le serveur de l'espace) ---- */

function aiEnabled() {
  return cloud.aiAvailable() && state.settings.aiRead !== false && navigator.onLine !== false;
}

/** Image JPEG (base64) d'au plus 2400 px de côté et 3,6 millions de pixels, pour l'IA. */
function canvasToB64Jpeg(canvas) {
  const f = Math.min(1, 2400 / Math.max(canvas.width, canvas.height), Math.sqrt(3.6e6 / (canvas.width * canvas.height)));
  let c = canvas;
  if (f < 1) {
    c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(canvas.width * f));
    c.height = Math.max(1, Math.round(canvas.height * f));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, c.width, c.height);
  }
  const b64 = c.toDataURL('image/jpeg', 0.85).split(',')[1];
  if (c !== canvas) c.width = c.height = 0;
  return b64;
}

async function makeOcrBlobs(prep, token, item) {
  // triple lecture : trois versions de l'image, fusionnées ensuite chiffre par chiffre
  const variants = ocrVariants(prep);
  const blobs = [];
  for (const v of variants) {
    if (token !== item.token) break;
    blobs.push({ blob: await canvasToBlob(v.canvas, 'image/png'), psm: v.psm });
    if (v.canvas !== prep) v.canvas.width = v.canvas.height = 0;
  }
  return blobs;
}

function releasePrep(item) {
  if (item.prepCanvas) {
    item.prepCanvas.width = item.prepCanvas.height = 0;
    item.prepCanvas = null;
  }
  item.aiImages = null;
}

const AI_PAYMENT = { carte: 'Carte', twint: 'TWINT', especes: 'Espèces', virement: 'Virement', autre: 'Autre' };

/** Réponse de l'IA -> même forme que la lecture sur l'appareil. */
function fromAi(r) {
  const unsure = new Set(Array.isArray(r.unsure) ? r.unsure : []);
  const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null);
  let date = typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null;
  if (date && (date > todayIso() || isNaN(Date.parse(date)))) {
    date = null;
  }
  const amount = num(r.amount);
  let vat = num(r.vat);
  if (vat !== null && amount !== null && vat > amount * 0.3) vat = null;
  const merchant = typeof r.merchant === 'string' ? r.merchant.replace(/\s+/g, ' ').trim().slice(0, 80) : null;
  const currency = typeof r.currency === 'string' && /^[A-Za-z]{3}$/.test(r.currency.trim()) ? r.currency.trim().toUpperCase() : null;
  // catégorie apprise pour ce commerçant d'abord, sinon celle proposée par l'IA
  let category = null;
  const learned = state.settings.learned || {};
  const mk = merchant ? merchantKey(merchant) : '';
  if (mk && learned[mk] && catById(learned[mk])) category = learned[mk];
  else if (typeof r.category === 'string' && catById(r.category)) category = r.category;
  return {
    amount,
    date,
    vat,
    merchant: merchant || null,
    currency,
    payment: AI_PAYMENT[r.payment] || null,
    category,
    sure: {
      amount: amount !== null && !unsure.has('amount'),
      date: date !== null && !unsure.has('date'),
      vat: vat !== null && !unsure.has('vat'),
      merchant: !!merchant && !unsure.has('merchant'),
    },
  };
}

/** Année la plus fréquente parmi les 12 derniers tickets enregistrés (au moins 3), pour corriger 2026 lu au lieu de 2025. */
function yearHint() {
  const recent = state.receipts
    .filter((r) => r.date && !r.pendingDelete)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 12);
  if (recent.length < 3) return null;
  const c = {};
  recent.forEach((r) => (c[r.date.slice(0, 4)] = (c[r.date.slice(0, 4)] || 0) + 1));
  const best = Object.keys(c).sort((a, b) => c[b] - c[a])[0];
  return c[best] >= 3 ? +best : null;
}

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      if (state.mode !== 'new' || !state.queue.length) break;
      const q = state.queue;
      const cur = q[state.qi];
      const order = [cur].concat(q.slice(state.qi + 1, state.qi + 3), q.slice(0, state.qi)).filter(Boolean);
      // 1) afficher la photo courante au plus vite, 2) la lire, 3) préparer les suivantes
      let job = null;
      if (cur && !cur.ready && !cur.error) job = () => prepareDisplay(cur);
      else if (cur && cur.ready && cur.ocr.state === 'pending') job = () => readItem(cur);
      else {
        const nxt = order.find((it) => !it.ready && !it.error && q.indexOf(it) <= state.qi + 2);
        if (nxt) job = () => prepareDisplay(nxt);
        else {
          const toRead = order.find((it) => it.ready && it.ocr.state === 'pending');
          if (toRead) job = () => readItem(toRead);
        }
      }
      if (!job) break;
      await job();
      await nextFrame();
    }
  } finally {
    pumping = false;
  }
}

/* ---- enregistrement ---- */

function readForm() {
  const f = formTarget();
  f.amount = $('f-amount').value.trim();
  f.currency = $('f-currency').value;
  f.date = $('f-date').value;
  f.merchant = $('f-merchant').value.trim();
  f.vat = $('f-vat').value.trim();
  f.note = $('f-note').value.trim();
  return {
    amount: parseUserAmount(f.amount),
    currency: f.currency,
    date: f.date,
    merchant: f.merchant,
    vat: f.vat ? parseUserAmount(f.vat) : null,
    note: f.note,
    category: f.category || null,
    payment: f.payment || null,
  };
}

function validate(v) {
  let ok = true;
  let focus = null;
  if (v.vat === null && $('f-vat').value.trim()) {
    setFieldState('vat', 'check', 'Ce montant de TVA n\'est pas un nombre.');
    $('rv-more').open = true;
    ok = false;
    focus = focus || 'f-vat';
  }
  if (!v.date || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) {
    setFieldState('date', 'check', 'Indiquez la date du ticket.');
    ok = false;
    focus = 'f-date';
  }
  if (v.amount === null || v.amount <= 0) {
    setFieldState('amount', 'check', $('f-amount').value.trim() ? 'Ce montant n\'est pas un nombre valable (ex. 23.50).' : 'Indiquez le montant total payé.');
    ok = false;
    focus = 'f-amount';
  }
  if (!ok && focus) {
    const el = $(focus);
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => el.focus(), 250);
  }
  return ok;
}

async function finalBytes(item) {
  if (item.kind === 'image') {
    if (item.keepOriginal && item.rotation === 0) {
      return { data: await blobToArrayBuffer(item.file), mime: item.file.type, ext: extFromMime(item.file.type) };
    }
    let src;
    let fromCanvas = false;
    if (item.canvasSrc) {
      src = item.canvasSrc;
      fromCanvas = true;
    } else {
      src = (await decodeImageFile(item.file))[0];
    }
    const c = drawScaled(src, 2400, item.rotation);
    if (!fromCanvas) releaseSource(src);
    const blob = await canvasToBlob(c, 'image/jpeg', 0.86);
    c.width = c.height = 0;
    return { data: await blobToArrayBuffer(blob), mime: 'image/jpeg', ext: 'jpg' };
  }
  let data = null;
  if (item.kind === 'pdfpage') data = await extractPage(item.pdf.bytes, item.pageNo - 1, item.rotation);
  else data = item.rotation ? await rotatePdf(item.pdf.bytes, item.rotation) : item.pdf.bytes;
  if (data) return { data: data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), mime: 'application/pdf', ext: 'pdf' };
  // PDF protégé : on garde l'image de la page
  const c = await renderPage(item.pdf.doc, item.pageNo || 1, 2400, item.rotation);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.88);
  c.width = c.height = 0;
  return { data: await blobToArrayBuffer(blob), mime: 'image/jpeg', ext: 'jpg' };
}

function learnCategory(merchant, category) {
  const key = merchantKey(merchant);
  if (!key || !category) return;
  if (state.settings.learned[key] !== category) {
    state.settings.learned[key] = category;
    saveSettings();
    if (cloud.isConnected()) cloud.learn(key, category);
  }
}

function requestPersist() {
  if (state.persisted || !navigator.storage || !navigator.storage.persist) return;
  state.persisted = true;
  navigator.storage.persist().catch(() => {});
}

function storageErrorMessage(e) {
  if (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''))) {
    return 'Plus assez de place sur cet appareil. Créez une sauvegarde (Réglages), puis libérez de la place.';
  }
  return 'L\'enregistrement a échoué. Réessayez.';
}

async function saveCurrent() {
  if (state.mode === 'edit') return saveEdit();
  const item = currentItem();
  if (!item) return;
  const v = readForm();
  if (!validate(v)) return;
  if (item.error) {
    toast(item.error, { kind: 'error' });
    return;
  }
  if (!item.ready) {
    toast('La photo est encore en cours d\'ouverture, un instant…');
    return;
  }
  const btn = $('rv-save');
  btn.disabled = true;
  btn.textContent = 'Enregistrement…';
  let receipt;
  try {
    const bytes = await finalBytes(item);
    const id = uid();
    const seq = nextSeqLocal(v.date);
    const now = Date.now();
    receipt = {
      id,
      date: v.date,
      year: parseInt(v.date.slice(0, 4), 10),
      seq,
      fileName: receiptFileName(v.date, seq, bytes.ext),
      merchant: v.merchant,
      amount: v.amount,
      vat: v.vat,
      currency: v.currency,
      category: v.category,
      payment: v.payment,
      note: v.note,
      mime: bytes.mime,
      ext: bytes.ext,
      size: bytes.data.byteLength,
      pages: item.kind === 'pdfdoc' ? item.pdf.pages : 1,
      source: item.source,
      originalName: item.name,
      createdAt: now,
      updatedAt: now,
      ocrText: String(item.text || '').slice(0, 4000),
    };
    if (cloud.isConnected()) {
      const ci = cloud.getInfo();
      Object.assign(receipt, { team: ci.teamId, sync: 'pending', needsUpload: true, hasLocalFile: true, addedBy: ci.me.name, localRev: 1 });
    }
    const thumb = item.thumbBlob ? await blobToArrayBuffer(item.thumbBlob) : null;
    const preview = bytes.ext === 'pdf' && item.displayBlob ? await blobToArrayBuffer(item.displayBlob) : null;
    await db.putReceipt(receipt, { id, data: bytes.data, mime: bytes.mime }, { id, thumb, preview });
  } catch (e) {
    btn.disabled = false;
    updateCount();
    ask({ title: 'Ticket non enregistré', text: storageErrorMessage(e) });
    return;
  }
  state.receipts.push(receipt);
  state.savedInSession++;
  learnCategory(v.merchant, v.category);
  requestPersist();
  if (cloud.isConnected()) cloud.requestSync(300);
  // tampon "Enregistré"
  const stamp = $('rv-stamp');
  stamp.classList.remove('on');
  void stamp.offsetWidth;
  stamp.classList.add('on');
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  await new Promise((r) => setTimeout(r, reduce ? 350 : 750));
  try {
    releaseItem(item);
  } catch (e) {
    /* rien de grave : le ticket est enregistré */
  }
  state.queue.splice(state.qi, 1);
  if (receipt.year !== state.year && state.queue.length === 0) state.year = receipt.year;
  if (!state.queue.length) {
    const n = state.savedInSession;
    state.closingReview = true;
    requestClose('review');
    const offline = cloud.isConnected() && !navigator.onLine;
    toast(
      (n > 1 ? n + ' tickets enregistrés.' : 'Ticket enregistré : ' + receipt.fileName) +
        (offline ? ' Envoi dans l\'espace dès que la connexion revient.' : ''),
      { kind: 'ok', ms: offline ? 6500 : 4500 }
    );
    return;
  }
  showItem(Math.min(state.qi, state.queue.length - 1));
  pump();
}

function releaseItem(item) {
  if (item.displayUrl) URL.revokeObjectURL(item.displayUrl);
  item.displayUrl = null;
  item.displayBlob = null;
  item.ocrBlob = item.ocrBlob2 = item.ocrBlobs = null;
  releasePrep(item);
  item.token++;
  if (item.canvasSrc) releaseSource(item.canvasSrc);
  if (item.pdf) {
    item.pdf.refs--;
    if (item.pdf.refs <= 0 && item.pdf.doc) {
      closePdf(item.pdf.doc);
      item.pdf.doc = null;
    }
  }
}

function skipCurrent() {
  const item = currentItem();
  if (!item) return;
  releaseItem(item);
  state.queue.splice(state.qi, 1);
  if (!state.queue.length) {
    state.closingReview = true;
    requestClose('review');
    if (state.savedInSession) toast(state.savedInSession > 1 ? state.savedInSession + ' tickets enregistrés.' : '1 ticket enregistré.', { kind: 'ok' });
    return;
  }
  showItem(Math.min(state.qi, state.queue.length - 1));
  pump();
}

async function confirmCloseReview() {
  const left = state.queue.length;
  const v = await ask({
    title: 'Arrêter la vérification ?',
    text:
      left > 1
        ? left + ' tickets ne sont pas encore enregistrés. Si vous arrêtez, ils ne seront pas gardés.'
        : 'Ce ticket n\'est pas encore enregistré. Si vous arrêtez, il ne sera pas gardé.',
    buttons: [
      { label: 'Continuer la vérification', value: false, kind: 'primary' },
      { label: 'Arrêter sans enregistrer', value: true, kind: 'danger' },
    ],
  });
  if (v) {
    state.closingReview = true;
    requestClose('review');
  }
}

function closeReviewNow() {
  $('review').hidden = true;
  if (state.mode === 'new') {
    state.queue.forEach(releaseItem);
    state.queue = [];
  } else {
    if (state.editUrl) URL.revokeObjectURL(state.editUrl);
    state.editUrl = null;
    state.editing = null;
  }
  state.mode = 'new';
  state.closingReview = false;
  renderHome();
}

function rotateCurrent() {
  const item = currentItem();
  if (!item) return;
  item.rotation = (item.rotation + 90) % 360;
  item.token++;
  item.ready = false;
  item.keepOriginal = false;
  item.pdfText = null;
  item.fromPdfText = false;
  item.ocrBlob = item.ocrBlob2 = item.ocrBlobs = null;
  releasePrep(item);
  item.ocr = { state: 'pending', progress: 0, conf: null, phase: '' };
  // les champs remplis automatiquement seront relus
  Object.keys(item.auto).forEach((k) => {
    if (!item.touched[k]) item.fields[k] = k === 'currency' ? state.settings.currency : k === 'category' || k === 'payment' ? null : '';
  });
  item.auto = {};
  item.sure = {};
  setImage(null);
  fillForm(item.fields, item);
  renderStatus(item);
  pump();
}

/* ================================================================== */
/* Modification d'un ticket existant                                   */
/* ================================================================== */

async function openEdit(id) {
  const r = state.receipts.find((x) => x.id === id);
  if (!r) return;
  state.mode = 'edit';
  state.editing = r;
  state.editFields = {
    amount: r.amount !== null && r.amount !== undefined ? r.amount.toFixed(2) : '',
    currency: r.currency || state.settings.currency,
    date: r.date,
    merchant: r.merchant || '',
    vat: typeof r.vat === 'number' ? r.vat.toFixed(2) : '',
    category: r.category,
    payment: r.payment,
    note: r.note || '',
  };
  $('review').hidden = false;
  openOverlay('review');
  setReviewMode();
  $('rv-title').textContent = 'Ticket du ' + fmtDate(r.date);
  $('rv-retake').hidden = true;
  updateCount();
  $('rv-status').innerHTML = '';
  $('rv-status').className = 'status';
  $('rv-dup').hidden = true;
  $('rv-stamp').classList.remove('on');
  $('review').querySelector('.sheet-body').scrollTop = 0;
  fillForm(state.editFields, null);
  updateFilename();
  setImage(null);
  if (cloud.isConnected() && r.addedBy) {
    $('rv-status').className = 'status';
    $('rv-status').textContent = 'Ajouté par ' + r.addedBy + (r.updatedBy && r.updatedBy !== r.addedBy ? ', modifié par ' + r.updatedBy : '') + '.';
  }
  try {
    const p = await db.getPreview(id);
    let blob;
    if (p && p.preview) blob = new Blob([p.preview], { type: 'image/jpeg' });
    else {
      const f = await getFileBytes(r, true);
      if (f) blob = new Blob([f.data], { type: f.mime || r.mime || 'image/jpeg' });
    }
    if (blob && state.editing === r) {
      state.editUrl = URL.createObjectURL(blob);
      setImage(state.editUrl);
    }
  } catch (e) {
    if (state.editing === r) {
      $('rv-loading').hidden = true;
      toast('La photo de ce ticket n\'a pas pu être chargée (pas de connexion ?).', { kind: 'error' });
    }
  }
}

/** Fichier d'un ticket : sur l'appareil, sinon téléchargé depuis l'espace partagé (et gardé si `keep`). */
async function getFileBytes(r, keep) {
  const f = await db.getFile(r.id);
  if (f && f.data) return { data: f.data, mime: f.mime || r.mime };
  if (!r.team) return null;
  if (r.ext === 'pdf' && keep) {
    // pour l'affichage d'un PDF, l'aperçu image suffit
    const prevUrls = r.remotePreview ? await cloud.downloadUrls([r.id], 'preview') : {};
    if (prevUrls[r.id]) {
      const prev = await cloud.fetchBytes(prevUrls[r.id]);
      await db.putPreviewPart(r.id, { preview: prev });
      return { data: prev, mime: 'image/jpeg' };
    }
  }
  const urls = await cloud.downloadUrls([r.id], 'file');
  if (!urls[r.id]) return null;
  const data = await cloud.fetchBytes(urls[r.id]);
  if (keep) {
    await db.putFile({ id: r.id, data, mime: r.mime });
    const cur = await db.getReceipt(r.id);
    if (cur) {
      cur.hasLocalFile = true;
      await db.updateReceipt(cur);
      const i = state.receipts.findIndex((x) => x.id === r.id);
      if (i !== -1) state.receipts[i] = cur;
    }
  }
  return { data, mime: r.mime };
}

async function saveEdit() {
  const r = state.editing;
  if (!r || state.savingEdit) return;
  const v = readForm();
  if (!validate(v)) return;
  state.savingEdit = true;
  $('rv-save').disabled = true;
  const updated = Object.assign({}, r, {
    amount: v.amount,
    currency: v.currency,
    merchant: v.merchant,
    vat: v.vat,
    note: v.note,
    category: v.category,
    payment: v.payment,
    updatedAt: Date.now(),
  });
  if (v.date !== r.date) {
    updated.date = v.date;
    updated.year = parseInt(v.date.slice(0, 4), 10);
    updated.seq = nextSeqLocal(v.date, r.id);
    updated.fileName = receiptFileName(v.date, updated.seq, r.ext);
  }
  if (r.team) {
    updated.sync = 'pending';
    updated.localRev = (r.localRev || 0) + 1;
    if (cloud.isConnected()) updated.updatedBy = cloud.getInfo().me.name;
  }
  try {
    await db.updateReceipt(updated);
  } catch (e) {
    ask({ title: 'Modifications non enregistrées', text: storageErrorMessage(e) });
    return;
  } finally {
    state.savingEdit = false;
    $('rv-save').disabled = false;
  }
  const i = state.receipts.findIndex((x) => x.id === r.id);
  state.receipts[i] = updated;
  learnCategory(v.merchant, v.category);
  if (r.team) cloud.requestSync(200);
  requestClose('review');
  toast(updated.fileName !== r.fileName ? 'Modifié. Nouveau nom : ' + updated.fileName : 'Modifications enregistrées.', { kind: 'ok' });
}

async function deleteEdit() {
  const r = state.editing;
  if (!r) return;
  if (r.team) return deleteShared(r);
  let removed;
  try {
    removed = await db.deleteReceipt(r.id);
  } catch (e) {
    toast('La suppression a échoué.', { kind: 'error' });
    return;
  }
  state.receipts = state.receipts.filter((x) => x.id !== r.id);
  dropThumb(r.id);
  requestClose('review');
  toast('Ticket supprimé.', {
    action: {
      label: 'Annuler',
      run: async () => {
        await db.putReceipt(removed.receipt, removed.file, removed.preview);
        state.receipts.push(removed.receipt);
        renderHome();
      },
    },
  });
}

async function deleteShared(r) {
  const cur = (await db.getReceipt(r.id)) || r;
  const before = Object.assign({}, cur);
  cur.pendingDelete = true;
  cur.sync = 'pending';
  await db.updateReceipt(cur);
  const i = state.receipts.findIndex((x) => x.id === r.id);
  if (i !== -1) state.receipts[i] = cur;
  requestClose('review');
  // on attend un peu avant d'envoyer : le temps de pouvoir annuler
  cloud.requestSync(9000);
  toast('Ticket supprimé pour tout le monde.', {
    action: {
      label: 'Annuler',
      run: async () => {
        const now = await db.getReceipt(r.id);
        const back = Object.assign({}, now || before, { pendingDelete: false, sync: 'pending', localRev: (before.localRev || 0) + 1 });
        if (!now) {
          back.needsUpload = false;
          back.hasLocalFile = false;
        }
        await db.updateReceipt(back);
        await reloadReceipts();
        renderHome();
        cloud.requestSync(200);
      },
    },
  });
}

async function downloadEditFile() {
  const r = state.editing;
  if (!r) return;
  let f;
  try {
    f = await getFileBytes(r, false);
  } catch (e) {
    toast('Téléchargement impossible : pas de connexion ?', { kind: 'error' });
    return;
  }
  if (!f) return;
  offerFile(new Blob([f.data], { type: f.mime || r.mime }), r.fileName, 'Justificatif');
}

/* ================================================================== */
/* Visionneuse                                                         */
/* ================================================================== */

let viewerUrl = null;
async function openViewer() {
  let url = $('rv-img').src;
  if (!url) return;
  if (state.mode === 'edit' && state.editing && state.editing.ext !== 'pdf') {
    const f = await getFileBytes(state.editing, true).catch(() => null);
    if (f) {
      viewerUrl = URL.createObjectURL(new Blob([f.data], { type: f.mime || 'image/jpeg' }));
      url = viewerUrl;
    }
  }
  $('vw-img').src = url;
  $('viewer').classList.remove('zoomed');
  $('vw-toggle').textContent = 'Zoomer';
  $('viewer').hidden = false;
  openOverlay('viewer');
}

function closeViewerNow() {
  $('viewer').hidden = true;
  $('vw-img').removeAttribute('src');
  if (viewerUrl) URL.revokeObjectURL(viewerUrl);
  viewerUrl = null;
}

function toggleZoom() {
  const z = $('viewer').classList.toggle('zoomed');
  $('vw-toggle').textContent = z ? 'Vue entière' : 'Zoomer';
}

/* ================================================================== */
/* Exports                                                             */
/* ================================================================== */

function exportOpts(year, getFile) {
  const shared = cloud.isConnected();
  return {
    year,
    company: shared ? cloud.getInfo().teamName : state.settings.company,
    categories: state.settings.categories,
    currency: state.settings.currency,
    showAddedBy: shared,
    getFile,
  };
}

/** Avant un export dans l'espace partagé : on récupère les derniers tickets des collègues. */
async function freshenShared() {
  if (!cloud.isConnected() || !navigator.onLine) return;
  busy.set('Mise à jour avec l\'espace de la société…');
  await cloud.syncNow();
  await reloadReceipts();
  renderHome();
}

/** Fonction qui donne le fichier de chaque ticket (téléchargé si besoin pour les tickets des collègues). */
async function fileGetter(list) {
  const missing = list.filter((r) => r.team && r.hasLocalFile === false).map((r) => r.id);
  const urls = missing.length ? await cloud.downloadUrls(missing, 'file') : {};
  return async (r) => {
    if (urls[r.id]) return cloud.fetchBytes(urls[r.id]);
    const f = await db.getFile(r.id);
    return f ? f.data : null;
  };
}

async function offerFile(blob, name, what) {
  if (!platform.touch) {
    downloadBlob(blob, name);
    toast(name + ' est téléchargé (dossier Téléchargements).', { kind: 'ok', ms: 6000 });
    return;
  }
  const share = canShareFile(blob, name);
  await ask({
    title: what + ' prêt',
    html: '<p class="mono">' + escapeHtml(name) + '</p><p>' + (share ? 'Enregistrez-le dans vos fichiers ou envoyez-le (e-mail, WhatsApp…).' : 'Le fichier va être téléchargé sur cet appareil.') + '</p>',
    buttons: (share
      ? [
          {
            label: 'Enregistrer ou envoyer',
            value: 'share',
            kind: 'primary',
            run: () => {
              shareFile(blob, name).catch((e) => {
                if (!e || e.name !== 'AbortError') downloadBlob(blob, name);
              });
            },
          },
          { label: 'Télécharger', value: 'dl', kind: 'secondary', run: () => downloadBlob(blob, name) },
        ]
      : [{ label: 'Télécharger', value: 'dl', kind: 'primary', run: () => downloadBlob(blob, name) }]
    ).concat([{ label: 'Fermer', value: null, kind: 'text' }]),
  });
}

async function exportExcel() {
  if (!receiptsOfYear(state.year).length) return;
  busy.show('Préparation du tableau Excel ' + state.year + '…');
  let blob;
  try {
    await freshenShared();
    busy.set('Préparation du tableau Excel ' + state.year + '…');
    const list = receiptsOfYear(state.year);
    blob = await buildYearWorkbook(list, exportOpts(state.year));
  } catch (e) {
    busy.hide();
    toast('Le tableau n\'a pas pu être créé.', { kind: 'error' });
    return;
  }
  busy.hide();
  offerFile(blob, 'Frais_' + state.year + '.xlsx', 'Tableau Excel ' + state.year);
}

async function exportZip() {
  if (!receiptsOfYear(state.year).length) return;
  busy.show('Préparation des photos ' + state.year + '…');
  let blob;
  try {
    await freshenShared();
    busy.set('Préparation des photos ' + state.year + '…');
    const list = receiptsOfYear(state.year);
    blob = await buildYearZip(list, exportOpts(state.year, await fileGetter(list)), (p) => busy.set(null, p));
  } catch (e) {
    busy.hide();
    toast(
      e && e.code === 'network' ? 'Pas de connexion : les photos des collègues ne peuvent pas être téléchargées.' : 'L\'archive n\'a pas pu être créée.',
      { kind: 'error', ms: 6000 }
    );
    return;
  }
  busy.hide();
  offerFile(blob, 'Frais_' + state.year + '_photos.zip', 'Dossier des photos ' + state.year);
}

async function exportBackup() {
  if (!activeReceipts().length) {
    toast('Aucun ticket à sauvegarder pour l\'instant.');
    return;
  }
  busy.show('Création de la sauvegarde…');
  let blob;
  try {
    await freshenShared();
    busy.set('Création de la sauvegarde…');
    const list = activeReceipts();
    const settings = Object.assign({}, state.settings, { onboarded: true }, cloud.isConnected() ? { company: cloud.getInfo().teamName } : {});
    blob = await buildBackup(list, settings, (p) => busy.set(null, p), await fileGetter(list), cloud.isConnected());
  } catch (e) {
    busy.hide();
    toast(
      e && e.code === 'network' ? 'Pas de connexion : les photos des collègues ne peuvent pas être téléchargées.' : 'La sauvegarde n\'a pas pu être créée.',
      { kind: 'error', ms: 6000 }
    );
    return;
  }
  busy.hide();
  await db.setMeta('lastBackup', Date.now());
  offerFile(blob, 'MesFrais_sauvegarde_' + todayIso() + '.zip', 'Sauvegarde');
}

async function makePreviewFromBytes(data, mime) {
  if (mime === 'application/pdf') {
    const doc = await openPdf(data);
    const c = await renderPage(doc, 1, 1600, 0);
    const preview = await canvasToBlob(c, 'image/jpeg', 0.86);
    const thumb = await makeThumb(c);
    c.width = c.height = 0;
    closePdf(doc);
    return { thumb: await blobToArrayBuffer(thumb), preview: await blobToArrayBuffer(preview) };
  }
  const srcs = await decodeImageFile(new File([data], 'image', { type: mime }));
  const thumb = await makeThumb(srcs[0]);
  srcs.forEach(releaseSource);
  return { thumb: await blobToArrayBuffer(thumb), preview: null };
}

async function doRestore(zip) {
  const ok = await ask({
    title: 'Restaurer cette sauvegarde ?',
    text: 'Les tickets de la sauvegarde seront ajoutés à ceux de cet appareil. Rien ne sera effacé.',
    buttons: [
      { label: 'Restaurer', value: true, kind: 'primary' },
      { label: 'Annuler', value: false, kind: 'text' },
    ],
  });
  if (!ok) return;
  busy.show('Restauration en cours…');
  try {
    const res = await restoreBackup(zip, makePreviewFromBytes, (p) => busy.set(null, p));
    if (res.settings) {
      const s = res.settings;
      if (!state.settings.company && s.company) state.settings.company = s.company;
      (s.categories || []).forEach((c) => {
        if (!catById(c.id)) state.settings.categories.splice(state.settings.categories.length - 1, 0, c);
      });
      state.settings.learned = Object.assign({}, s.learned || {}, state.settings.learned);
      await saveSettings();
    }
    if (cloud.isConnected() && res.addedList.length) await cloud.adoptLocal(res.addedList);
    state.receipts = await db.allReceipts();
    busy.hide();
    renderHome();
    if (!$('settings').hidden) renderSettings();
    toast(
      res.added
        ? res.added + (res.added > 1 ? ' tickets restaurés.' : ' ticket restauré.') + (res.skipped ? ' ' + res.skipped + ' déjà présents.' : '')
        : 'Tous les tickets de cette sauvegarde étaient déjà présents.',
      { kind: 'ok', ms: 6000 }
    );
  } catch (e) {
    busy.hide();
    ask({ title: 'Restauration impossible', text: 'La sauvegarde n\'a pas pu être lue complètement. ' + storageErrorMessage(e) });
  }
}

async function restoreFromFile(file) {
  busy.show('Ouverture de la sauvegarde…');
  let zip;
  try {
    const JSZip = await getJSZip();
    zip = await JSZip.loadAsync(file);
  } catch (e) {
    busy.hide();
    toast('Ce fichier n\'est pas une sauvegarde de Mes Frais.', { kind: 'error' });
    return;
  }
  busy.hide();
  if (!zip.file(BACKUP_MARKER)) {
    toast('Ce fichier n\'est pas une sauvegarde de Mes Frais.', { kind: 'error' });
    return;
  }
  doRestore(zip);
}

/* ================================================================== */
/* Réglages                                                            */
/* ================================================================== */

function openSettings() {
  renderSettings();
  $('settings').hidden = false;
  openOverlay('settings');
}

async function renderSettings() {
  const shared = cloud.isConnected();
  $('st-company').value = shared ? cloud.getInfo().teamName : state.settings.company;
  $('st-company-label').textContent = shared ? 'Nom de l\'espace et de la société (pour tout le monde)' : 'Nom affiché en haut du tableau Excel';
  $('st-currency').value = state.settings.currency;
  $('st-version').textContent = VERSION;
  $('st-install').hidden = platform.standalone;
  $('st-wipe-section').hidden = shared;
  renderTeamSection();
  const ul = $('st-cats');
  ul.innerHTML = '';
  state.settings.categories.forEach((c) => {
    const li = document.createElement('li');
    li.innerHTML = '<span><span aria-hidden="true">' + c.icon + '</span> ' + escapeHtml(c.label) + '</span>';
    if (c.id !== 'autre') {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-text danger';
      b.textContent = 'Retirer';
      b.setAttribute('aria-label', 'Retirer la catégorie ' + c.label);
      b.addEventListener('click', () => removeCategory(c.id));
      li.appendChild(b);
    }
    ul.appendChild(li);
  });
  const n = activeReceipts().length;
  let info = n + (n > 1 ? ' tickets' : ' ticket') + (shared ? ' dans l\'espace de la société' : ' sur cet appareil');
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      info += ', ' + fmtBytes(est.usage) + ' utilisés';
    }
  } catch (e) {
    /* pas d'information */
  }
  const last = await db.getMeta('lastBackup');
  info += '. ' + (last ? 'Dernière sauvegarde : ' + fmtDate(new Date(last).toISOString().slice(0, 10)) + '.' : 'Aucune sauvegarde créée pour l\'instant.');
  $('st-storage').textContent = info;
}

async function removeCategory(id) {
  const c = catById(id);
  const used = activeReceipts().filter((r) => r.category === id);
  if (used.length) {
    const ok = await ask({
      title: 'Retirer « ' + c.label + ' » ?',
      text: used.length + (used.length > 1 ? ' tickets utilisent' : ' ticket utilise') + ' cette catégorie. Ils seront classés dans « Autre ».',
      buttons: [
        { label: 'Retirer la catégorie', value: true, kind: 'danger' },
        { label: 'Annuler', value: false, kind: 'text' },
      ],
    });
    if (!ok) return;
    for (const r of used) {
      r.category = 'autre';
      if (r.team) {
        r.sync = 'pending';
        r.localRev = (r.localRev || 0) + 1;
      }
      await db.updateReceipt(r);
    }
  }
  state.settings.categories = state.settings.categories.filter((x) => x.id !== id);
  Object.keys(state.settings.learned).forEach((k) => {
    if (state.settings.learned[k] === id) delete state.settings.learned[k];
  });
  await saveSettings();
  if (cloud.isConnected()) cloud.updateTeam({ settings: { categories: state.settings.categories } });
  renderSettings();
  renderHome();
}

async function addCategory() {
  const input = $('st-cat-new');
  const label = input.value.trim().slice(0, 40);
  if (!label) return;
  if (state.settings.categories.some((c) => c.label.toLowerCase() === label.toLowerCase())) {
    toast('Cette catégorie existe déjà.');
    return;
  }
  const c = { id: 'c-' + uid().slice(0, 8), label, icon: '🏷️' };
  const autreIdx = state.settings.categories.findIndex((x) => x.id === 'autre');
  state.settings.categories.splice(autreIdx === -1 ? state.settings.categories.length : autreIdx, 0, c);
  input.value = '';
  renderSettings();
  toast('Catégorie « ' + label + ' » ajoutée.', { kind: 'ok' });
  await saveSettings();
  if (cloud.isConnected()) cloud.updateTeam({ settings: { categories: state.settings.categories } });
}

async function wipeAll() {
  const v = await ask({
    title: 'Effacer toutes les données ?',
    text: 'Tous les tickets et toutes les photos de cet appareil seront supprimés définitivement.',
    buttons: [
      { label: 'Créer d\'abord une sauvegarde', value: 'backup', kind: 'primary' },
      { label: 'Effacer définitivement', value: 'wipe', kind: 'danger' },
      { label: 'Annuler', value: null, kind: 'text' },
    ],
  });
  if (v === 'backup') return exportBackup();
  if (v !== 'wipe') return;
  await db.clearAll();
  state.thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  state.thumbUrls.clear();
  state.receipts = [];
  state.year = new Date().getFullYear();
  renderSettings();
  renderHome();
  toast('Toutes les données ont été effacées.');
}


/* ================================================================== */
/* Espace partagé de la société                                        */
/* ================================================================== */

/** Réglages communs reçus de l'espace (nom, devise, catégories, catégories apprises). */
function applyTeamInfo(info) {
  if (!info) return;
  const s = info.settings || {};
  state.settings.company = info.teamName;
  if (s.currency) state.settings.currency = s.currency;
  if (Array.isArray(s.categories) && s.categories.length) state.settings.categories = s.categories;
  if (s.learned) state.settings.learned = Object.assign({}, state.settings.learned, s.learned);
  saveSettings();
  renderTeamBar();
  if (!$('settings').hidden) renderSettings();
}

function syncLabel() {
  const st = cloud.getStatus();
  const n = st.pending;
  const wait = n ? n + ' en attente' : '';
  if (st.state === 'syncing') return { cls: 'is-sync', text: st.message || 'Mise à jour…' };
  if (st.state === 'offline') return { cls: 'is-off', text: 'Hors connexion' + (wait ? ' (' + wait + ')' : '') };
  if (st.state === 'error') return { cls: 'is-err', text: 'Serveur indisponible' + (wait ? ' (' + wait + ')' : '') };
  if (n) return { cls: 'is-off', text: n + (n > 1 ? ' tickets' : ' ticket') + ' à envoyer' };
  return { cls: 'is-ok', text: 'À jour' };
}

function renderTeamBar() {
  const bar = $('team-bar');
  if (!cloud.isConnected()) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  $('team-name').textContent = cloud.getInfo().teamName;
  const l = syncLabel();
  const pill = $('sync-pill');
  pill.className = 'sync-pill ' + l.cls;
  pill.textContent = l.text;
  const st = $('st-sync');
  if (st) st.textContent = l.text + (cloud.getStatus().lastOk ? ' (dernière mise à jour à ' + new Date(cloud.getStatus().lastOk).toLocaleTimeString('fr-CH', { hour: '2-digit', minute: '2-digit' }) + ')' : '');
}

function renderTeamSection() {
  const box = $('st-team');
  if (!cloud.isConnected()) {
    box.innerHTML =
      '<h3>Travailler à plusieurs</h3>' +
      '<p>Pour retrouver les mêmes tickets sur votre téléphone et votre ordinateur, et pour que vos collègues ajoutent leurs tickets au même tableau Excel.</p>' +
      '<div class="st-buttons"><button type="button" class="btn btn-primary" id="tm-login">Se connecter à mon compte</button>' +
      '<button type="button" class="btn btn-secondary" id="tm-join">Rejoindre avec un code</button>' +
      '<button type="button" class="btn btn-secondary" id="tm-create">Créer l\'espace de ma société</button></div>';
    $('tm-login').addEventListener('click', openLogin);
    $('tm-create').addEventListener('click', openCreateTeam);
    $('tm-join').addEventListener('click', () => openJoinTeam(''));
    return;
  }
  const info = cloud.getInfo();
  const people = teamPeople(info);
  let html =
    '<h3>Espace de la société</h3>' +
    '<p>Les tickets ajoutés ici par chacun vont dans le même tableau Excel. Tout le monde peut les voir et les modifier.</p>' +
    '<p class="st-small" id="st-sync"></p>' +
    (cloud.aiAvailable()
      ? '<label class="st-check"><input type="checkbox" id="tm-ai"' +
        (state.settings.aiRead !== false ? ' checked' : '') +
        '> <span><strong>Lecture des tickets par l\'IA</strong> : beaucoup plus précise (demande internet). Sinon, lecture sur l\'appareil.</span></label>'
      : '');
  if (info.account) {
    html +=
      '<div class="st-key"><p><strong>Votre compte</strong> : ' +
      escapeHtml(info.account.email) +
      '</p><p>Sur un autre téléphone ou ordinateur, touchez « Se connecter à mon compte » avec cet e-mail et votre mot de passe : vous y retrouvez tout, avec vos droits.</p>' +
      '<button type="button" class="btn-text" id="tm-pass">Changer le mot de passe</button></div>';
  } else {
    html +=
      '<div class="st-key st-key-warn"><p><strong>Créez votre compte</strong> (e-mail et mot de passe) pour vous connecter sur vos autres appareils et garder vos droits, même si ce téléphone est perdu.</p>' +
      '<button type="button" class="btn btn-primary" id="tm-register">Créer mon compte</button></div>';
  }
  html +=
    '<p class="st-me">Vous apparaissez comme <strong>' +
    escapeHtml(info.me.name) +
    '</strong> <button type="button" class="btn-text" id="tm-rename">Changer</button></p>' +
    '<h4 class="st-h4">Membres (' +
    people.length +
    ')</h4><ul class="st-members">';
  people.forEach((p, i) => {
    let sub;
    if (p.kind === 'account') sub = escapeHtml(p.email) + ' · ' + p.devices + (p.devices > 1 ? ' appareils connectés' : ' appareil connecté');
    else sub = 'sans compte' + (p.created_at ? ' · appareil ajouté le ' + fmtDate(String(p.created_at).slice(0, 10)) : '');
    let actions = '';
    if (info.me.isAdmin && !p.me) {
      actions =
        '<span class="st-actions">' +
        '<button type="button" class="btn-text" data-admin="' + i + '">' + (p.is_admin ? 'Retirer les droits' : 'Nommer responsable') + '</button>' +
        (p.kind === 'account' ? '<button type="button" class="btn-text" data-reset="' + i + '">Nouveau mot de passe</button>' : '') +
        '<button type="button" class="btn-text danger" data-remove="' + i + '">Retirer</button></span>';
    }
    html +=
      '<li><span>' +
      escapeHtml(p.name) +
      (p.me ? ' <span class="st-tag">vous</span>' : '') +
      (p.is_admin ? ' <span class="st-tag">responsable</span>' : '') +
      '<span class="st-since">' + sub + '</span></span>' +
      actions +
      '</li>';
  });
  html +=
    '</ul><div class="st-key"><p><strong>Code d\'invitation</strong> : pour qu\'une nouvelle personne rejoigne l\'espace.</p>' +
    '<p class="invite-code mono" id="tm-code">' +
    escapeHtml(cloud.formatCode(info.inviteCode || '')) +
    '</p><button type="button" class="btn-text" id="tm-copy-code">Copier le code</button></div>' +
    '<div class="st-buttons"><button type="button" class="btn btn-primary" id="tm-invite">Inviter quelqu\'un</button>' +
    (info.me.isAdmin ? '<button type="button" class="btn btn-secondary" id="tm-rotate">Changer le code d\'invitation</button>' : '') +
    '<button type="button" class="btn-text danger" id="tm-leave">' +
    (info.account ? 'Se déconnecter de cet appareil' : 'Quitter l\'espace sur cet appareil') +
    '</button></div>';
  box.innerHTML = html;
  $('tm-copy-code').addEventListener('click', () => copyText(cloud.formatCode(cloud.getInfo().inviteCode || ''), 'Code copié.'));
  $('tm-invite').addEventListener('click', () => openInvite(false));
  $('tm-rename').addEventListener('click', changeMyName);
  $('tm-leave').addEventListener('click', leaveTeam);
  if ($('tm-register')) $('tm-register').addEventListener('click', openRegister);
  if ($('tm-ai'))
    $('tm-ai').addEventListener('change', (e) => {
      state.settings.aiRead = !!e.target.checked;
      saveSettings();
    });
  if ($('tm-pass')) $('tm-pass').addEventListener('click', openChangePassword);
  if ($('tm-rotate')) $('tm-rotate').addEventListener('click', rotateInvite);
  box.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => removeMemberUI(people[+b.dataset.remove])));
  box.querySelectorAll('[data-admin]').forEach((b) => b.addEventListener('click', () => setAdminUI(people[+b.dataset.admin])));
  box.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => resetPasswordUI(people[+b.dataset.reset])));
  renderTeamBar();
}

/** Les personnes de l'espace : un compte (avec tous ses appareils) ou un appareil sans compte. */
function teamPeople(info) {
  const members = info.members && info.members.length ? info.members : [{ id: info.me.id, name: info.me.name, is_admin: info.me.isAdmin, account_id: info.account ? info.account.id : null }];
  const accounts = (info.accounts || []).slice();
  if (info.account && !accounts.some((a) => a.id === info.account.id))
    accounts.push({ id: info.account.id, email: info.account.email, name: info.me.name, is_admin: info.me.isAdmin });
  const people = accounts.map((a) => ({
    kind: 'account',
    id: a.id,
    name: a.name,
    email: a.email,
    is_admin: !!a.is_admin,
    devices: Math.max(1, members.filter((m) => m.account_id === a.id).length),
    me: !!(info.account && info.account.id === a.id),
  }));
  members
    .filter((m) => !m.account_id)
    .forEach((m) => people.push({ kind: 'device', id: m.id, name: m.name, is_admin: !!m.is_admin, created_at: m.created_at, me: m.id === info.me.id }));
  return people;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function checkEmailPassword(v, confirm) {
  if (!EMAIL_RE.test((v.email || '').trim())) return 'Indiquez une adresse e-mail valide.';
  if ((v.password || '').length < 8) return 'Le mot de passe doit faire au moins 8 caractères.';
  if (confirm && v.password !== v.password2) return 'Les deux mots de passe ne sont pas identiques.';
  return null;
}
const ACCOUNT_FIELDS = [
  { id: 'email', label: 'Votre e-mail', type: 'email', placeholder: 'nom@exemple.ch', autocomplete: 'email' },
  { id: 'password', label: 'Choisissez un mot de passe (8 caractères minimum)', type: 'password', autocomplete: 'new-password' },
  { id: 'password2', label: 'Le même mot de passe, encore une fois', type: 'password', autocomplete: 'new-password' },
];

async function openLogin() {
  if (cloud.isConnected()) return;
  const res = await formDialog({
    title: 'Se connecter à mon compte',
    intro: '<p>Entrez l\'e-mail et le mot de passe de votre compte Mes Frais. Vous retrouverez tous les tickets de l\'espace et vos droits.</p>',
    fields: [
      { id: 'email', label: 'E-mail', type: 'email', placeholder: 'nom@exemple.ch', autocomplete: 'username' },
      { id: 'password', label: 'Mot de passe', type: 'password', autocomplete: 'current-password' },
    ],
    outro: '<p class="dlg-hint">Mot de passe oublié ? Demandez au responsable de l\'espace : il peut vous en donner un nouveau dans ses Réglages.</p>',
    submitLabel: 'Se connecter',
    validate: (v) => (!EMAIL_RE.test(v.email.trim()) ? 'Indiquez une adresse e-mail valide.' : !v.password ? 'Indiquez votre mot de passe.' : null),
    onSubmit: async (v) => {
      try {
        return await cloud.login(v.email.trim(), v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) await afterConnected('login');
}

async function openRegister() {
  const res = await formDialog({
    title: 'Créer mon compte',
    intro: '<p>Avec cet e-mail et ce mot de passe, vous pourrez vous connecter sur n\'importe quel téléphone ou ordinateur et retrouver l\'espace avec vos droits.</p>',
    fields: ACCOUNT_FIELDS,
    submitLabel: 'Créer mon compte',
    validate: (v) => checkEmailPassword(v, true),
    onSubmit: async (v) => {
      try {
        return await cloud.register(v.email.trim(), v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) {
    renderSettings();
    toast('Compte créé. Vous pouvez maintenant vous connecter sur vos autres appareils.', { kind: 'ok', ms: 6000 });
  }
}

async function openChangePassword() {
  const res = await formDialog({
    title: 'Changer le mot de passe',
    fields: [ACCOUNT_FIELDS[1], ACCOUNT_FIELDS[2]].map((f) => Object.assign({}, f, { label: f.id === 'password' ? 'Nouveau mot de passe (8 caractères minimum)' : f.label })),
    submitLabel: 'Enregistrer',
    validate: (v) => ((v.password || '').length < 8 ? 'Le mot de passe doit faire au moins 8 caractères.' : v.password !== v.password2 ? 'Les deux mots de passe ne sont pas identiques.' : null),
    onSubmit: async (v) => {
      try {
        await cloud.changePassword(v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) toast('Mot de passe changé.', { kind: 'ok' });
}

async function resetPasswordUI(p) {
  if (!p || p.kind !== 'account') return;
  const res = await formDialog({
    title: 'Nouveau mot de passe pour ' + p.name,
    intro: '<p>Choisissez un mot de passe provisoire et donnez-le à ' + escapeHtml(p.name) + '. Il pourra le changer ensuite dans ses Réglages.</p>',
    fields: [{ id: 'password', label: 'Mot de passe provisoire (8 caractères minimum)', autocomplete: 'off' }],
    submitLabel: 'Enregistrer',
    validate: (v) => ((v.password || '').length < 8 ? 'Le mot de passe doit faire au moins 8 caractères.' : null),
    onSubmit: async (v) => {
      try {
        await cloud.resetPassword(p.id, v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) toast('Nouveau mot de passe enregistré pour ' + p.name + '.', { kind: 'ok' });
}

async function setAdminUI(p) {
  if (!p) return;
  const give = !p.is_admin;
  const ok = await ask({
    title: give ? 'Nommer ' + p.name + ' responsable ?' : 'Retirer les droits de ' + p.name + ' ?',
    text: give
      ? 'Un responsable peut inviter, retirer des membres, donner un nouveau mot de passe et changer le code d\'invitation.'
      : p.name + ' pourra toujours ajouter et modifier des tickets, mais plus gérer l\'espace.',
    buttons: [
      { label: give ? 'Nommer responsable' : 'Retirer les droits', value: true, kind: 'primary' },
      { label: 'Annuler', value: false, kind: 'text' },
    ],
  });
  if (!ok) return;
  try {
    await cloud.setAdmin(p.kind === 'account' ? { accountId: p.id } : { memberId: p.id }, give);
  } catch (e) {
    toast(cloudMessage(e), { kind: 'error' });
    return;
  }
  renderSettings();
  toast(give ? p.name + ' est maintenant responsable.' : p.name + ' n\'est plus responsable.', { kind: 'ok' });
}

/**
 * Petite fenêtre de saisie. fields: [{id, label, value, placeholder, autocomplete, mono}]
 * onSubmit(values) peut lever une erreur : son message s'affiche et la fenêtre reste ouverte.
 */
function formDialog(opts) {
  return new Promise((resolve) => {
    if (dialogResolve) dialogResolve(null);
    dialogResolve = resolve;
    $('dlg-title').textContent = opts.title;
    const body = $('dlg-body');
    body.innerHTML =
      (opts.intro || '') +
      opts.fields
        .map(
          (f) =>
            '<label class="dlg-label" for="dlg-f-' +
            f.id +
            '">' +
            escapeHtml(f.label) +
            '</label><input class="input' +
            (f.mono ? ' input-code' : '') +
            '" id="dlg-f-' +
            f.id +
            '" autocomplete="' +
            (f.autocomplete || 'off') +
            '"' +
            (f.placeholder ? ' placeholder="' + escapeHtml(f.placeholder) + '"' : '') +
            (f.autocapitalize ? ' autocapitalize="' + f.autocapitalize + '"' : '') +
            (f.type ? ' type="' + f.type + '"' : '') +
            (f.type === 'email' ? ' inputmode="email" autocapitalize="none"' : '') +
            ' spellcheck="false"><p class="dlg-hint" id="dlg-h-' +
            f.id +
            '"></p>'
        )
        .join('') +
      (opts.outro || '') +
      '<p class="dlg-error" id="dlg-error" role="alert"></p>';
    opts.fields.forEach((f) => ($('dlg-f-' + f.id).value = f.value || ''));
    const helpers = {
      hint(id, text, kind) {
        const el = $('dlg-h-' + id);
        if (!el) return;
        el.textContent = text || '';
        el.className = 'dlg-hint' + (kind ? ' is-' + kind : '');
      },
    };
    const values = () => {
      const v = {};
      opts.fields.forEach((f) => (v[f.id] = $('dlg-f-' + f.id).value));
      return v;
    };
    const box = $('dlg-buttons');
    box.innerHTML = '';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'btn btn-primary';
    ok.textContent = opts.submitLabel || 'Valider';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn-text';
    cancel.textContent = 'Annuler';
    box.appendChild(ok);
    box.appendChild(cancel);
    const err = (m) => ($('dlg-error').textContent = m || '');
    const submit = async () => {
      if (ok.disabled) return;
      const v = values();
      const problem = opts.validate ? opts.validate(v) : null;
      if (problem) return err(problem);
      err('');
      ok.disabled = true;
      ok.textContent = 'Un instant…';
      try {
        const res = await opts.onSubmit(v);
        closeDialog(res === undefined ? true : res);
      } catch (e) {
        err(e && e.message ? e.message : 'Une erreur est survenue.');
        ok.disabled = false;
        ok.textContent = opts.submitLabel || 'Valider';
      }
    };
    ok.addEventListener('click', submit);
    cancel.addEventListener('click', () => closeDialog(null));
    opts.fields.forEach((f, i) => {
      const el = $('dlg-f-' + f.id);
      el.addEventListener('input', () => opts.onInput && opts.onInput(f.id, el.value, helpers));
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (i < opts.fields.length - 1) $('dlg-f-' + opts.fields[i + 1].id).focus();
        else submit();
      });
    });
    $('dialog').hidden = false;
    $('dialog').dataset.cancel = '';
    if (opts.onInput) opts.fields.forEach((f) => f.value && opts.onInput(f.id, f.value, helpers));
    const firstEmpty = opts.fields.find((f) => !f.value) || opts.fields[0];
    setTimeout(() => $('dlg-f-' + firstEmpty.id).focus(), 60);
  });
}

function cloudMessage(e) {
  if (!e) return 'Une erreur est survenue.';
  if (e.code === 'network') return 'Pas de connexion internet. Réessayez quand vous êtes connecté.';
  if (e.code === 'code') return 'Ce code ne correspond à aucun espace. Vérifiez-le auprès de la personne qui vous l\'a envoyé.';
  if (e.code === 'action') return 'Le serveur n\'est pas encore à jour. Réessayez dans quelques minutes.';
  return e.message || 'Une erreur est survenue.';
}

async function openJoinTeam(prefill) {
  if (cloud.isConnected()) return;
  let peekTimer = null;
  const res = await formDialog({
    title: 'Rejoindre l\'espace de la société',
    intro: '<p>Entrez le code reçu (12 lettres et chiffres), votre prénom, et créez votre compte pour vous connecter ensuite sur vos autres appareils.</p>',
    fields: [
      { id: 'code', label: 'Code d\'invitation', value: prefill ? cloud.formatCode(prefill) : '', placeholder: 'XXXX-XXXX-XXXX', autocapitalize: 'characters', mono: true },
      { id: 'name', label: 'Votre prénom', value: state.settings.myName || '', placeholder: 'Ex. Marc', autocomplete: 'given-name', autocapitalize: 'words' },
    ].concat(ACCOUNT_FIELDS),
    outro: '<p class="dlg-hint">Vous avez déjà un compte ? Annulez et touchez « Se connecter à mon compte ».</p>',
    submitLabel: 'Rejoindre',
    onInput: (id, value, h) => {
      if (id !== 'code') return;
      clearTimeout(peekTimer);
      const c = cloud.normalizeCode(value);
      h.hint('code', '');
      if (c.length !== 12) return;
      peekTimer = setTimeout(async () => {
        try {
          const r = await cloud.peek(c);
          h.hint('code', 'Espace trouvé : ' + r.teamName, 'ok');
        } catch (e) {
          h.hint('code', cloudMessage(e), 'bad');
        }
      }, 250);
    },
    validate: (v) =>
      cloud.normalizeCode(v.code).length !== 12
        ? 'Le code doit contenir 12 lettres et chiffres.'
        : !v.name.trim()
          ? 'Indiquez votre prénom.'
          : checkEmailPassword(v, true),
    onSubmit: async (v) => {
      try {
        return await cloud.join(v.code, v.name.trim(), v.email.trim(), v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) await afterConnected('join');
}

async function openCreateTeam() {
  if (cloud.isConnected()) return;
  const res = await formDialog({
    title: 'Créer l\'espace de la société',
    intro: '<p>Les tickets ajoutés dans cet espace, depuis vos appareils et ceux de vos collègues, iront dans le même tableau Excel.</p>',
    fields: [
      { id: 'team', label: 'Nom de la société', value: state.settings.company, placeholder: 'Ex. Dupont Rénovation Sàrl', autocomplete: 'organization' },
      { id: 'name', label: 'Votre prénom', value: state.settings.myName || '', placeholder: 'Ex. Aleks', autocomplete: 'given-name', autocapitalize: 'words' },
    ].concat(ACCOUNT_FIELDS),
    submitLabel: 'Créer l\'espace',
    validate: (v) => (!v.team.trim() ? 'Indiquez le nom de la société.' : !v.name.trim() ? 'Indiquez votre prénom.' : checkEmailPassword(v, true)),
    onSubmit: async (v) => {
      try {
        return await cloud.create(v.team.trim(), v.name.trim(), {
          currency: state.settings.currency,
          categories: state.settings.categories,
          learned: state.settings.learned,
        }, v.email.trim(), v.password);
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) await afterConnected('create');
}

async function afterConnected(kind) {
  const info = cloud.getInfo();
  state.settings.myName = info.me.name;
  applyTeamInfo(info);
  const local = state.receipts.filter((r) => !r.team && !r.pendingDelete);
  if (local.length) {
    const send = await ask({
      title: 'Ajouter vos tickets à l\'espace ?',
      text:
        (local.length > 1 ? local.length + ' tickets sont enregistrés' : '1 ticket est enregistré') +
        ' sur cet appareil. Les ajouter à l\'espace « ' +
        info.teamName +
        ' », pour qu\'ils soient dans le même tableau Excel que les autres ?',
      buttons: [
        { label: 'Oui, les ajouter', value: true, kind: 'primary' },
        { label: 'Non, les garder seulement sur cet appareil', value: false, kind: 'text' },
      ],
    });
    if (send) await cloud.adoptLocal(local);
  }
  busy.show(kind === 'create' ? 'Préparation de l\'espace…' : 'Récupération des tickets de l\'espace…');
  await cloud.syncNow();
  await reloadReceipts();
  busy.hide();
  state.year = new Date().getFullYear();
  renderHome();
  renderTeamBar();
  if (!$('settings').hidden) renderSettings();
  if (kind === 'create') openInvite(true);
  else if (kind === 'login') toast('Connecté. Bonjour ' + cloud.getInfo().me.name + ' !', { kind: 'ok' });
  else toast('Bienvenue dans l\'espace « ' + cloud.getInfo().teamName + ' ».', { kind: 'ok' });
}

function inviteLink(code) {
  return location.origin + location.pathname + '#rejoindre=' + cloud.normalizeCode(code);
}

function copyText(text, done) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {
      /* rien */
    }
    ta.remove();
    toast(done || 'Copié.', { kind: 'ok' });
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast(done || 'Copié.', { kind: 'ok' }), fallback);
  else fallback();
}

function openInvite(justCreated) {
  const info = cloud.getInfo();
  if (!info) return;
  const link = inviteLink(info.inviteCode);
  const message = 'Rejoins l\'espace « ' + info.teamName + ' » dans Mes Frais pour ajouter tes tickets :';
  ask({
    title: justCreated === true ? 'Espace créé : invitez quelqu\'un' : 'Inviter quelqu\'un',
    html:
      (justCreated === true ? '<p>L\'espace « ' + escapeHtml(info.teamName) + ' » est prêt. Ajoutez vos autres appareils et vos collègues.</p>' : '') +
      '<p>Sur l\'autre téléphone ou ordinateur : scannez ce QR code avec l\'appareil photo, ou envoyez le lien.</p>' +
      '<div class="qr">' +
      qrSvg(link, { label: 'QR code pour rejoindre l\'espace ' + info.teamName }) +
      '</div>' +
      '<p class="invite-label">Ou, dans Mes Frais, touchez « Rejoindre avec un code » et tapez :</p>' +
      '<p class="invite-code mono">' +
      cloud.formatCode(info.inviteCode) +
      '</p>',
    buttons: [
      navigator.share
        ? {
            label: 'Envoyer le lien',
            value: 'share',
            kind: 'primary',
            run: () => navigator.share({ title: 'Mes Frais', text: message, url: link }).catch(() => {}),
          }
        : null,
      { label: 'Copier le lien', value: 'copy', kind: navigator.share ? 'secondary' : 'primary', run: () => copyText(link, 'Lien d\'invitation copié.') },
      { label: 'Fermer', value: null, kind: 'text' },
    ].filter(Boolean),
  });
}

async function changeMyName() {
  const info = cloud.getInfo();
  const res = await formDialog({
    title: 'Votre prénom',
    intro: '<p>Il apparaît dans la colonne « Ajouté par » du tableau Excel.</p>',
    fields: [{ id: 'name', label: 'Prénom', value: info.me.name, autocomplete: 'given-name' }],
    submitLabel: 'Enregistrer',
    validate: (v) => (!v.name.trim() ? 'Indiquez votre prénom.' : null),
    onSubmit: async (v) => {
      try {
        await cloud.renameMe(v.name.trim().slice(0, 60));
      } catch (e) {
        throw new Error(cloudMessage(e));
      }
    },
  });
  if (res) {
    state.settings.myName = cloud.getInfo().me.name;
    saveSettings();
    cloud.requestSync(100);
    renderSettings();
  }
}

async function rotateInvite() {
  const ok = await ask({
    title: 'Changer le code d\'invitation ?',
    text: 'L\'ancien code et l\'ancien lien ne fonctionneront plus. Les personnes déjà dans l\'espace ne sont pas touchées.',
    buttons: [
      { label: 'Changer le code', value: true, kind: 'primary' },
      { label: 'Annuler', value: false, kind: 'text' },
    ],
  });
  if (!ok) return;
  try {
    await cloud.rotateCode();
  } catch (e) {
    toast(cloudMessage(e), { kind: 'error' });
    return;
  }
  renderSettings();
  openInvite();
}

async function removeMemberUI(m) {
  if (!m) return;
  const isAccount = m.kind === 'account';
  const ok = await ask({
    title: 'Retirer ' + m.name + ' de l\'espace ?',
    text:
      (isAccount ? 'Son compte sera fermé et ses appareils déconnectés.' : 'Cet appareil ne pourra plus voir ni ajouter de tickets.') +
      ' Les tickets déjà ajoutés restent dans l\'espace.',
    buttons: [
      { label: 'Retirer ' + m.name, value: true, kind: 'danger' },
      { label: 'Annuler', value: false, kind: 'text' },
    ],
  });
  if (!ok) return;
  try {
    if (isAccount) await cloud.removeAccount(m.id);
    else await cloud.removeMember(m.id);
  } catch (e) {
    toast(cloudMessage(e), { kind: 'error' });
    return;
  }
  renderSettings();
  toast(m.name + ' a été retiré de l\'espace.', { kind: 'ok' });
}

async function leaveTeam() {
  const info = cloud.getInfo();
  const ok = await ask({
    title: info.account ? 'Se déconnecter de cet appareil ?' : 'Quitter l\'espace sur cet appareil ?',
    text:
      'Les tickets de « ' +
      info.teamName +
      ' » restent en ligne, mais ne seront plus sur cet appareil. ' +
      (info.account
        ? 'Vous pourrez vous reconnecter avec ' + info.account.email + ' et votre mot de passe.'
        : 'Attention : sans compte, vous ne pourrez revenir qu\'avec le code d\'invitation, et sans vos droits de responsable.'),
    buttons: [
      { label: info.account ? 'Se déconnecter' : 'Quitter l\'espace', value: true, kind: 'danger' },
      { label: 'Annuler', value: false, kind: 'text' },
    ],
  });
  if (!ok) return;
  busy.show('Un instant…');
  try {
    await cloud.syncNow();
    const kept = await cloud.leave();
    await reloadReceipts();
    busy.hide();
    renderHome();
    renderTeamBar();
    renderSettings();
    toast((info.account ? 'Déconnecté.' : 'Cet appareil a quitté l\'espace.') + (kept ? ' ' + kept + ' ticket(s) pas encore envoyé(s) restent sur l\'appareil.' : ''), { kind: 'ok', ms: 6000 });
  } catch (e) {
    busy.hide();
    toast(cloudMessage(e), { kind: 'error' });
  }
}

/** Lien d'invitation ouvert (…/#rejoindre=CODE). */
function checkJoinLink() {
  const m = (location.hash || '').match(/rejoindre=([A-Za-z0-9-]+)/);
  if (!m) return false;
  const code = cloud.normalizeCode(m[1]);
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch (e) {
    /* rien */
  }
  if (cloud.isConnected()) {
    const info = cloud.getInfo();
    if (cloud.normalizeCode(info.inviteCode) === code) toast('Cet appareil fait déjà partie de l\'espace « ' + info.teamName + ' ».');
    else
      ask({
        title: 'Cet appareil fait déjà partie d\'un espace',
        text: 'Pour rejoindre un autre espace, quittez d\'abord « ' + info.teamName + ' » (Réglages), puis ouvrez à nouveau le lien.',
      });
    return true;
  }
  if (platform.iOS && !platform.standalone) {
    // sur iPhone, l'appli installée ne partage pas les données de Safari : on rejoint depuis l'appli
    ask({
      title: 'Rejoindre l\'espace de la société',
      html:
        '<ol class="steps"><li>Installez d\'abord Mes Frais : bouton <strong>Partager</strong>, puis <strong>Sur l\'écran d\'accueil</strong>.</li>' +
        '<li>Ouvrez Mes Frais depuis l\'écran d\'accueil.</li><li>Touchez <strong>Rejoindre l\'espace de ma société</strong> et tapez ce code :</li></ol>' +
        '<p class="invite-code mono">' +
        cloud.formatCode(code) +
        '</p>',
      buttons: [
        { label: 'Copier le code', value: 'copy', kind: 'primary', run: () => copyText(cloud.formatCode(code), 'Code copié.') },
        { label: 'Rejoindre ici, dans Safari', value: 'here', kind: 'secondary' },
        { label: 'Fermer', value: null, kind: 'text' },
      ],
    }).then((v) => {
      if (v === 'here') openJoinTeam(code);
    });
    return true;
  }
  openJoinTeam(code);
  return true;
}

const cloudHooks = {
  onStatus: () => renderTeamBar(),
  onTeam: (info) => applyTeamInfo(info),
  onReceiptsChanged: async () => {
    await reloadReceipts();
    renderHome();
  },
  onRemoved: async (name, kept) => {
    await reloadReceipts();
    renderHome();
    renderTeamBar();
    if (!$('settings').hidden) renderSettings();
    ask({
      title: 'Cet appareil ne fait plus partie de l\'espace',
      text:
        'Le responsable de « ' +
        name +
        ' » a retiré cet appareil (ou l\'a déconnecté).' +
        (kept ? ' ' + kept + ' ticket(s) pas encore envoyé(s) sont gardés sur l\'appareil.' : ''),
    });
  },
};

/* ================================================================== */
/* Installation                                                        */
/* ================================================================== */

function installHowtoHtml() {
  if (platform.iOS)
    return (
      '<ol class="steps"><li>Touchez le bouton <strong>Partager</strong> (le carré avec une flèche vers le haut) en bas de l\'écran, ou en haut sur iPad.</li>' +
      '<li>Faites défiler et choisissez <strong>Sur l\'écran d\'accueil</strong>.</li><li>Touchez <strong>Ajouter</strong>.</li></ol>' +
      (platform.safari ? '' : '<p>Si vous ne trouvez pas cette option, ouvrez ce site dans Safari.</p>')
    );
  if (platform.android && platform.samsung)
    return '<ol class="steps"><li>Touchez le menu <strong>≡</strong> en bas de l\'écran.</li><li>Choisissez <strong>Ajouter la page à</strong>, puis <strong>Écran d\'accueil</strong>.</li></ol>';
  if (platform.android)
    return '<ol class="steps"><li>Touchez le menu <strong>⋮</strong> en haut à droite de Chrome.</li><li>Choisissez <strong>Installer l\'application</strong> (ou <strong>Ajouter à l\'écran d\'accueil</strong>).</li></ol>';
  if (platform.mac && platform.safari)
    return '<ol class="steps"><li>Dans la barre de menus, ouvrez <strong>Fichier</strong>.</li><li>Choisissez <strong>Ajouter au Dock</strong>.</li></ol>';
  if (platform.firefox)
    return '<p>Firefox ne permet pas d\'installer d\'application. Ouvrez ce site avec Chrome, Edge ou Safari pour l\'installer, ou ajoutez-le simplement à vos favoris.</p>';
  return '<ol class="steps"><li>Cliquez sur l\'icône d\'installation à droite de la barre d\'adresse (un écran avec une flèche).</li><li>Cliquez sur <strong>Installer</strong>.</li></ol>';
}

async function installApp() {
  if (state.deferredInstall) {
    const ev = state.deferredInstall;
    state.deferredInstall = null;
    ev.prompt();
    try {
      await ev.userChoice;
    } catch (e) {
      /* ignoré */
    }
    $('install-banner').hidden = true;
    return;
  }
  ask({ title: 'Installer Mes Frais', html: installHowtoHtml(), buttons: [{ label: 'J\'ai compris', value: true, kind: 'primary' }] });
}

function maybeShowInstallBanner() {
  if (platform.standalone) return;
  const dismissed = state.settings.installDismissed;
  if (dismissed && Date.now() - dismissed < 14 * 86400000) return;
  if (state.deferredInstall || platform.iOS || platform.android) $('install-banner').hidden = false;
}

/* ================================================================== */
/* Démarrage                                                           */
/* ================================================================== */

function onboarding() {
  ask({
    title: 'Bienvenue dans Mes Frais',
    html:
      '<ol class="steps"><li>' +
      (platform.touch ? 'Photographiez le ticket ou importez la facture.' : 'Importez la photo du ticket ou la facture.') +
      '</li><li>Vérifiez le montant et la date, puis enregistrez.</li><li>Téléchargez le tableau Excel de l\'année et les photos renommées.</li></ol>' +
      '<p>Vous avez déjà un compte ? Connectez-vous pour retrouver vos tickets. Vous êtes plusieurs, ou vous voulez les mêmes tickets sur le téléphone et l\'ordinateur ? Rejoignez ou créez l\'espace de votre société. Vous pourrez aussi le faire plus tard dans les Réglages.</p>',
    buttons: [
      { label: 'Commencer', value: 'solo', kind: 'primary' },
      { label: 'Se connecter à mon compte', value: 'login', kind: 'secondary' },
      { label: 'Rejoindre l\'espace de ma société', value: 'join', kind: 'secondary' },
      { label: 'Créer l\'espace de ma société', value: 'create', kind: 'secondary' },
    ],
  }).then((v) => {
    state.settings.onboarded = true;
    saveSettings();
    if (v === 'login') openLogin();
    else if (v === 'join') openJoinTeam('');
    else if (v === 'create') openCreateTeam();
  });
}

function isIdle() {
  return !state.overlays.length && !busy.on && $('dialog').hidden;
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    // nouvelle version : on recharge dès que l'écran principal est au repos
    if (isIdle()) location.reload();
    else state.pendingReload = true;
  });
}

async function handleShareInbox() {
  const params = new URLSearchParams(location.search);
  if (!params.has('partage')) return;
  try {
    history.replaceState(null, '', location.pathname);
  } catch (e) {
    /* ignoré */
  }
  const items = await db.readInbox();
  if (!items.length) return;
  const files = items.map((it) => new File([it.data], it.name || 'ticket', { type: it.type || mimeFromName(it.name || '') }));
  handleFiles(files, 'import');
}

function bindEvents() {
  const camera = $('in-camera');
  const files = $('in-files');
  files.accept = platform.iOS ? 'image/*,application/pdf,.pdf,.zip' : 'image/*,application/pdf,.pdf,.heic,.heif,.tif,.tiff,.zip,application/zip';

  $('btn-camera').addEventListener('click', () => {
    warmUp();
    state.retakeKey = null;
    camera.click();
  });
  const pick = () => {
    warmUp();
    files.click();
  };
  $('btn-import').addEventListener('click', pick);
  $('btn-import-desk').addEventListener('click', pick);
  camera.addEventListener('change', () => {
    const list = Array.from(camera.files || []);
    camera.value = '';
    if (!list.length) return;
    if (state.retakeKey) {
      const item = state.queue.find((x) => x.key === state.retakeKey);
      state.retakeKey = null;
      if (item) {
        item.file = list[0];
        item.name = list[0].name || 'photo.jpg';
        item.rotation = 270; // rotateCurrent ajoute 90 -> 0
        rotateCurrent();
        return;
      }
    }
    handleFiles(list, 'photo');
  });
  files.addEventListener('change', () => {
    const list = Array.from(files.files || []);
    files.value = '';
    handleFiles(list, 'import');
  });

  $('year-prev').addEventListener('click', () => {
    const ys = yearsAvailable();
    const i = ys.indexOf(state.year);
    if (i < ys.length - 1) {
      state.year = ys[i + 1];
      renderHome();
    }
  });
  $('year-next').addEventListener('click', () => {
    const ys = yearsAvailable();
    const i = ys.indexOf(state.year);
    if (i > 0) {
      state.year = ys[i - 1];
      renderHome();
    }
  });
  $('list').addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (row) openEdit(row.dataset.id);
  });
  $('btn-excel').addEventListener('click', exportExcel);
  $('btn-zip').addEventListener('click', exportZip);

  // vérification
  $('rv-close').addEventListener('click', () => {
    if (state.mode === 'new' && state.queue.length) confirmCloseReview();
    else requestClose('review');
  });
  $('rv-save').addEventListener('click', saveCurrent);
  $('rv-skip').addEventListener('click', skipCurrent);
  $('rv-delete').addEventListener('click', deleteEdit);
  $('rv-download').addEventListener('click', downloadEditFile);
  $('rv-rotate').addEventListener('click', rotateCurrent);
  $('rv-retake').addEventListener('click', () => {
    const item = currentItem();
    if (!item) return;
    state.retakeKey = item.key;
    camera.click();
  });
  $('rv-zoom').addEventListener('click', openViewer);
  $('rv-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveCurrent();
  });
  const fieldMap = { 'f-amount': 'amount', 'f-date': 'date', 'f-merchant': 'merchant', 'f-vat': 'vat', 'f-note': 'note', 'f-currency': 'currency' };
  Object.keys(fieldMap).forEach((id) => {
    const el = $(id);
    const handler = () => {
      const f = formTarget();
      if (!f) return;
      f[fieldMap[id]] = el.value;
      markTouched(fieldMap[id]);
      if (id === 'f-date') updateFilename();
      if (id === 'f-date' || id === 'f-amount') checkDuplicate();
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });
  $('f-merchant').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
    }
  });

  // visionneuse
  $('vw-close').addEventListener('click', () => requestClose('viewer'));
  $('vw-toggle').addEventListener('click', toggleZoom);
  $('vw-img').addEventListener('dblclick', toggleZoom);

  $('sync-pill').addEventListener('click', () => cloud.syncNow());
  $('team-name').addEventListener('click', openSettings);

  // réglages
  $('btn-settings').addEventListener('click', openSettings);
  $('st-close').addEventListener('click', () => requestClose('settings'));
  $('st-company').addEventListener('change', () => {
    const name = $('st-company').value.trim();
    if (cloud.isConnected()) {
      if (!name) {
        $('st-company').value = cloud.getInfo().teamName;
        return;
      }
      cloud.updateTeam({ name });
    }
    state.settings.company = name;
    saveSettings();
    renderTeamBar();
  });
  $('st-currency').addEventListener('change', () => {
    state.settings.currency = $('st-currency').value;
    saveSettings();
    if (cloud.isConnected()) cloud.updateTeam({ settings: { currency: state.settings.currency } });
    renderHome();
  });
  $('st-cat-add').addEventListener('click', addCategory);
  $('st-cat-new').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addCategory();
  });
  $('st-backup').addEventListener('click', exportBackup);
  $('st-restore').addEventListener('click', () => $('in-restore').click());
  $('in-restore').addEventListener('change', () => {
    const f = $('in-restore').files[0];
    $('in-restore').value = '';
    if (f) restoreFromFile(f);
  });
  $('st-wipe').addEventListener('click', wipeAll);
  $('st-install-btn').addEventListener('click', installApp);

  // installation
  $('btn-install').addEventListener('click', installApp);
  $('btn-install-later').addEventListener('click', () => {
    $('install-banner').hidden = true;
    state.settings.installDismissed = Date.now();
    saveSettings();
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstall = e;
    maybeShowInstallBanner();
  });
  window.addEventListener('appinstalled', () => {
    $('install-banner').hidden = true;
    state.deferredInstall = null;
  });

  // clavier
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('dialog').hidden) {
      const c = $('dialog').dataset.cancel;
      closeDialog(c === '' ? null : c === 'false' ? false : c);
      return;
    }
    const top = state.overlays[state.overlays.length - 1];
    if (top === 'review' && state.mode === 'new' && state.queue.length) confirmCloseReview();
    else if (top) requestClose(top);
  });

  // glisser-déposer et coller (ordinateur)
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1;
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    $('drop-overlay').hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('drop-overlay').hidden = true;
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').hidden = true;
    handleFiles(e.dataTransfer.files, 'import');
  });
  document.addEventListener('paste', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const list = Array.from((e.clipboardData && e.clipboardData.files) || []);
    if (list.length) handleFiles(list, 'import');
  });

  // ouverture de fichiers depuis l'ordinateur ("Ouvrir avec Mes Frais")
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files || !params.files.length) return;
      const list = [];
      for (const h of params.files) list.push(await h.getFile());
      handleFiles(list, 'import');
    });
  }
}

async function start() {
  document.body.classList.add(platform.touch ? 'is-touch' : 'is-desk');
  try {
    await loadSettings();
    state.receipts = await db.allReceipts();
  } catch (e) {
    state.settings = state.settings || { company: '', currency: 'CHF', categories: CATEGORIES_DEFAULT, learned: {}, onboarded: true };
    ask({
      title: 'Stockage indisponible',
      text: 'Ce navigateur ne permet pas d\'enregistrer les tickets (navigation privée ?). Ouvrez Mes Frais dans une fenêtre normale.',
    });
  }
  try {
    await cloud.init(cloudHooks);
    if (cloud.isConnected()) applyTeamInfo(cloud.getInfo());
  } catch (e) {
    /* l'appareil fonctionne seul */
  }
  bindEvents();
  renderHome();
  renderTeamBar();
  registerServiceWorker();
  handleShareInbox();
  const joining = checkJoinLink();
  if (joining && !state.settings.onboarded) {
    state.settings.onboarded = true;
    saveSettings();
  } else if (!state.settings.onboarded) onboarding();
  maybeShowInstallBanner();
  window.addEventListener('hashchange', checkJoinLink);
  if (cloud.isConnected()) {
    cloud.requestSync(0);
    setTimeout(nudgeAccount, 2500);
  }
}

/** Appareil dans l'espace mais sans compte : on propose (au plus tous les 3 jours) de créer le compte. */
function nudgeAccount() {
  const info = cloud.getInfo();
  if (!info || info.account || !isIdle()) return;
  const last = state.settings.accountNudge || 0;
  if (Date.now() - last < 3 * 86400000) return;
  state.settings.accountNudge = Date.now();
  saveSettings();
  ask({
    title: 'Créez votre compte',
    text:
      'Avec un e-mail et un mot de passe, vous pourrez vous connecter à « ' +
      info.teamName +
      ' » sur n\'importe quel appareil et garder vos droits, même si ce téléphone est perdu ou réinstallé.',
    buttons: [
      { label: 'Créer mon compte', value: true, kind: 'primary' },
      { label: 'Plus tard', value: false, kind: 'text' },
    ],
  }).then((v) => {
    if (v) openRegister();
  });
}

start();

// accès pour les tests automatisés
window.__mesfrais = { state, handleFiles, VERSION, cloud };
