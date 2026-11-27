/* Images : décodage (JPG, PNG, WEBP, HEIC, TIFF...), redimensionnement, vignettes, préparation pour la lecture (OCR). */
import { loadScript, libUrl, blobToArrayBuffer } from './util.js';

const CDN = {
  heic2any: 'https://cdnjs.cloudflare.com/ajax/libs/heic2any/0.0.4/heic2any.min.js',
  utif: 'https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js',
};

export function isHeic(file) {
  return /image\/hei[cf]/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');
}
export function isTiff(file) {
  return /image\/tiff?/i.test(file.type || '') || /\.(tif|tiff)$/i.test(file.name || '');
}

function loadImgFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      // on garde l'URL : l'image peut être redessinée plusieurs fois ; libérée par releaseSource()
      img._objectUrl = url;
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    img.src = url;
  });
}

export function releaseSource(src) {
  if (!src) return;
  if (src._objectUrl) {
    URL.revokeObjectURL(src._objectUrl);
    src._objectUrl = null;
  }
  if (src.close) {
    try {
      src.close();
    } catch (e) {
      /* ImageBitmap déjà fermé */
    }
  }
  if (src instanceof HTMLCanvasElement) {
    src.width = 0;
    src.height = 0;
  }
}

export function sourceSize(src) {
  return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
}

async function tiffToCanvases(blob) {
  await loadScript(libUrl('pako.min.js'), 'pako');
  const UTIF = await loadScript(CDN.utif, 'UTIF');
  const buf = await blobToArrayBuffer(blob);
  const ifds = UTIF.decode(buf);
  const pages = [];
  for (const ifd of ifds) {
    UTIF.decodeImage(buf, ifd, ifds);
    if (!ifd.width || !ifd.height) continue;
    const rgba = UTIF.toRGBA8(ifd);
    const c = document.createElement('canvas');
    c.width = ifd.width;
    c.height = ifd.height;
    const ctx = c.getContext('2d');
    const imgData = ctx.createImageData(ifd.width, ifd.height);
    imgData.data.set(rgba);
    ctx.putImageData(imgData, 0, 0);
    pages.push(c);
  }
  return pages;
}

/**
 * Décode un fichier image. Renvoie une liste de "sources" dessinables (plusieurs pour un TIFF multi-pages).
 * Lève une erreur avec un message clair si le format n'est pas lisible.
 */
export async function decodeImageFile(file) {
  // 1) le navigateur sait peut-être lire le fichier tout seul (Safari lit HEIC et TIFF)
  try {
    const img = await loadImgFromBlob(file);
    if (img.naturalWidth > 0) return [img];
  } catch (e) {
    /* on essaie les convertisseurs */
  }
  if (isHeic(file)) {
    try {
      const heic2any = await loadScript(CDN.heic2any, 'heic2any');
      let out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
      if (!Array.isArray(out)) out = [out];
      const imgs = [];
      for (const b of out) {
        const img = await loadImgFromBlob(b);
        img._converted = b; // pour ne pas reconvertir à l'enregistrement
        imgs.push(img);
      }
      return imgs;
    } catch (e) {
      throw new Error('La photo « ' + file.name + ' » (format HEIC) n\'a pas pu être convertie. Vérifiez votre connexion internet puis réessayez.');
    }
  }
  if (isTiff(file)) {
    try {
      const pages = await tiffToCanvases(file);
      if (pages.length) return pages;
    } catch (e) {
      throw new Error('Le fichier « ' + file.name + ' » (format TIFF) n\'a pas pu être lu. Vérifiez votre connexion internet puis réessayez.');
    }
  }
  throw new Error('« ' + file.name + ' » n\'est pas une image lisible : il a été ignoré.');
}

/** Dessine la source, tournée de `rotation` degrés et réduite pour que le plus grand côté fasse au plus `maxSide`. */
export function drawScaled(src, maxSide, rotation) {
  const { w, h } = sourceSize(src);
  const s = Math.min(1, maxSide / Math.max(w, h));
  const dw = Math.max(1, Math.round(w * s));
  const dh = Math.max(1, Math.round(h * s));
  const rot = ((rotation || 0) % 360 + 360) % 360;
  const c = document.createElement('canvas');
  const swap = rot === 90 || rot === 270;
  c.width = swap ? dh : dw;
  c.height = swap ? dw : dh;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  return c;
}

