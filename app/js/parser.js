/*
 * Lecture des informations d'un ticket de caisse / d'une facture à partir du texte
 * (texte reconnu par l'OCR ou texte d'un PDF).
 *
 * Fonctions pures, sans dépendance : utilisables dans le navigateur et dans Node (tests).
 * Pas de "lookbehind" dans les expressions régulières (incompatible avec les anciens iPhone).
 */

export const CATEGORIES_DEFAULT = [
  { id: 'repas', label: 'Repas', icon: '🍽️' },
  { id: 'transport', label: 'Transport', icon: '🚆' },
  { id: 'carburant', label: 'Carburant', icon: '⛽' },
  { id: 'parking', label: 'Parking', icon: '🅿️' },
  { id: 'hotel', label: 'Hôtel & voyage', icon: '🏨' },
  { id: 'materiaux', label: 'Matériaux & outillage', icon: '🧱' },
  { id: 'informatique', label: 'Informatique & téléphone', icon: '💻' },
  { id: 'bureau', label: 'Fournitures de bureau', icon: '📎' },
  { id: 'courses', label: 'Courses', icon: '🛒' },
  { id: 'autre', label: 'Autre', icon: '📦' },
];

const KNOWN_RATES = [8.1, 2.6, 3.8, 7.7, 2.5, 3.7, 8.0, 20, 10, 5.5, 2.1, 19, 7, 22, 5, 4, 13];

