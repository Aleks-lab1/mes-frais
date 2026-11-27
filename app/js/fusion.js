/*
 * Plusieurs lectures du même ticket (images préparées différemment) -> un seul résultat plus sûr.
 * Les erreurs de lecture tombent rarement sur le même chiffre d'une image à l'autre : on rapproche
 * les lectures d'un même nombre (116.85 / 110.85 / 118.85) et on vote chiffre par chiffre.
 * On contrôle aussi la cohérence (TVA comprise = total x taux / (100 + taux)) et l'année habituelle.
 */
import { parseReceipt, LOOKALIKE, lookalikes } from './parser.js';

function diffCount(a, b) {
  if (a.length !== b.length) return Infinity;
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!/\d/.test(a[i]) || !/\d/.test(b[i])) return Infinity;
    n++;
  }
  return n;
}

/**
 * readings : [{ s: '110.85', w: poids, v: n° de lecture }]
 * Regroupe les lectures d'un même nombre (même forme, au plus `maxDiff` chiffres différents)
 * puis vote position par position. Renvoie les groupes triés du plus sûr au moins sûr.
 */
function clusterVote(readings, maxDiff) {
  const sorted = readings.slice().sort((a, b) => b.w - a.w);
  const clusters = [];
  sorted.forEach((r) => {
    const c = clusters.find((k) => diffCount(k.seed, r.s) <= maxDiff);
    if (c) c.items.push(r);
    else clusters.push({ seed: r.s, items: [r] });
  });
  clusters.forEach((c) => {
    const L = c.seed.length;
    let out = '';
    for (let i = 0; i < L; i++) {
      const tally = {};
      c.items.forEach((r) => (tally[r.s[i]] = (tally[r.s[i]] || 0) + r.w));
      let best = c.seed[i];
      let bw = -1;
      Object.keys(tally).forEach((ch) => {
        if (tally[ch] > bw) {
          bw = tally[ch];
          best = ch;
        }
      });
      out += best;
    }
    c.value = out;
    c.weight = c.items.reduce((s, r) => s + r.w, 0);
    c.variants = new Set(c.items.map((r) => r.v)).size;
    c.exact = c.items.filter((r) => r.s === out).reduce((s, r) => s + r.w, 0);
  });
  clusters.sort((a, b) => b.weight - a.weight);
  return clusters;
}

function amountReadings(parsed) {
  const out = [];
  parsed.forEach((p, v) => {
    const cands = (p.debug && p.debug.total) || [];
    cands.forEach((c, idx) => {
      if (!(c.value > 0) || (idx > 0 && c.score < 4)) return;
      // meilleure lecture sans mot "total" reconnu : prise en compte, mais avec peu de poids
      const w = c.score < 4 ? 0.5 + Math.max(0, c.score) / 6 : 1 + c.score / 6 + (idx === 0 ? 2 : 0);
      out.push({ s: c.value.toFixed(2), w, v });
    });
  });
  return out;
}

function vatReadings(parsed) {
  const out = [];
  parsed.forEach((p, v) => {
    if (p.vat > 0) out.push({ s: p.vat.toFixed(2), w: p.sure && p.sure.vat ? 2 : 1, v });
  });
  return out;
}

function dateReadings(parsed, yearHint) {
  const out = [];
  parsed.forEach((p, v) => {
    const cands = (p.debug && p.debug.date) || [];
    cands.forEach((c, idx) => {
      if (!c.iso || c.score < 4) return;
      let w = 1 + Math.max(0, c.score) / 8 + (idx === 0 ? 2 : 0);
      if (yearHint && c.iso.slice(0, 4) === String(yearHint)) w += 1;
      out.push({ s: c.iso.replace(/-/g, ''), w, v });
    });
  });
  return out;
}

function validIso(s) {
  if (!/^\d{8}$/.test(s)) return null;
  const y = +s.slice(0, 4);
  const m = +s.slice(4, 6);
  const d = +s.slice(6, 8);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
}

/** Année lue différente de l'année habituelle d'un seul chiffre "sosie" (2026 au lieu de 2025) : on corrige. */
function fixYear(iso, yearHint, todayIso) {
  if (!iso || !yearHint) return { iso, fixed: false };
  const y = iso.slice(0, 4);
  const h = String(yearHint);
  if (y === h || y.slice(0, 3) !== h.slice(0, 3)) return { iso, fixed: false };
  const a = y[3];
  const b = h[3];
  if (!(LOOKALIKE[a] || '').includes(b) && !(LOOKALIKE[b] || '').includes(a)) return { iso, fixed: false };
  const cand = h + iso.slice(4);
  if (!validIso(cand.replace(/-/g, '')) || (todayIso && cand > todayIso)) return { iso, fixed: false };
  return { iso: cand, fixed: true };
}

/**
 * @param {string[]} texts lectures du même ticket
 * @param {{learned?:object, today?:Date, yearHint?:number}} opts
 */