export function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), type, quality);
    } else {
      const dataUrl = canvas.toDataURL(type, quality);
      const bin = atob(dataUrl.split(',')[1]);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      resolve(new Blob([arr], { type }));
    }
  });
}

/** Vignette carrée (recadrée au centre) pour la liste. */
export async function makeThumb(src) {
  const { w, h } = sourceSize(src);
  const size = 168;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  const side = Math.min(w, h);
  // on montre plutôt le haut du ticket (nom du commerçant)
  const sx = (w - side) / 2;
  const sy = h > w ? Math.min((h - side) * 0.15, h - side) : (h - side) / 2;
  ctx.drawImage(src, sx, sy, side, side, 0, 0, size, size);
  const b = await canvasToBlob(c, 'image/jpeg', 0.8);
  c.width = 0;
  c.height = 0;
  return b;
}

/* ------------------------------------------------------------------ */
/* Préparation pour l'OCR : recadrage sur le papier, éclairage uniforme */
/* ------------------------------------------------------------------ */

function otsu(hist, total) {
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let wb = 0;
  let sb = 0;
  let best = 0;
  let thr = 127;
  for (let t = 0; t < 256; t++) {
    wb += hist[t];
    if (!wb) continue;
    const wf = total - wb;
    if (!wf) break;
    sb += t * hist[t];
    const mb = sb / wb;
    const mf = (sumAll - sb) / wf;
    const between = wb * wf * (mb - mf) * (mb - mf);
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

/**
 * Cherche le ticket sur une version réduite de la photo : parmi les zones claires et peu colorées,
 * on garde celle qui ressemble le plus à un ticket (assez grande, bien rectangulaire, avec du texte,
 * pas une tache de lumière collée au bord de la photo).
 * Renvoie le cadre en proportions (0..1) et un masque "intérieur du ticket" basse résolution.
 */
function findPaper(canvas) {
  const W = canvas.width;
  const H = canvas.height;
  const s = 360 / Math.max(W, H);
  const w = Math.max(8, Math.round(W * s));
  const h = Math.max(8, Math.round(H * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;
  const lum = new Uint8Array(w * h);
  const sat = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const r = d[p];
    const g = d[p + 1];
    const b = d[p + 2];
    lum[i] = (r * 299 + g * 587 + b * 114) / 1000;
    hist[lum[i]]++;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    sat[i] = mx ? (mx - mn) / mx : 0;
  }
  // détail fin (le texte du ticket) : écart à la moyenne 3x3
  const detail = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += lum[i + dy * w + dx];
      detail[i] = Math.abs(lum[i] - sum / 9);
    }
  }
  const t = otsu(hist, w * h);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = lum[i] > t && sat[i] < 0.35 ? 1 : 0;
  // zones connexes, puis note de "ressemblance à un ticket"
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const comps = [];
  let cur = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || label[start]) continue;
    cur++;
    let sp = 0;
    stack[sp++] = start;
    label[start] = cur;
    let n = 0;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    while (sp) {
      const i = stack[--sp];
      n++;
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && mask[i - 1] && !label[i - 1]) (label[i - 1] = cur), (stack[sp++] = i - 1);
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) (label[i + 1] = cur), (stack[sp++] = i + 1);
      if (y > 0 && mask[i - w] && !label[i - w]) (label[i - w] = cur), (stack[sp++] = i - w);
      if (y < h - 1 && mask[i + w] && !label[i + w]) (label[i + w] = cur), (stack[sp++] = i + w);
    }
    if (n >= 0.015 * w * h) comps.push({ label: cur, n, box: [x0, y0, x1, y1] });
  }
  let best = null;
  comps.forEach((k) => {
    const [x0, y0, x1, y1] = k.box;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const af = k.n / (w * h);
    const rect = k.n / (bw * bh);
    const edges = (x0 === 0) + (y0 === 0) + (x1 === w - 1) + (y1 === h - 1);
    let det = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) det += detail[y * w + x];
    det /= bw * bh;
    k.score = Math.sqrt(af) * rect * rect * (edges >= 2 && af < 0.5 ? 0.45 : 1) * (0.4 + Math.min(det, 8) / 8);
    if (!best || k.score > best.score) best = k;
  });
  if (!best) return null;
  const bestLabel = best.label;
  const [bx0, by0, bx1, by1] = best.box;
  if ((bx1 - bx0 + 1) * (by1 - by0 + 1) > 0.97 * w * h) return null; // tout est clair : pas de fond à retirer
  // extérieur = pixels hors ticket reliés au bord de l'image (les textes à l'intérieur restent "intérieur")
  const outside = new Uint8Array(w * h);
  let sp = 0;
  const pushOut = (i) => {
    if (label[i] !== bestLabel && !outside[i]) {
      outside[i] = 1;
      stack[sp++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    pushOut(x);
    pushOut((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    pushOut(y * w);
    pushOut(y * w + w - 1);
  }
  while (sp) {
    const i = stack[--sp];
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) pushOut(i - 1);
    if (x < w - 1) pushOut(i + 1);
    if (y > 0) pushOut(i - w);
    if (y < h - 1) pushOut(i + w);
  }
  // intérieur érodé d'un pixel (on évite le bord sombre)
  const inside = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let ok = 1;
      for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) if (outside[(y + dy) * w + x + dx]) ok = 0;
      inside[y * w + x] = ok;
    }
  }
  const m = 0.01;
  return {
    box: [Math.max(0, bx0 / w - m), Math.max(0, by0 / h - m), Math.min(1, (bx1 + 1) / w + m), Math.min(1, (by1 + 1) / h + m)],
    inside,
    w,
    h,
  };
}

