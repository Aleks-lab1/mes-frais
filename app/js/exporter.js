/* Exports : tableau Excel de l'année, archive des photos, sauvegarde complète et restauration. */
import { Workbook, colName } from './xlsx.js';
import { MONTHS_FR, fmtDate, todayIso, getJSZip, receiptFileName, extFromMime, uid } from './util.js';
import * as db from './db.js';

const INK = '1B2A4E';
const INK_SOFT = '5B6475';
const ZEBRA = 'F3F6F8';
const TOTAL_FILL = 'E8EDF5';
const MONEY = '#,##0.00';

function sortReceipts(list) {
  return list.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq));
}

function currenciesOf(list, fallback) {
  const set = new Set(list.map((r) => r.currency || fallback));
  const order = ['CHF', 'EUR', 'USD', 'GBP'];
  return Array.from(set).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
}

function sum(list, field) {
  return Math.round(list.reduce((acc, r) => acc + (typeof r[field] === 'number' ? r[field] : 0), 0) * 100) / 100;
}

/**
 * Construit le classeur Excel d'une année.
 * @param {Array} receipts tickets de l'année
 * @param {{year:number, company?:string, categories:Array, currency:string, photosFolder?:string}} opts
 */
export async function buildYearWorkbook(receipts, opts) {
  const year = opts.year;
  const list = sortReceipts(receipts);
  const catLabel = (id) => {
    const c = opts.categories.find((x) => x.id === id);
    return c ? c.label : id ? id : '';
  };
  const wb = new Workbook();
  wb.title = 'Frais de société ' + year;

  const sTitle = wb.style({ bold: true, size: 16, color: INK, v: 'center' });
  const sSub = wb.style({ italic: true, size: 10, color: INK_SOFT, v: 'center' });
  const sHead = wb.style({ bold: true, color: 'FFFFFF', fill: INK, border: 'thin', borderColor: INK, h: 'center', v: 'center', wrap: true });
  const cell = (extra, zebra) => wb.style(Object.assign({ border: 'thin', v: 'center' }, zebra ? { fill: ZEBRA } : {}, extra));

  /* ------------ Feuille 1 : la liste ------------ */
  const ws = wb.addSheet('Frais ' + year);
  const headers = ['N°', 'Date', 'Commerçant / fournisseur', 'Description', 'Catégorie', 'Montant TTC', 'dont TVA', 'Devise', 'Payé par', 'Justificatif (photo)'];
  const widths = [6, 12, 30, 32, 24, 14, 12, 8, 12, 24];
  if (opts.showAddedBy) {
    headers.push('Ajouté par');
    widths.push(16);
  }
  widths.forEach((w, i) => ws.width(i, w));
  const lastCol = headers.length - 1;
  ws.set(0, 0, 'Frais de société ' + year + (opts.company ? ' – ' + opts.company : ''), sTitle);
  ws.merge(0, 0, 0, lastCol);
  ws.height(0, 30);
  ws.set(
    1,
    0,
    list.length + (list.length > 1 ? ' justificatifs' : ' justificatif') + ', tableau créé le ' + fmtDate(todayIso()) + ' avec Mes Frais',
    sSub
  );
  ws.merge(1, 0, 1, lastCol);
  ws.height(2, 8);
  const HR = 3; // ligne d'en-tête (index 0)
  headers.forEach((h, c) => ws.set(HR, c, h, sHead));
  ws.height(HR, 32);
  ws.freezeRow = HR + 1;

  const first = HR + 1;
  list.forEach((r, i) => {
    const row = first + i;
    const z = i % 2 === 1;
    ws.set(row, 0, i + 1, cell({ h: 'center' }, z));
    ws.set(row, 1, { date: r.date }, cell({ numFmt: 'dd.mm.yyyy', h: 'center' }, z));
    ws.set(row, 2, r.merchant || '', cell({}, z));
    ws.set(row, 3, r.note || '', cell({ wrap: true }, z));
    ws.set(row, 4, catLabel(r.category), cell({}, z));
    ws.set(row, 5, typeof r.amount === 'number' ? r.amount : null, cell({ numFmt: MONEY }, z));
    ws.set(row, 6, typeof r.vat === 'number' ? r.vat : null, cell({ numFmt: MONEY }, z));
    ws.set(row, 7, r.currency || opts.currency, cell({ h: 'center' }, z));
    ws.set(row, 8, r.payment || '', cell({}, z));
    if (opts.photosFolder) {
      ws.set(row, 9, { text: r.fileName, link: opts.photosFolder + '/' + r.fileName }, cell({ color: '1F4FBF', underline: true }, z));
    } else {
      ws.set(row, 9, r.fileName, cell({}, z));
    }
    if (opts.showAddedBy) ws.set(row, 10, r.addedBy || '', cell({}, z));
  });
  const last = list.length ? first + list.length - 1 : first;
  if (list.length) ws.autoFilter = colName(0) + (HR + 1) + ':' + colName(lastCol) + (last + 1);

  // totaux par devise
  const rng = (c) => '$' + colName(c) + '$' + (first + 1) + ':$' + colName(c) + '$' + (last + 1);
  const sTotLabel = wb.style({ bold: true, h: 'right', topBorder: 'medium', borderColor: INK, fill: TOTAL_FILL });
  const sTotMoney = wb.style({ bold: true, numFmt: MONEY, topBorder: 'medium', borderColor: INK, fill: TOTAL_FILL, v: 'center' });
  const sTotPlain = wb.style({ bold: true, h: 'center', topBorder: 'medium', borderColor: INK, fill: TOTAL_FILL });
  const currencies = currenciesOf(list, opts.currency);
  if (!currencies.length) currencies.push(opts.currency);
  currencies.forEach((cur, k) => {
    const row = last + 2 + k;
    const sel = list.filter((r) => (r.currency || opts.currency) === cur);
    for (let c = 0; c <= lastCol; c++) ws.set(row, c, '', sTotPlain);
    ws.set(row, 4, 'Total ' + cur, sTotLabel);
    ws.set(row, 5, { f: 'SUMIF(' + rng(7) + ',"' + cur + '",' + rng(5) + ')', v: sum(sel, 'amount') }, sTotMoney);
    ws.set(row, 6, { f: 'SUMIF(' + rng(7) + ',"' + cur + '",' + rng(6) + ')', v: sum(sel, 'vat') }, sTotMoney);
    ws.set(row, 7, cur, sTotPlain);
    ws.height(row, 22);
  });
  ws.print = { landscape: true, fitToWidth: true, titleRow: HR, footer: 'Frais de société ' + year };

  /* ------------ Feuille 2 : le résumé ------------ */
  const rs = wb.addSheet('Résumé ' + year);
  const src = ws.quotedName() + '!';
  const dateR = src + rng(1);
  const curR = src + rng(7);
  const amtR = src + rng(5);
  const vatR = src + rng(6);
  const catR = src + rng(4);
  const cols = 2 + currencies.length * 2;
  rs.width(0, 26);
  rs.width(1, 10);
  for (let c = 2; c < cols; c++) rs.width(c, 16);
  rs.set(0, 0, 'Résumé ' + year + (opts.company ? ' – ' + opts.company : ''), sTitle);
  rs.merge(0, 0, 0, cols - 1);
  rs.height(0, 30);
  rs.set(1, 0, 'Calculé automatiquement à partir de la feuille « ' + ws.name + ' ».', sSub);
  rs.merge(1, 0, 1, cols - 1);

  const sLabel = wb.style({ border: 'thin', v: 'center' });
  const sCount = wb.style({ border: 'thin', h: 'center', numFmt: '0;-0;"–"' });
  const sMoney = wb.style({ border: 'thin', numFmt: '#,##0.00;-#,##0.00;"–"', v: 'center' });
  const sTotCount = wb.style({ bold: true, h: 'center', topBorder: 'medium', borderColor: INK, fill: TOTAL_FILL });
  const sTotLbl = wb.style({ bold: true, topBorder: 'medium', borderColor: INK, fill: TOTAL_FILL });

  const block = (startRow, title, keys, labelOf, critOf, matchOf) => {
    const head = [title, 'Nombre'];
    currencies.forEach((c) => head.push('Total ' + c, 'dont TVA ' + c));
    head.forEach((h, c) => rs.set(startRow, c, h, sHead));
    rs.height(startRow, 28);
    keys.forEach((key, i) => {
      const row = startRow + 1 + i;
      const crit = critOf(key);
      const sel = list.filter((r) => matchOf(r, key));
      rs.set(row, 0, labelOf(key), sLabel);
      rs.set(row, 1, { f: 'COUNTIFS(' + crit + ')', v: sel.length }, sCount);
      currencies.forEach((cur, k) => {
        const selC = sel.filter((r) => (r.currency || opts.currency) === cur);
        rs.set(row, 2 + k * 2, { f: 'SUMIFS(' + amtR + ',' + crit + ',' + curR + ',"' + cur + '")', v: sum(selC, 'amount') }, sMoney);
        rs.set(row, 3 + k * 2, { f: 'SUMIFS(' + vatR + ',' + crit + ',' + curR + ',"' + cur + '")', v: sum(selC, 'vat') }, sMoney);
      });
    });
    const tr = startRow + 1 + keys.length;
    const a = startRow + 2;
    const b = startRow + 1 + keys.length;
    rs.set(tr, 0, 'Total', sTotLbl);
    rs.set(tr, 1, { f: 'SUM(B' + a + ':B' + b + ')', v: list.filter((r) => keys.some((k) => matchOf(r, k))).length }, sTotCount);
    currencies.forEach((cur, k) => {
      const ca = colName(2 + k * 2);
      const cv = colName(3 + k * 2);
      const selC = list.filter((r) => (r.currency || opts.currency) === cur && keys.some((kk) => matchOf(r, kk)));
      rs.set(tr, 2 + k * 2, { f: 'SUM(' + ca + a + ':' + ca + b + ')', v: sum(selC, 'amount') }, sTotMoney);
      rs.set(tr, 3 + k * 2, { f: 'SUM(' + cv + a + ':' + cv + b + ')', v: sum(selC, 'vat') }, sTotMoney);
    });
    return tr;
  };

  const months = Array.from({ length: 12 }, (_, i) => i);
  const endMonths = block(
    3,
    'Mois',
    months,
    (m) => MONTHS_FR[m],
    (m) =>
      dateR + ',">="&DATE(' + year + ',' + (m + 1) + ',1),' + dateR + ',"<"&DATE(' + (m === 11 ? year + 1 : year) + ',' + (m === 11 ? 1 : m + 2) + ',1)',
    (r, m) => parseInt(r.date.slice(5, 7), 10) === m + 1
  );
  const usedCats = [];
  list.forEach((r) => {
    const l = catLabel(r.category) || 'Sans catégorie';
    if (usedCats.indexOf(l) === -1) usedCats.push(l);
  });
  const order = opts.categories.map((c) => c.label);
  usedCats.sort((a, b) => (order.indexOf(a) + 999) % 999 - (order.indexOf(b) + 999) % 999);
  if (usedCats.length) {
    block(
      endMonths + 3,
      'Catégorie',
      usedCats,
      (l) => l,
      (l) => catR + ',"' + (l === 'Sans catégorie' ? '' : l.replace(/"/g, '""')) + '"',
      (r, l) => (catLabel(r.category) || 'Sans catégorie') === l
    );
  }
  rs.print = { landscape: false, fitToWidth: true, footer: 'Résumé ' + year };

  const JSZip = await getJSZip();
  return wb.toBlob(JSZip);
}

/** Archive ZIP : le tableau Excel (avec liens cliquables) + toutes les photos renommées. */
export async function buildYearZip(receipts, opts, onProgress) {
  const JSZip = await getJSZip();
  const folder = 'Photos_' + opts.year;
  const xlsx = await buildYearWorkbook(receipts, Object.assign({}, opts, { photosFolder: folder }));
  const zip = new JSZip();
  zip.file('Frais_' + opts.year + '.xlsx', xlsx);
  const dir = zip.folder(folder);
  const list = sortReceipts(receipts);
  const getFile = opts.getFile || (async (r) => ((await db.getFile(r.id)) || {}).data);
  for (let i = 0; i < list.length; i++) {
    const data = await getFile(list[i]);
    if (data) dir.file(list[i].fileName, data, { binary: true });
    if (onProgress) onProgress((i + 1) / list.length / 2);
  }
  return zip.generateAsync({ type: 'blob', compression: 'STORE', mimeType: 'application/zip' }, (m) => {
    if (onProgress) onProgress(0.5 + m.percent / 200);
  });
}

/* ------------------------------------------------------------------ */
/* Sauvegarde / restauration                                            */
/* ------------------------------------------------------------------ */

export const BACKUP_MARKER = 'sauvegarde-mesfrais.json';

export async function buildBackup(all, settings, onProgress, getFileFn, showAddedBy) {
  const getFile = getFileFn || (async (r) => ((await db.getFile(r.id)) || {}).data);
  const JSZip = await getJSZip();
  const zip = new JSZip();
  const years = Array.from(new Set(all.map((r) => r.year))).sort();
  const meta = { app: 'mesfrais', version: 1, created: new Date().toISOString(), settings, receipts: [] };
  let done = 0;
  for (const y of years) {
    const list = sortReceipts(all.filter((r) => r.year === y));
    const folder = y + '/Photos_' + y;
    zip.file(y + '/Frais_' + y + '.xlsx', await buildYearWorkbook(list, Object.assign({}, settings, { year: y, photosFolder: 'Photos_' + y, showAddedBy })));
    for (const r of list) {
      const data = await getFile(r);
      if (data) zip.file(folder + '/' + r.fileName, data, { binary: true });
      const copy = Object.assign({}, r, { path: folder + '/' + r.fileName });
      delete copy.ocrText;
      meta.receipts.push(copy);
      done++;
      if (onProgress) onProgress(done / all.length / 2);
    }
  }
  zip.file(BACKUP_MARKER, JSON.stringify(meta, null, 1));
  return zip.generateAsync({ type: 'blob', compression: 'STORE', mimeType: 'application/zip' }, (m) => {
    if (onProgress) onProgress(0.5 + m.percent / 200);
  });
}

/**
 * Restaure une sauvegarde (sans rien effacer : les tickets déjà présents sont gardés).
 * @param zip objet JSZip déjà ouvert
 * @param makePreview async (bytes, mime) => {thumb, preview}
 */
export async function restoreBackup(zip, makePreview, onProgress) {
  const meta = JSON.parse(await zip.file(BACKUP_MARKER).async('string'));
  const existing = await db.allReceipts();
  const byId = new Set(existing.map((r) => r.id));
  const names = new Set(existing.map((r) => r.fileName));
  let added = 0;
  let skipped = 0;
  const addedList = [];
  const list = meta.receipts || [];
  for (let i = 0; i < list.length; i++) {
    const r = Object.assign({}, list[i]);
    const entry = r.path ? zip.file(r.path) : null;
    if (byId.has(r.id) || !entry || !r.date) {
      skipped++;
      continue;
    }
    const data = await entry.async('arraybuffer');
    delete r.path;
    ['team', 'sync', 'needsUpload', 'pendingDelete', 'serverUpdatedAt', 'localRev', 'uploadedPreview', 'remotePreview'].forEach((k) => delete r[k]);
    r.hasLocalFile = true;
    if (names.has(r.fileName)) {
      // même nom déjà utilisé par un autre ticket : nouveau numéro
      r.id = uid();
      r.seq = await db.nextSeq(r.date);
      r.fileName = receiptFileName(r.date, r.seq, r.ext || extFromMime(r.mime));
    }
    let prev = null;
    try {
      prev = await makePreview(data, r.mime);
    } catch (e) {
      prev = null;
    }
    await db.putReceipt(r, { id: r.id, data, mime: r.mime }, prev ? { id: r.id, thumb: prev.thumb, preview: prev.preview || null } : null);
    names.add(r.fileName);
    added++;
    addedList.push(r);
    if (onProgress) onProgress((i + 1) / list.length);
  }
  return { added, skipped, settings: meta.settings || null, addedList };
}
