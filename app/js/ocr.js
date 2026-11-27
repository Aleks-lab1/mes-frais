/* Lecture automatique du texte (OCR) avec Tesseract.js : tout se passe sur l'appareil, rien n'est envoyé. */
import { loadScript } from './util.js';
import { canvasToBlob } from './imaging.js';

// Version figée : l'adresse ne change jamais. (Pour tout héberger soi-même, voir le README.)
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

let workerPromise = null;
let idleTimer = null;
let progressCb = null;
let queue = Promise.resolve();
let currentPsm = '4';

function report(status, progress) {
  if (progressCb) progressCb(status, progress);
}

async function createWorker() {
  const Tesseract = await loadScript(TESSERACT_URL, 'Tesseract', { crossOrigin: true });
  const worker = await Tesseract.createWorker('fra', 1, {
    logger: (m) => {
      if (!m) return;
      if (m.status === 'recognizing text') report('reading', m.progress || 0);
      else report('loading', m.progress || 0);
    },
    errorHandler: () => {},
  });
  await worker.setParameters({
    tessedit_pageseg_mode: '4', // une colonne de texte de tailles variables : idéal pour les tickets
    preserve_interword_spaces: '1',
  });
  currentPsm = '4';
  return worker;
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker().catch((e) => {
      workerPromise = null;
      throw e;
    });
  }
  return workerPromise;
}

function scheduleIdleStop() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const p = workerPromise;
    workerPromise = null;
    if (p) {
      try {
        (await p).terminate();
      } catch (e) {
        /* déjà arrêté */
      }
    }
  }, 90000);
}

/** Prépare la lecture en avance (téléchargement des fichiers la première fois). */
export function warmUp() {
  return getWorker().then(
    () => scheduleIdleStop(),
    () => {}
  );
}

/**
 * Lit le texte d'une image préparée. Les lectures passent une par une.
 * @param {Blob|HTMLCanvasElement} image
 * @param {(status:string, progress:number)=>void} onProgress
 * @param {{psm?: string}} [opts] mode de découpage du texte ('4' colonne, '6' bloc)
 * @returns {Promise<{text:string, confidence:number}>}
 */
export function recognize(image, onProgress, opts) {
  const job = queue.then(async () => {
    clearTimeout(idleTimer);
    progressCb = onProgress;
    try {
      report('loading', 0);
      const worker = await getWorker();
      const psm = (opts && opts.psm) || '4';
      if (psm !== currentPsm) {
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        currentPsm = psm;
      }
      const blob = image instanceof Blob ? image : await canvasToBlob(image, 'image/png');
      report('reading', 0);
      const res = await worker.recognize(blob);
      const data = (res && res.data) || {};
      return { text: data.text || '', confidence: typeof data.confidence === 'number' ? data.confidence : 0 };
    } finally {
      progressCb = null;
      scheduleIdleStop();
    }
  });
  queue = job.catch(() => {});
  return job;
}
