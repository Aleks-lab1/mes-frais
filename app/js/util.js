/* Petites fonctions partagées : formats suisses, noms de fichiers, plateforme, chargement de scripts, téléchargement. */

export const MONTHS_FR = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

/** 1234.5 -> "1’234.50" (format suisse) */
export function fmtAmount(n) {
  if (n === null || n === undefined || !isFinite(n)) return '';
  const neg = n < 0;
  const [i, d] = Math.abs(n).toFixed(2).split('.');
  const withSep = i.replace(/\B(?=(\d{3})+(?!\d))/g, '’');
  return (neg ? '-' : '') + withSep + '.' + d;
}

/** "2026-02-17" -> "17.02.2026" */
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return d + '.' + m + '.' + y;
}

/** "2026-02-17" -> "17 févr." */
export function fmtDateShort(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return parseInt(d, 10) + ' ' + MONTHS_SHORT[parseInt(m, 10) - 1];
}

export function todayIso() {
  const t = new Date();
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}

/** Nom du justificatif : 17.02.2026_1.jpg */
export function receiptFileName(iso, seq, ext) {
  return fmtDate(iso) + '_' + seq + '.' + ext;
}

export function extFromMime(mime) {
  switch (mime) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'jpg';
  }
}

export function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function escapeHtml(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtBytes(n) {
  if (!n) return '0 Mo';
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' Ko';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0).replace('.', ',') + ' Mo';
  return (n / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',') + ' Go';
}

/* ---------------- Plateforme ---------------- */

export const platform = (() => {
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const samsung = /SamsungBrowser/i.test(ua);
  const mac = !iOS && /Macintosh|Mac OS X/.test(ua);
  const windows = /Windows/.test(ua);
  const safari = /Safari/.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Edg\//.test(ua);
  const firefox = /Firefox|FxiOS/.test(ua);
  const touch = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || iOS || android;
  const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  return { iOS, android, samsung, mac, windows, safari, firefox, touch, mobile: iOS || android, standalone };
})();

/* ---------------- Chargement de scripts (bibliothèques) ---------------- */

const scriptPromises = {};
export function loadScript(src, globalName, opts) {
  if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
  if (!scriptPromises[src]) {
    scriptPromises[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      if (opts && opts.crossOrigin) s.crossOrigin = 'anonymous';
      s.onload = () => resolve(globalName ? window[globalName] : true);
      s.onerror = () => {
        delete scriptPromises[src];
        s.remove();
        reject(new Error('Impossible de charger ' + src));
      };
      document.head.appendChild(s);
    });
  }
  return scriptPromises[src];
}

export function libUrl(path) {
  return new URL('lib/' + path, document.baseURI).href;
}

export async function getJSZip() {
  return loadScript(libUrl('jszip.min.js'), 'JSZip');
}

/* ---------------- Fichiers ---------------- */

export function blobToArrayBuffer(blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(blob);
  });
}

/** Déclenche un téléchargement classique. */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 60000);
}

/** Le partage de fichiers (feuille "Partager" d'iPhone / Android) est-il possible pour ce fichier ? */
export function canShareFile(blob, filename) {
  try {
    if (!navigator.canShare || !window.File) return false;
    const f = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
    return navigator.canShare({ files: [f] });
  } catch (e) {
    return false;
  }
}

export async function shareFile(blob, filename, title) {
  const f = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  await navigator.share({ files: [f], title: title || filename });
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Laisse le navigateur respirer (affichage) pendant un long traitement. */
export function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
}