/**
 * Hauteur typique des caractères (en pixels de `canvas`) dans la zone `box` (proportions 0..1) :
 * médiane des hauteurs des petites taches sombres (les lettres), sur une version réduite.
 */
function textHeight(canvas, box) {
  const sx = box[0] * canvas.width;
  const sy = box[1] * canvas.height;
  const sw = Math.max(1, (box[2] - box[0]) * canvas.width);
  const sh = Math.max(1, (box[3] - box[1]) * canvas.height);
  const f = Math.min(1, 1100 / Math.max(sw, sh));
  const w = Math.max(8, Math.round(sw * f));
  const h = Math.max(8, Math.round(sh * f));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  c.width = c.height = 0;
  const g = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) g[i] = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000;
  // seuil local : plus sombre que la moyenne du voisinage (image intégrale)
  const r = Math.max(6, Math.round(Math.min(w, h) / 30));
  const ii = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row;
    }
  }
  const dark = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - r);
    const yb = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r);
      const xb = Math.min(w, x + r + 1);
      const sum = ii[yb * (w + 1) + xb] - ii[ya * (w + 1) + xb] - ii[yb * (w + 1) + xa] + ii[ya * (w + 1) + xa];
      const mean = sum / ((yb - ya) * (xb - xa));
      dark[y * w + x] = g[y * w + x] < mean - 18 ? 1 : 0;
    }
  }
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const heights = [];
  for (let start = 0; start < w * h; start++) {
    if (!dark[start] || seen[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let n = 0;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    while (sp) {
      const i = stack[--sp];
      n++;
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (dark[j] && !seen[j]) {
            seen[j] = 1;
            stack[sp++] = j;
          }
        }
      }
    }
    const bh = y1 - y0 + 1;
    const bw = x1 - x0 + 1;
    if (bh >= 4 && bh <= h * 0.15 && bw <= bh * 2.5 && n >= bh * bw * 0.12) heights.push(bh);
  }
  if (heights.length < 15) return 0;
  heights.sort((a, b) => a - b);
  return heights[heights.length >> 1] / f;
}