export function fuseReadings(texts, opts) {
  const o = opts || {};
  const parsed = texts.map((t) => parseReceipt(t, { learned: o.learned, today: o.today }));
  if (parsed.length === 1) return parsed[0];
  // base : la lecture dont le total est le plus sûr (commerçant, devise, paiement, catégorie)
  let base = parsed[0];
  parsed.forEach((p) => {
    if (p.amount && !(base.amount) ) base = p;
  });
  const res = Object.assign({}, base, { sure: Object.assign({}, base.sure), debug: Object.assign({}, base.debug) });

  // TVA d'abord (sert à contrôler le total)
  const vatCl = clusterVote(vatReadings(parsed), 1);
  const vat = vatCl.length ? parseFloat(vatCl[0].value) : null;
  const rates = new Set();
  parsed.forEach((p) => ((p.debug && p.debug.rates) || []).forEach((r) => rates.add(r)));

  // total
  // TVA comprise = total x taux / (100 + taux), arrondie au centime (tolérance : arrondis par article)
  const vatOk = (val) => (vat && rates.size ? Array.from(rates).some((r) => Math.abs((val * r) / (100 + r) - vat) <= 0.03) : false);
  const totCl = clusterVote(amountReadings(parsed), 2);
  totCl.forEach((c) => {
    c.score = c.weight + c.variants * 1.5;
    c.vatOk = vatOk(parseFloat(c.value));
    if (c.vatOk) c.score *= 1.6;
    // désaccord sur le dernier chiffre (52.76 / 52.75, 163.96 / 163.98) : les prix suisses finissent
    // le plus souvent par 0 ou 5 -> on prend le 0 ou le 5 "sosie" du chiffre lu
    const lasts = new Set(c.items.map((r) => r.s[r.s.length - 1]));
    if (lasts.size > 1 && !/[05]$/.test(c.value)) {
      const alt = c.items.find((r) => /[05]$/.test(r.s) && r.s.slice(0, -1) === c.value.slice(0, -1));
      const last = c.value[c.value.length - 1];
      const sosie = ['0', '5'].find((d) => (LOOKALIKE[d] || '').includes(last));
      if (alt) c.value = alt.s;
      else if (sosie) c.value = c.value.slice(0, -1) + sosie;
      c.guessed = true;
    }
  });
  totCl.sort((a, b) => b.score - a.score);
  // un total qui respecte la TVA l'emporte (une coïncidence est très improbable)
  const withVat = totCl.find((c) => c.vatOk);
  if (withVat && withVat !== totCl[0] && withVat.weight >= 1) {
    totCl.splice(totCl.indexOf(withVat), 1);
    totCl.unshift(withVat);
  }
  if (totCl.length) {
    let top = totCl[0];
    // la TVA dit que le total est faux (0 pointé lu 6...) : on cherche la correction "sosie" qui la respecte
    if (vat && rates.size && !top.vatOk) {
      const fixes = lookalikes(top.value.replace('.', ''), 2)
        .map((v) => ({ val: parseInt(v.s, 10) / 100, n: v.n }))
        .filter((v) => vatOk(v.val));
      if (fixes.length) {
        fixes.sort((a, b) => a.n - b.n);
        top = Object.assign({}, top, { value: fixes[0].val.toFixed(2), repaired: true });
      }
    }
    res.amount = parseFloat(top.value);
    const second = totCl[1] ? totCl[1].score : 0;
    res.sure.amount =
      !top.repaired &&
      !top.guessed &&
      (top.vatOk || (top.variants >= Math.min(2, parsed.length) && top.score >= 1.8 * second && top.exact >= top.weight * 0.75));
  }

  // TVA finale : cohérente avec le total retenu, sinon la plus votée
  if (vatCl.length) {
    res.vat = parseFloat(vatCl[0].value);
    res.sure.vat = vatCl[0].variants >= 2;
    if (res.amount && rates.size) {
      const match = vatCl.find((c) => Array.from(rates).some((r) => Math.abs((res.amount * r) / (100 + r) - parseFloat(c.value)) <= 0.03));
      if (match) {
        res.vat = parseFloat(match.value);
        res.sure.vat = true;
      }
    }
  } else if (res.amount && rates.size === 1) {
    const r = Array.from(rates)[0];
    res.vat = Math.round(((res.amount * r) / (100 + r)) * 100) / 100;
    res.sure.vat = false;
  }

  // date
  const now = o.today || new Date();
  const todayIso = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const dateCl = clusterVote(dateReadings(parsed, o.yearHint), 2);
  let dateIso = null;
  let dateSure = false;
  for (const c of dateCl) {
    let iso = validIso(c.value);
    if (!iso) {
      // vote impossible (ex : 31.02) : meilleure lecture brute du groupe
      const r = c.items.find((x) => validIso(x.s));
      iso = r ? validIso(r.s) : null;
    }
    if (!iso || iso > todayIso) continue;
    dateIso = iso;
    dateSure = c.variants >= Math.min(2, parsed.length) && c.exact >= c.weight * 0.5;
    break;
  }
  if (dateIso) {
    const fy = dateSure ? { iso: dateIso, fixed: false } : fixYear(dateIso, o.yearHint, todayIso);
    res.date = fy.iso;
    res.sure.date = dateSure && !fy.fixed;
  } else {
    res.date = null;
    res.sure.date = false;
  }
  res.readings = parsed.length;
  return res;
}
