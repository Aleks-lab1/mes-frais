/* PDF : ouverture (pdf.js), rendu des pages en image, texte des factures numériques, découpage page par page (pdf-lib). */
import { loadScript, libUrl } from './util.js';

let pdfjsPromise = null;

function getPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../lib/pdfjs/pdf.min.js')
      .then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = libUrl('pdfjs/pdf.worker.min.js');
        return lib;
      })
      .catch((e) => {
        pdfjsPromise = null;
        throw e;
      });
  }
  return pdfjsPromise;
}

export class PdfPasswordError extends Error {}

/** Ouvre un PDF (les octets d'origine ne sont pas modifiés). */
export async function openPdf(bytes) {
  const pdfjs = await getPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes.slice(0)),
    wasmUrl: libUrl('pdfjs/wasm/'),
    standardFontDataUrl: libUrl('pdfjs/standard_fonts/'),
    iccUrl: libUrl('pdfjs/iccs/'),
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (e) {
    if (e && (e.name === 'PasswordException' || /password/i.test(e.message || ''))) throw new PdfPasswordError('password');
    throw e;
  }
}

/** Libère un PDF ouvert (compatible avec les différentes versions de pdf.js). */
export function closePdf(doc) {
  if (!doc) return;
  try {
    if (doc.loadingTask && doc.loadingTask.destroy) doc.loadingTask.destroy();
    else if (doc.destroy) doc.destroy();
  } catch (e) {
    /* déjà fermé */
  }
}

/** Dessine une page en image (plus grand côté ≈ maxSide pixels). */
export async function renderPage(doc, pageNo, maxSide, rotation) {
  const page = await doc.getPage(pageNo);
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + (rotation || 0)) % 360 });
  const scale = Math.min(4, maxSide / Math.max(base.width, base.height));
  const vp = page.getViewport({ scale, rotation: (page.rotate + (rotation || 0)) % 360 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
  page.cleanup();
  return canvas;
}

/** Texte d'une page, reconstruit ligne par ligne (vide si la page est une image scannée). */
export async function pageText(doc, pageNo) {
  const page = await doc.getPage(pageNo);
  const tc = await page.getTextContent();
  const items = tc.items
    .filter((it) => it && typeof it.str === 'string' && it.str.trim() !== '')
    .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], h: Math.abs(it.transform[3]) || 10, w: it.width || 0 }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const line = lines.find((l) => Math.abs(l.y - it.y) < Math.max(2, Math.min(l.h, it.h) * 0.5));
    if (line) line.items.push(it);
    else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines
    .map((l) => {
      l.items.sort((a, b) => a.x - b.x);
      let s = '';
      let lastEnd = null;
      for (const it of l.items) {
        if (lastEnd !== null) {
          const gap = it.x - lastEnd;
          s += gap > it.h * 1.5 ? '    ' : gap > it.h * 0.15 ? ' ' : '';
        }
        s += it.str;
        lastEnd = it.x + it.w;
      }
      return s;
    })
    .join('\n');
}

/** Extrait une page en PDF séparé (avec rotation éventuelle). Renvoie null si impossible (PDF chiffré...). */
export async function extractPage(bytes, pageIndex, rotation) {
  try {
    const PDFLib = await loadScript(libUrl('pdf-lib.min.js'), 'PDFLib');
    const src = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    if (src.isEncrypted) return null;
    const out = await PDFLib.PDFDocument.create();
    const [p] = await out.copyPages(src, [pageIndex]);
    if (rotation) p.setRotation(PDFLib.degrees((p.getRotation().angle + rotation) % 360));
    out.addPage(p);
    return await out.save();
  } catch (e) {
    return null;
  }
}

/** Tourne toutes les pages d'un PDF. */
export async function rotatePdf(bytes, rotation) {
  try {
    const PDFLib = await loadScript(libUrl('pdf-lib.min.js'), 'PDFLib');
    const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    if (doc.isEncrypted) return null;
    doc.getPages().forEach((p) => p.setRotation(PDFLib.degrees((p.getRotation().angle + rotation) % 360)));
    return await doc.save();
  } catch (e) {
    return null;
  }
}