/** Dessine la zone `box` (proportions 0..1 de l'image tournée) de la source, en W x H pixels. */
function drawRegion(src, rotation, box, W, H) {
  const { w, h } = sourceSize(src);
  const rot = ((rotation || 0) % 360 + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const RW = swap ? h : w;
  const RH = swap ? w : h;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(W / ((box[2] - box[0]) * RW), H / ((box[3] - box[1]) * RH));
  ctx.translate(-box[0] * RW, -box[1] * RH);
  ctx.translate(RW / 2, RH / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(src, -w / 2, -h / 2, w, h);
  return c;
}

/**
 * Prépare une image pour la lecture automatique : recadre sur le ticket, passe en niveaux de gris,
 * corrige l'éclairage (ombres, papier jauni) et renforce le contraste.
 * @param {HTMLCanvasElement} canvas image déjà tournée (orientation finale)
 */
export function prepareForOcr(canvas, opts) {
  const o = opts || {};
  const paper = findPaper(canvas);
  const box = paper ? paper.box : [0, 0, 1, 1];
  const sw = (box[2] - box[0]) * canvas.width;
  const sh = (box[3] - box[1]) * canvas.height;
  // taille du texte : on vise des caractères d'environ 28 pixels de haut (idéal pour la lecture)
  const th = textHeight(canvas, box);
  let k;
  if (th > 0) k = Math.min(4, Math.max(0.35, 28 / th));
  else {
    const s0 = Math.min(1, 2200 / Math.max(sw, sh));
    k = Math.max(sw, sh) < 1100 ? Math.min(2, 1400 / Math.max(sw, sh)) : s0;
  }
  // limites de taille (mémoire et temps de lecture sur téléphone)
  k = Math.min(k, 3400 / Math.max(sw, sh), Math.sqrt(4.5e6 / (sw * sh)));
  const W = Math.max(1, Math.round(sw * k));
  const H = Math.max(1, Math.round(sh * k));
  let out;
  const srcSize = o.src ? sourceSize(o.src) : null;
  if (k > 1.05 && srcSize && Math.max(srcSize.w, srcSize.h) > Math.max(canvas.width, canvas.height) * 1.1) {
    // la photo d'origine est plus précise que la version réduite : on y reprend la zone du ticket
    out = drawRegion(o.src, o.rotation, box, W, H);
  } else {
    out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const c0 = out.getContext('2d', { willReadFrequently: true });
    c0.imageSmoothingQuality = 'high';
    c0.drawImage(canvas, box[0] * canvas.width, box[1] * canvas.height, sw, sh, 0, 0, W, H);
  }
  const ctx = out.getContext('2d', { willReadFrequently: true });
  out._textHeight = th ? th * k : 0;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; i < W * H; i++, p += 4) gray[i] = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000;

  // fond estimé : maximum par blocs, dilaté puis lissé
  const block = th > 0 ? Math.max(12, Math.round(1.3 * th * k)) : Math.max(8, Math.round(Math.max(W, H) / 120));
  const gw = Math.ceil(W / block);
  const gh = Math.ceil(H / block);
  let grid = new Float32Array(gw * gh);
  for (let y = 0; y < H; y++) {
    const gy = (y / block) | 0;
    for (let x = 0; x < W; x++) {
      const gi = gy * gw + ((x / block) | 0);
      const v = gray[y * W + x];
      if (v > grid[gi]) grid[gi] = v;
    }
  }
  const pass = (src, op) => {
    const dst = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let acc = op === 'max' ? 0 : 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(gh - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(gw - 1, Math.max(0, x + dx));
            const v = src[yy * gw + xx];
            if (op === 'max') acc = v > acc ? v : acc;
            else acc += v;
            n++;
          }
        }
        dst[y * gw + x] = op === 'max' ? acc : acc / n;
      }
    }
    return dst;
  };
  grid = pass(grid, 'max');
  grid = pass(grid, 'mean');
  grid = pass(grid, 'mean');

  // division par le fond (interpolation bilinéaire de la grille)
  const norm = new Float32Array(W * H);
  const hist = new Uint32Array(256);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(gh - 1, Math.max(0, y / block - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(gw - 1, Math.max(0, x / block - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;
      const bg =
        (grid[y0 * gw + x0] * (1 - tx) + grid[y0 * gw + x1] * tx) * (1 - ty) + (grid[y1 * gw + x0] * (1 - tx) + grid[y1 * gw + x1] * tx) * ty;
      let v = (gray[y * W + x] / Math.max(bg, 1)) * 255;
      if (v > 255) v = 255;
      norm[y * W + x] = v;
      hist[v | 0]++;
    }
  }
  // étirement du contraste : 1 % le plus sombre -> noir, papier (60 %) -> blanc
  const total = W * H;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (acc >= total * 0.01) {
      lo = t;
      break;
    }
  }
  acc = 0;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (acc >= total * 0.6) {
      hi = t;
      break;
    }
  }
  const range = Math.max(hi - lo, 1);
  for (let y = 0; y < H; y++) {
    // masque "hors ticket" -> blanc
    let my = 0;
    if (paper) my = Math.min(paper.h - 1, Math.floor((box[1] + (y / H) * (box[3] - box[1])) * paper.h));
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let v = ((norm[i] - lo) / range) * 255;
      if (paper) {
        const mx = Math.min(paper.w - 1, Math.floor((box[0] + (x / W) * (box[2] - box[0])) * paper.w));
        if (!paper.inside[my * paper.w + mx]) v = 255;
      }
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      const p = i * 4;
      d[p] = d[p + 1] = d[p + 2] = v;
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/* ------------------------------------------------------------------ */
/* Variantes pour la triple lecture                                    */
/* ------------------------------------------------------------------ */

/** Largeurs de 3 flous "boîte" successifs équivalents à un flou gaussien. */
function boxesForGauss(sigma) {
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes;
}

function boxBlurH(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    let ti = y * w;
    let li = ti;
    let ri = ti + r;
    const fv = src[ti];
    const lv = src[ti + w - 1];
    let val = (r + 1) * fv;
    for (let j = 0; j < r; j++) val += src[ti + Math.min(j, w - 1)];
    for (let j = 0; j <= r; j++) {
      val += (ri < y * w + w ? src[ri++] : lv) - fv;
      dst[ti++] = val * iarr;
    }
    for (let j = r + 1; j < w - r; j++) {
      val += src[ri++] - src[li++];
      dst[ti++] = val * iarr;
    }
    for (let j = Math.max(w - r, r + 1); j < w; j++) {
      val += lv - src[li++];
      dst[ti++] = val * iarr;
    }
  }
}