/** minuscules + sans accents (pour comparer des mots-clés) */
export function fold(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** Nettoie le texte brut (apostrophes, espaces insécables, tirets...) et le découpe en lignes non vides. */
export function toLines(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/[‘’‛`´ʼ]/g, "'")
    .replace(/[    ]/g, ' ')
    .replace(/[–—−]/g, '-')
    .split('\n')
    .map((l) => l.replace(/\s+$/g, ''))
    .filter((l) => /[0-9A-Za-zÀ-ÿ€$£]/.test(l));
}

/* ------------------------------------------------------------------ */
/* Montants                                                            */
/* ------------------------------------------------------------------ */

// 1'245.60 | 1 245,60 | 45.90 | 45,90 | 45 .90 | 12.-   (sans lookbehind : on vérifie le caractère précédent à la main)
const AMOUNT_RE = /(\d{1,3}(?:['’ ]\d{3})+|\d+)\s?([.,])\s?(\d{2})(?!\d)|(\d+)\.\s?-{1,2}/g;

/** Trouve les montants (avec 2 décimales, ou au format suisse "12.-") dans une ligne. */
export function findAmounts(line) {
  const out = [];
  AMOUNT_RE.lastIndex = 0;
  let m;
  while ((m = AMOUNT_RE.exec(line))) {
    const start = m.index;
    const end = start + m[0].length;
    const prev = start > 0 ? line[start - 1] : '';
    if (/[\d.,']/.test(prev)) {
      // fait partie d'un nombre plus long (ex: CHE-116.320.524) -> on avance d'un caractère
      AMOUNT_RE.lastIndex = start + 1;
      continue;
    }
    const after = line.slice(end, end + 3);
    // date (17.02.2026), heure (14.32.10), numéro (1.234.5) ou pourcentage (8.10%)
    if (/^[./]\d/.test(after) || /^\s?%/.test(after)) {
      continue;
    }
    let value;
    if (m[4] !== undefined) {
      value = parseInt(m[4], 10);
    } else {
      const intPart = parseInt(m[1].replace(/['’ ]/g, ''), 10);
      value = intPart + parseInt(m[3], 10) / 100;
    }
    if (!isFinite(value)) continue;
    out.push({ value: round2(value), index: start, raw: m[0] });
  }
  return out;
}

/** Convertit une saisie utilisateur ("1'234,50", "12.5", "12.-") en nombre. */
export function parseUserAmount(s) {
  if (s === null || s === undefined) return null;
  let t = String(s).trim().replace(/[‘’'   ]/g, '').replace(/(CHF|EUR|USD|GBP|Fr\.?|€|\$|£)/gi, '');
  if (!t) return null;
  t = t.replace(/\.-+$/, '');
  // "1.234,50" -> 1234.50 ; "1,234.50" -> 1234.50 ; "12,5" -> 12.5
  const lastComma = t.lastIndexOf(',');
  const lastDot = t.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) t = t.replace(/\./g, '').replace(',', '.');
    else t = t.replace(/,/g, '');
  } else if (lastComma > -1) {
    t = t.replace(',', '.');
  }
  if (!/^-?\d*\.?\d+$/.test(t)) return null;
  const v = parseFloat(t);
  return isFinite(v) ? round2(v) : null;
}

/* ------------------------------------------------------------------ */
/* Mots-clés                                                           */
/* ------------------------------------------------------------------ */

// tolérance OCR : o <-> 0, l <-> 1/i
const O = '[o0]';
const L = '[l1i|]';
const TOTAL = 't' + O + 'ta' + L;

const RE_TOTAL_STRONG = new RegExp(
  '(' + TOTAL + '\\s*(a|à)?\\s*payer|net\\s*a\\s*payer|m' + O + 'ntant\\s*(t' + O + 'ta' + L + '|a\\s*payer|du|ttc|net)|' +
    TOTAL + '\\s*(ttc|chf|eur|fr\\b|sfr|general|du|incl|inkl|brutto)|(^|\\s)a\\s*payer|zu\\s*(be)?zahlen|zahlbetrag|rechnungsbetrag|' +
    'gesamtbetrag|endbetrag|' + TOTAL + 'e\\b|importo|da\\s*pagare|amount\\s*due|grand\\s*' + TOTAL + '|solde\\s*(du|a\\s*payer))'
);
const RE_TOTAL_WEAK = new RegExp('(' + TOTAL + '|summe|gesamt|m' + O + 'ntant|betrag|somme|solde)');
const RE_TOTAL_WEAKER = /(\bprix\b|\bpreis\b|bezahlt|\bpaye\b|\bpaid\b)/;
const RE_TOTAL_EXCLUDE =
  /(sous[\s-]*t[o0]ta|sub[\s-]*t[o0]ta|zwischensumme|t[o0]ta[l1i]\s*(ht|hors|net\b|netto|excl|exkl|tva|mwst|iva|vat|art|pos|points|punkte|rabais|remise)|hors\s*(tva|taxe)|excl|exkl|ohne\s*mw|netto|\bht\b|rabais|remise|reduction|discount|cumulus|supercard|points|punkte|pourboire|trinkgeld|acompte|anzahlung|deja\s*paye|bereits)/;
const RE_VAT = /(\bt\.?\s?v\.?\s?a\b|mwst|mw\.?\s?st|\biva\b|\bvat\b|\bust\b|taxe sur la valeur)/;
const RE_INCL = /(incl|inkl|ttc|compris|incluse|inclus|enthalten)/;
const RE_PAY_CARD =
  /(visa|master\s?card|maestro|v\s?pay|amex|american\s?express|postfinance|debit|credit\s?card|carte|\bcard\b|\bcb\b|\bec\b|karte|apple\s?pay|google\s?pay|samsung\s?pay|sans\s?contact|kontaktlos|contactless)/;
const RE_TWINT = /tw[i1l]nt/;
const RE_CASH = /(especes|espece|\bbar\b|barzahlung|\bcash\b|comptant|liquide|en\s?liquide|contanti)/;
const RE_GIVEN = /(especes|espece|\bbar\b|\bcash\b|comptant|recu|erhalten|gegeben|contanti|ricevuto)/;
const RE_CHANGE = /(rendu|monnaie|ruckgeld|retour\b|\bchange\b|zuruck|resto)/;
const RE_TRANSFER = /(virement|bulletin|qr[\s-]?facture|qr[\s-]?rechnung|\biban\b|e-?banking|uberweisung|bonifico)/;

const RE_DATE_GOOD = /(date|datum|\bdata\b|\ble\b|\bdu\b|facture\s*du|rechnungsdatum|ausgestellt|emis|emise|\bvom\b)/;
const RE_DATE_BAD = /(echeance|payable|zahlbar|fallig|\bdue\b|valable|gultig|expir|\bexp\b|\bbis\b|jusqu|valid|periode|period|zeitraum|depuis|seit|naissance|geburt|livraison|lieferung|commande|bestellung|garantie)/;

/* ------------------------------------------------------------------ */
/* Total                                                               */
/* ------------------------------------------------------------------ */

function letterCount(s) {
  const m = s.match(/[A-Za-zÀ-ÿ]/g);
  return m ? m.length : 0;
}

function findTotal(lines, folded) {
  const occ = []; // {value, score, line}
  const n = lines.length;
  for (let i = 0; i < n; i++) {
    const f = folded[i];
    let amounts = findAmounts(lines[i]);
    const strong = RE_TOTAL_STRONG.test(f);
    const weak = !strong && RE_TOTAL_WEAK.test(f);
    const weaker = !strong && !weak && RE_TOTAL_WEAKER.test(f);
    const exclude = RE_TOTAL_EXCLUDE.test(f);
    const vat = RE_VAT.test(f) || /\d\s?%/.test(f);
    const incl = RE_INCL.test(f);
    let fromNext = false;
    // "TOTAL" seul sur sa ligne, montant sur la ligne suivante
    if (amounts.length === 0 && (strong || weak || weaker) && !exclude) {
      for (let k = i + 1; k <= Math.min(i + 2, n - 1); k++) {
        const a = findAmounts(lines[k]);
        if (a.length && letterCount(lines[k]) <= 4) {
          amounts = a;
          fromNext = true;
          break;
        }
      }
    }
    if (!amounts.length) continue;
    let score = 0;
    if (strong) score += 12;
    else if (weak) score += 8;
    else if (weaker) score += 5;
    if ((strong || weak) && /^\W*(t[o0]ta|m[o0]ntant|a\s*payer|summe|gesamt|net)/.test(f)) score += 1;
    if (/(\bchf\b|\bsfr\b|\beur\b|€|\bfr\.)/.test(f)) score += 1;
    if (RE_PAY_CARD.test(f) || RE_TWINT.test(f)) score += 5;
    if (RE_GIVEN.test(f) && !(strong || weak)) score += 2;
    if (RE_CHANGE.test(f)) score -= 20;
    if (exclude) score -= 15;
    if (vat && !incl && !strong) score -= 15;
    if (vat && !strong && !weak) score -= 5;
    // dernier montant de la ligne = le plus souvent le total de la ligne
    const list = fromNext ? amounts : [amounts[amounts.length - 1]].concat(amounts.slice(0, -1));
    const isPay = RE_PAY_CARD.test(f) || RE_TWINT.test(f);
    list.forEach((a, idx) => {
      occ.push({
        value: a.value,
        score: idx === 0 ? score : Math.min(score, 0) - 2,
        line: i,
        kw: idx === 0 && (strong || weak) && !exclude,
        pay: idx === 0 && isPay,
      });
    });
  }
  if (!occ.length) return { value: null, sure: false, candidates: [] };
  // agrégation par valeur
  const byVal = new Map();
  occ.forEach((o) => {
    if (o.value <= 0 || o.value > 1e7) return;
    const k = o.value.toFixed(2);
    const cur = byVal.get(k) || { value: o.value, best: -Infinity, count: 0, kw: false, pay: false };
    cur.best = Math.max(cur.best, o.score);
    if (o.score >= 0) cur.count += 1;
    if (o.kw) cur.kw = true;
    if (o.pay) cur.pay = true;
    byVal.set(k, cur);
  });
  const cands = Array.from(byVal.values());
  if (!cands.length) return { value: null, sure: false, candidates: [] };
  const maxVal = Math.max.apply(null, cands.filter((c) => c.best >= 0).map((c) => c.value).concat([0]));
  cands.forEach((c) => {
    c.score = c.best + 3 * Math.min(Math.max(c.count - 1, 0), 2) + (c.value === maxVal && c.best >= 0 ? 2 : 0) + (c.kw && c.pay ? 6 : 0);
  });
  cands.sort((a, b) => b.score - a.score || b.value - a.value);
  const best = cands[0];
  return { value: best.value, sure: best.score >= 8, candidates: cands.slice(0, 5) };
}

/* ------------------------------------------------------------------ */
/* Date                                                                */
/* ------------------------------------------------------------------ */

const MONTHS = [
  ['janvier', 'janv', 'jan', 'januar', 'january', 'gennaio', 'genn'],
  ['fevrier', 'fevr', 'fev', 'feb', 'februar', 'february', 'febbraio', 'febr'],
  ['mars', 'mar', 'marz', 'maerz', 'march', 'marzo'],
  ['avril', 'avr', 'apr', 'april', 'aprile'],
  ['mai', 'may', 'maggio', 'mag'],
  ['juin', 'jun', 'juni', 'june', 'giugno', 'giu'],
  ['juillet', 'juil', 'jul', 'juli', 'july', 'luglio', 'lug'],
  ['aout', 'aug', 'august', 'agosto', 'ago'],
  ['septembre', 'sept', 'sep', 'september', 'settembre', 'sett', 'set'],
  ['octobre', 'oct', 'okt', 'oktober', 'october', 'ottobre', 'ott'],
  ['novembre', 'nov', 'november'],
  ['decembre', 'dec', 'dez', 'dezember', 'december', 'dicembre', 'dic'],
];
const MONTH_LOOKUP = {};
MONTHS.forEach((names, idx) => names.forEach((n) => (MONTH_LOOKUP[n] = idx + 1)));
const MONTH_ALT = Object.keys(MONTH_LOOKUP)
  .sort((a, b) => b.length - a.length)
  .join('|');
const RE_DATE_TEXT = new RegExp('(\\d{1,2})\\.?\\s*(' + MONTH_ALT + ')\\.?\\s*(\\d{4})', 'g');
const RE_DATE_TEXT_EN = new RegExp('(' + MONTH_ALT + ')\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})', 'g');

function validDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function iso(y, m, d) {
  return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

/** Corrige les confusions OCR courantes dans les zones de chiffres (O->0, l->1, espaces autour des points). */
function digitize(line) {
  let s = line;
  for (let k = 0; k < 2; k++) {
    s = s.replace(/(\d)[Oo](?=[\d./-])/g, (m0, a) => a + '0').replace(/([\d./-])[Oo](?=\d)/g, (m0, a) => a + '0');
    s = s.replace(/(\d)[lI|](?=[\d./-])/g, (m0, a) => a + '1').replace(/([\d./-])[lI|](?=\d)/g, (m0, a) => a + '1');
  }
  s = s.replace(/(\d) ?([./]) ?(\d)/g, (m0, a, b, c) => a + b + c);
  return s;
}

/** Chiffres que la lecture confond souvent : un 0 pointé lu 6 ou 8, un 5 lu 6... */
const LOOKALIKE = { 0: '689', 1: '7', 2: '7', 3: '58', 5: '3689', 6: '05', 7: '12', 8: '036', 9: '05' };
const FIX_TO = {}; // chiffre lu -> chiffres possibles
Object.keys(LOOKALIKE).forEach((good) => LOOKALIKE[good].split('').forEach((bad) => (FIX_TO[bad] = (FIX_TO[bad] || '') + good)));

/** Variantes d'une suite de chiffres en remplaçant au plus `max` chiffres par un sosie. */
function lookalikes(digits, max) {
  const out = [];
  const walk = (i, cur, n) => {
    if (i === digits.length) {
      if (n > 0) out.push({ s: cur, n });
      return;
    }
    walk(i + 1, cur + digits[i], n);
    if (n < max) (FIX_TO[digits[i]] || '').split('').forEach((c) => walk(i + 1, cur + c, n + 1));
  };
  walk(0, '', 0);
  return out;
}

/** Date lue mais impossible (mois 64, année 2626) : on cherche la date valide la plus proche en corrigeant 1 à 3 chiffres sosies. */
function repairDate(dd, mm, yyyy, nowY) {
  const digits = dd + mm + yyyy;
  let best = null;
  lookalikes(digits, 3).forEach((v) => {
    const d = parseInt(v.s.slice(0, dd.length), 10);
    const m = parseInt(v.s.slice(dd.length, dd.length + mm.length), 10);
    let y = parseInt(v.s.slice(dd.length + mm.length), 10);
    if (y < 100) y += 2000;
    if (y < nowY - 8 || y > nowY + 1 || !validDate(y, m, d)) return;
    const cost = v.n + (y > nowY ? 0.5 : 0) + Math.abs(nowY - y) * 0.05;
    if (!best || cost < best.cost) best = { y, m, d, cost, n: v.n };
  });
  return best;
}

function findDate(lines, folded, today) {
  const now = today || new Date();
  const nowY = now.getFullYear();
  const todayIso = iso(nowY, now.getMonth() + 1, now.getDate());
  const futureLimit = new Date(now.getTime() + 2 * 86400000);
  const found = [];
  const push = (y, m, d, i, extra) => {
    if (y < 100) y += 2000;
    if (y < 2000 || y > nowY + 1 || !validDate(y, m, d)) return;
    let score = 10 + (extra || 0);
    const f = folded[i];
    if (RE_DATE_GOOD.test(f)) score += 5;
    if (RE_DATE_BAD.test(f)) score -= 8;
    if (/\d{1,2}\s?[:h]\s?\d{2}/.test(lines[i])) score += 3;
    const dt = new Date(y, m - 1, d);
    if (dt > futureLimit) score -= 12;
    if (now.getTime() - dt.getTime() > 2 * 365 * 86400000) score -= 4;
    found.push({ iso: iso(y, m, d), score, line: i });
  };
  lines.forEach((raw, i) => {
    const line = digitize(raw);
    let m;
    const reNum = /(\d{1,4})([./-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g;
    while ((m = reNum.exec(line))) {
      const prev = m.index > 0 ? line[m.index - 1] : '';
      if (/[\d.]/.test(prev)) continue;
      const a = parseInt(m[1], 10);
      const b = parseInt(m[3], 10);
      const c = parseInt(m[4], 10);
      if (m[1].length === 4) {
        // 2026-02-17 (mais pas 2026.02.17 en 2 chiffres d'année)
        if (m[4].length === 2) push(a, b, c, i);
      } else if (m[1].length <= 2) {
        let y = c < 100 ? c + 2000 : c;
        if (validDate(y, b, a) && y >= 2000 && y <= nowY + 1) push(c, b, a, i);
        else if (m[1].length === 2 && m[3].length === 2) {
          const fix = repairDate(m[1], m[3], m[4], nowY);
          if (fix) push(fix.y, fix.m, fix.d, i, -2 - 2 * fix.n);
        }
      }
    }
    // "17 02 2026" (points perdus par l'OCR) : moins sûr
    const reSp = /(^|[^\d])(\d{2}) (\d{2}) (20\d{2})(?!\d)/g;
    while ((m = reSp.exec(line))) push(parseInt(m[4], 10), parseInt(m[3], 10), parseInt(m[2], 10), i, -4);
    const f = digitize(folded[i]);
    RE_DATE_TEXT.lastIndex = 0;
    while ((m = RE_DATE_TEXT.exec(f))) push(parseInt(m[3], 10), MONTH_LOOKUP[m[2]], parseInt(m[1], 10), i);
    RE_DATE_TEXT_EN.lastIndex = 0;
    while ((m = RE_DATE_TEXT_EN.exec(f))) push(parseInt(m[3], 10), MONTH_LOOKUP[m[1]], parseInt(m[2], 10), i);
  });
  if (!found.length) return { value: null, sure: false };
  const counts = {};
  found.forEach((d) => (counts[d.iso] = (counts[d.iso] || 0) + 1));
  found.forEach((d) => (d.score += 2 * Math.min(counts[d.iso] - 1, 2)));
  found.sort((a, b) => b.score - a.score || a.line - b.line);
  const best = found[0];
  return { value: best.iso, sure: best.score >= 10 && best.iso <= todayIso, candidates: found.slice(0, 5) };
}

/* ------------------------------------------------------------------ */
/* TVA                                                                 */
/* ------------------------------------------------------------------ */

function snapRate(r) {
  let best = null;
  let bestD = 0.16;
  KNOWN_RATES.forEach((k) => {
    const d = Math.abs(k - r);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  });
  return best;
}

function vatFromRow(rate, amounts) {
  const vals = amounts.map((a) => a.value);
  if (!vals.length) return null;
  if (rate) {
    let best = null;
    let bestErr = Infinity;
    for (let t = 0; t < vals.length; t++) {
      for (let b = 0; b < vals.length; b++) {
        if (t === b || vals[t] >= vals[b]) continue;
        const onNet = (vals[b] * rate) / 100;
        const onGross = (vals[b] * rate) / (100 + rate);
        const err = Math.min(Math.abs(vals[t] - onNet), Math.abs(vals[t] - onGross));
        const tol = Math.max(0.03, vals[t] * 0.015);
        if (err <= tol && err < bestErr) {
          bestErr = err;
          best = vals[t];
        }
      }
    }
    if (best !== null) return { value: best, sure: true };
    if (vals.length === 1) return { value: vals[0], sure: false };
    return { value: Math.min.apply(null, vals), sure: false };
  }
  if (vals.length === 1) return { value: vals[0], sure: false };
  return null;
}

function findVat(lines, folded, total) {
  const rows = [];
  let totalVatLine = null;
  const rates = new Set();
  let sectionLeft = 0;
  for (let i = 0; i < lines.length; i++) {
    const f = folded[i];
    const line = digitize(lines[i]);
    const isVat = RE_VAT.test(f);
    const amounts = findAmounts(line);
    // taux explicite "8.1%" ou "8,10 %"
    let rate = null;
    const mr = line.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s?%/);
    if (mr) rate = snapRate(parseFloat(mr[1].replace(',', '.')));
    let rest = amounts;
    // "TVA 8.15  8.31" : le % a été lu comme un chiffre (ou "0.1%" pour 8.1%) -> taux suisse le plus proche
    if (!rate && isVat) {
      const mt = line.match(/(?:t\.?\s?v\.?\s?a|mwst|mw\.?\s?st|vat|iva)\.?\s*(\d{1,2}[.,]\d)(\S?)/i);
      if (mt) {
        const raw = mt[1].replace(',', '.');
        const tries = [raw].concat(lookalikes(raw.replace('.', ''), 1).map((v) => v.s.slice(0, -1) + '.' + v.s.slice(-1)));
        for (const t of tries) {
          const r0 = snapRate(parseFloat(t));
          if (r0 !== null && Math.abs(r0 - parseFloat(t)) < 0.06) {
            rate = r0;
            const tokenEnd = mt.index + mt[0].length;
            rest = amounts.filter((a) => a.index >= tokenEnd - 1 && !(a.index <= mt.index + mt[0].indexOf(mt[1]) + 1));
            break;
          }
        }
      }
    }
    // tableau sans % : "2.60  40.00  1.04"
    if (!rate && amounts.length >= 3 && sectionLeft > 0) {
      const r0 = snapRate(amounts[0].value);
      if (r0 !== null && Math.abs(r0 - amounts[0].value) < 0.11) {
        rate = r0;
        rest = amounts.slice(1);
      }
    }
    if (rate) rates.add(rate);
    if (isVat) sectionLeft = 4;
    const inSection = isVat || (sectionLeft > 0 && amounts.length >= 2 && letterCount(line) <= 6);
    if (sectionLeft > 0 && !isVat) sectionLeft -= 1;
    if (!inSection) continue;
    const isTotalLike = RE_TOTAL_STRONG.test(f) || RE_TOTAL_WEAK.test(f);
    const baseOnly = /(hors|excl|exkl|ohne|netto|\bht\b|\bnet\b|basis|base)/.test(f) && !rate;
    if (isVat && /t[o0]ta[l1i]\s*(tva|mwst|iva|vat)|(tva|mwst)\s*t[o0]ta/.test(f) && amounts.length === 1) {
      totalVatLine = amounts[0].value;
      continue;
    }
    if (baseOnly && rest.length <= 1) continue;
    if (isTotalLike && !isVat) continue;
    if (!rest.length) {
      // taux sur une ligne, montant de TVA seul sur la suivante
      if (isVat && rate && i + 1 < lines.length) {
        const nxt = findAmounts(lines[i + 1]);
        if (nxt.length === 1 && letterCount(lines[i + 1]) <= 4) rows.push({ value: nxt[0].value, sure: false, rate });
      }
      continue;
    }
    // si la ligne contient aussi le total TTC (ex: "TVA 20% HT 28,80 TVA 5,76 TTC 34,56"), on le garde pour le calcul
    const r = vatFromRow(rate, rest);
    if (r) rows.push(Object.assign({ rate }, r));
  }
  let value = null;
  let sure = false;
  if (totalVatLine !== null) {
    value = totalVatLine;
    sure = true;
  } else if (rows.length) {
    // éviter de compter deux fois la même ligne (ex: "MWST 8.1% 1.72" répété)
    const seen = new Set();
    let sum = 0;
    rows.forEach((r) => {
      const k = r.value.toFixed(2) + '|' + r.rate;
      if (seen.has(k)) return;
      seen.add(k);
      sum += r.value;
    });
    value = round2(sum);
    sure = rows.every((r) => r.sure);
  }
  if (value !== null && total) {
    if (value <= 0 || value > total * 0.3) {
      value = null;
      sure = false;
    } else if (!sure && rates.size >= 1) {
      // contrôle avec le total : TVA incluse = total x taux / (100 + taux)
      const sumRates = Array.from(rates);
      const ok = sumRates.some((r) => Math.abs(value - (total * r) / (100 + r)) <= Math.max(0.03, value * 0.015));
      if (ok) sure = true;
    }
  }
  if (value === null && total && rates.size === 1) {
    const r = Array.from(rates)[0];
    value = round2((total * r) / (100 + r));
    sure = false;
  }
  return { value, sure, rates: Array.from(rates) };
}

/* ------------------------------------------------------------------ */
/* Commerçant                                                          */
/* ------------------------------------------------------------------ */

const BRANDS = [
  ['coop pronto', 'Coop Pronto'], ['migrolino', 'Migrolino'], ['migrol', 'Migrol'], ['migros', 'Migros'], ['coop', 'Coop'],
  ['denner', 'Denner'], ['aldi', 'Aldi'], ['lidl', 'Lidl'], ['manor', 'Manor'], ['volg', 'Volg'], ['spar', 'Spar'],
  ['landi', 'Landi'], ['jumbo', 'Jumbo'], ['hornbach', 'Hornbach'], ['bauhaus', 'Bauhaus'], ['obi', 'OBI'], ['ikea', 'IKEA'],
  ['media ?markt', 'MediaMarkt'], ['interdiscount', 'Interdiscount'], ['fust', 'Fust'], ['digitec', 'Digitec'], ['galaxus', 'Galaxus'],
  ['brack', 'Brack'], ['microspot', 'Microspot'], ['swisscom', 'Swisscom'], ['sunrise', 'Sunrise'], ['salt mobile', 'Salt'],
  ['sbb', 'CFF'], ['cff', 'CFF'], ['ffs', 'CFF'], ['tpg', 'TPG'], ['unireso', 'Unireso'], ['shell', 'Shell'], ['agrola', 'Agrola'],
  ['avia', 'Avia'], ['tamoil', 'Tamoil'], ['socar', 'Socar'], ['esso', 'Esso'], ['totalenergies', 'TotalEnergies'],
  ['ruedi russel', 'Ruedi Rüssel'], ['starbucks', 'Starbucks'], ['mc ?donald', "McDonald's"], ['burger king', 'Burger King'],
  ['manora', 'Manora'], ['globus', 'Globus'], ['office world', 'Office World'], ['lyreco', 'Lyreco'], ['carrefour', 'Carrefour'],
  ['e\\.?\\s?leclerc', 'Leclerc'], ['leclerc', 'Leclerc'], ['auchan', 'Auchan'], ['intermarche', 'Intermarché'], ['super u', 'Super U'],
  ['hyper u', 'Hyper U'], ['leroy merlin', 'Leroy Merlin'], ['castorama', 'Castorama'], ['brico ?depot', 'Brico Dépôt'],
  ['point p', 'Point P'], ['fnac', 'Fnac'], ['decathlon', 'Decathlon'], ['darty', 'Darty'], ['amazon', 'Amazon'],
  ['booking\\.com', 'Booking.com'], ['airbnb', 'Airbnb'], ['uber', 'Uber'], ['easyjet', 'easyJet'], ['la poste', 'La Poste'],
  ['die post', 'La Poste'], ['postfinance', 'PostFinance'], ['k kiosk', 'k kiosk'], ['dosenbach', 'Dosenbach'],
  ['ochsner', 'Ochsner Sport'], ['do it', 'Do it + Garden'], ['apple store', 'Apple'], ['mobility', 'Mobility'],
];
const BRAND_RES = BRANDS.map(([k, v]) => [new RegExp('(^|[^a-z])' + k + '([^a-z]|$)'), v]);

const RE_NOT_MERCHANT =
  /(\btel\b|\btel\.|telephone|\bfax\b|www|http|@|\.ch\b|\.com\b|\.fr\b|\brue\b|\broute\b|\bav\.|avenue|chemin|\bch\.|\bplace\b|\bpl\.|boulevard|\bbd\b|strasse|str\.|gasse|\bweg\b|platz|\bquai\b|case postale|postfach|\bche[\s-]|mwst|\btva\b|\buid\b|\bide\b|iban|bienvenue|willkommen|benvenut|welcome|merci|danke|grazie|ticket|quittung|\bbeleg\b|facture|rechnung|fattura|\brecu\b|kassenbon|\bcaisse\b|\bkasse\b|\btable\b|serveur|bedienung|\bdate\b|datum|^\s*\d{4,5}\s+[a-z]|\bcopie\b|\bkopie\b|duplicata|original|client|kunde)/;

const ACRONYMS = new Set(['SA', 'AG', 'SBB', 'CFF', 'FFS', 'TPG', 'UBS', 'BCGE', 'BCV', 'SIG', 'TCS', 'ACS', 'BP', 'CB', 'HUG', 'EPFL', 'UNIGE', 'IKEA', 'OBI', 'SARL', 'GMBH', 'SPA', 'SAS', 'SNC']);
function capWord(w) {
  return w
    .split('-')
    .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : p))
    .join('-');
}
function smartTitle(s) {
  if (s !== s.toUpperCase() || !/[A-ZÀ-Þ]{4}/.test(s)) return s;
  const small = new Set(['du', 'de', 'des', 'la', 'le', 'les', 'et', 'au', 'aux', 'a', 'en', 'sur', 'zum', 'zur', 'am', 'im', 'der', 'die', 'das', 'und', 'von', 'di', 'del', 'della', 'da']);
  return s
    .split(/\s+/)
    .map((w, idx) => {
      const lw = w.toLowerCase();
      if (idx > 0 && small.has(lw)) return lw;
      const bare = w.replace(/[^A-ZÀ-Þ]/g, '');
      if (ACRONYMS.has(bare) || (bare.length <= 3 && !/[AEIOUYÀ-ÖØ-Þ]/.test(bare))) return w; // sigles : SBB, CFF
      return capWord(w);
    })
    .join(' ');
}

function findMerchant(lines, folded) {
  const head = Math.min(lines.length, 10);
  for (let i = 0; i < head; i++) {
    for (const [re, name] of BRAND_RES) {
      if (re.test(folded[i])) return { value: name, sure: true };
    }
  }
  for (let i = 0; i < Math.min(lines.length, 7); i++) {
    const raw = lines[i].trim();
    const f = folded[i];
    const letters = letterCount(raw);
    if (letters < 3) continue;
    const digits = (raw.match(/\d/g) || []).length;
    if (digits > letters / 2) continue;
    if (RE_NOT_MERCHANT.test(f)) continue;
    if (findAmounts(raw).length) continue;
    let clean = raw
      .replace(/^[^A-Za-zÀ-ÿ0-9]+/, '')
      .replace(/[^A-Za-zÀ-ÿ0-9.)!']+$/, '')
      .replace(/\s{2,}/g, ' ');
    if (clean.length > 40) clean = clean.slice(0, 40).replace(/\s+\S*$/, '');
    if (letterCount(clean) < 3) continue;
    return { value: smartTitle(clean), sure: false };
  }
  return { value: null, sure: false };
}

/* ------------------------------------------------------------------ */
/* Devise, paiement, catégorie                                         */
/* ------------------------------------------------------------------ */

function findCurrency(folded) {
  const all = folded.join('\n');
  const count = (re) => (all.match(re) || []).length;
  const scores = {
    CHF: count(/(\bchf\b|\bsfr\b|\bfr\.\s?\d|\d\s?fr\.)/g),
    EUR: count(/(€|\beur\b|\beuros?\b)/g),
    USD: count(/(\busd\b|us\$|\$\s?\d)/g),
    GBP: count(/(£|\bgbp\b)/g),
  };
  let best = null;
  let bestN = 0;
  Object.keys(scores).forEach((k) => {
    if (scores[k] > bestN) {
      bestN = scores[k];
      best = k;
    }
  });
  return best;
}

function findPayment(lines, folded, total) {
  const hits = [];
  folded.forEach((f, i) => {
    const amounts = findAmounts(lines[i]).map((a) => a.value);
    const matchTotal = total !== null && amounts.indexOf(total) !== -1;
    if (RE_TWINT.test(f)) hits.push({ v: 'TWINT', s: matchTotal ? 3 : 2 });
    else if (RE_PAY_CARD.test(f) && !/carte\s*(cumulus|supercard|fidelite|client)/.test(f)) hits.push({ v: 'Carte', s: matchTotal ? 3 : 1 });
    else if (RE_CASH.test(f) || /^\W*bar\b/.test(f)) hits.push({ v: 'Espèces', s: 1 + (amounts.length ? 1 : 0) });
    else if (RE_TRANSFER.test(f)) hits.push({ v: 'Virement', s: 0.5 });
  });
  if (!hits.length) return null;
  hits.sort((a, b) => b.s - a.s);
  return hits[0].v;
}

const CATEGORY_RULES = [
  ['carburant', /(sans\s?plomb|bleifrei|diesel|essence|benzin|carburant|super\s?95|super\s?98|\bsp\s?9[58]\b|prix\s?\/\s?l|litres?\b|zapfsaule|\bpompe\b|shell|\bbp\b|esso|avia|tamoil|socar|migrol\b|agrola|totalenergies|ruedi|\beni\b)/],
  ['parking', /(parking|parkhaus|parkplatz|stationnement|horodateur|place de parc|parkuhr|fondation des parkings)/],
  ['transport', /(\bsbb\b|\bcff\b|\bffs\b|\btpg\b|unireso|billet|fahrkarte|biglietto|\btaxi\b|\buber\b|\btrain\b|\bbus\b|\btram\b|easyjet|lufthansa|\bvol\b|flight|peage|vignette|mobility|demi-tarif|carte journaliere)/],
  ['hotel', /(hotel|auberge|booking\.com|airbnb|nuitee|ubernachtung|chambre|taxe de sejour|kurtaxe|arrivee|depart\b|check-?in)/],
  ['repas', /(restaurant|\bcafe\b|brasserie|pizzeria|pizza|trattoria|bistro|snack|kebab|sushi|burger|mc ?donald|starbucks|boulangerie|backerei|confiserie|tea-?room|traiteur|take ?away|plat du jour|menu du jour|\bboissons?\b|getranke|manora|serveur|couverts|tavola|osteria)/],
  ['materiaux', /(hornbach|jumbo|bauhaus|\bobi\b|landi|brico|leroy merlin|castorama|point p|do it|quincaillerie|outillage|werkzeug|baumarkt|bau-|placo|platre|peinture|enduit|ciment|beton|\bvis\b|cheville|carrelage|materiaux|\bbois\b)/],
  ['informatique', /(digitec|galaxus|brack|microspot|media ?markt|interdiscount|fust|apple|swisscom|sunrise|salt mobile|logiciel|software|licence|ordinateur|laptop|imprimante|toner|cartouche|\bssd\b|\busb\b|internet|abonnement mobile|inone)/],
  ['bureau', /(office world|lyreco|papeterie|papier|stylo|enveloppe|classeur|timbre|la poste|die post|\bporto\b|cartouches? d'encre|agrafe)/],
  ['courses', /(migros|coop|denner|aldi|lidl|carrefour|leclerc|auchan|intermarche|super u|hyper u|spar|volg|manor food|supermarche|epicerie)/],
];

export function suggestCategory(text, merchant, learned) {
  const m = fold(merchant || '');
  if (learned && m) {
    const key = merchantKey(merchant);
    if (key && learned[key]) return learned[key];
  }
  const f = fold(text || '') + '\n' + m;
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(m)) return cat;
  }
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(f)) return cat;
  }
  return null;
}

/** Clé courte pour retenir la catégorie choisie pour un commerçant ("Migros Genève" -> "migros"). */
export function merchantKey(name) {
  const f = fold(name || '').replace(/[^a-z0-9 ]/g, ' ').trim();
  if (!f) return '';
  const words = f
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/^(sa|ag|sarl|gmbh|cie|the|les|la|le|de|du|des|aux|au|et|chez|zum|zur|der|die|das|und|am|im|di|del|da)$/.test(w));
  return words.slice(0, 2).join(' ');
}

/* ------------------------------------------------------------------ */
/* Point d'entrée                                                      */
/* ------------------------------------------------------------------ */

/**
 * @param {string} text  texte brut
 * @param {{today?: Date, learned?: Object}} [opts]
 */
export { LOOKALIKE, lookalikes };

export function parseReceipt(text, opts) {
  const o = opts || {};
  const lines = toLines(text);
  const folded = lines.map(fold);
  const total = findTotal(lines, folded);
  const date = findDate(lines, folded, o.today);
  const vat = findVat(lines, folded, total.value);
  const merchant = findMerchant(lines, folded);
  const currency = findCurrency(folded);
  const payment = findPayment(lines, folded, total.value);
  const category = suggestCategory(text, merchant.value, o.learned);
  return {
    date: date.value,
    amount: total.value,
    vat: vat.value,
    currency,
    merchant: merchant.value,
    payment,
    category,
    sure: { date: date.sure, amount: total.sure, vat: vat.sure, merchant: merchant.sure },
    debug: { total: total.candidates, date: date.candidates, rates: vat.rates },
  };
}