function boxBlurV(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1);
  for (let x = 0; x < w; x++) {
    let ti = x;
    let li = ti;
    let ri = ti + r * w;
    const fv = src[ti];
    const lv = src[ti + w * (h - 1)];
    let val = (r + 1) * fv;
    for (let j = 0; j < r; j++) val += src[ti + Math.min(j, h - 1) * w];
    for (let j = 0; j <= r; j++) {
      val += (ri < w * h ? src[ri] : lv) - fv;
      if (ri < w * h) ri += w;
      dst[ti] = val * iarr;
      ti += w;
    }
    for (let j = r + 1; j < h - r; j++) {
      val += src[ri] - src[li];
      li += w;
      ri += w;
      dst[ti] = val * iarr;
      ti += w;
    }
    for (let j = Math.max(h - r, r + 1); j < h; j++) {
      val += lv - src[li];
      li += w;
      dst[ti] = val * iarr;
      ti += w;
    }
  }
}

/** Flou gaussien approché (3 flous boîte), sur un tableau de niveaux de gris. */
function gaussBlur(src, w, h, sigma) {
  let a = Float32Array.from(src);
  let b = new Float32Array(w * h);
  boxesForGauss(sigma).forEach((size) => {
    const r = (size - 1) >> 1;
    if (r < 1) return;
    boxBlurH(a, b, w, h, r);
    boxBlurV(b, a, w, h, r);
  });
  return a;
}

function grayOf(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const g = new Float32Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000;
  return g;
}

function putGray(canvas, g) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0, p = 0; i < g.length; i++, p += 4) {
    const v = g[i] < 0 ? 0 : g[i] > 255 ? 255 : g[i];
    d[p] = d[p + 1] = d[p + 2] = v;
    d[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function scaled(canvas, f) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(canvas.width * f));
  c.height = Math.max(1, Math.round(canvas.height * f));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

/**
 * Trois versions de l'image préparée, lues séparément puis fusionnées :
 * telle quelle (lecture "bloc"), agrandie, et agrandie en noir et blanc (seuil local).
 * Les erreurs de lecture changent d'une version à l'autre : le vote les corrige.
 */
export function ocrVariants(prep) {
  const out = [{ canvas: prep, psm: '6' }];
  const px = prep.width * prep.height;
  const f = Math.max(1, Math.min(1.5, Math.sqrt(6e6 / px)));
  const big = scaled(prep, f);
  out.push({ canvas: big, psm: '4' });
  const bin = document.createElement('canvas');
  bin.width = big.width;
  bin.height = big.height;
  const w = big.width;
  const h = big.height;
  const b = gaussBlur(grayOf(big), w, h, 0.7);
  const mean = gaussBlur(b, w, h, 6.5);
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = b[i] > mean[i] - 12 ? 255 : 0;
  putGray(bin, g);
  out.push({ canvas: bin, psm: '4' });
  return out;
}
