// Tests du lecteur de tickets : node parser.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { parseReceipt, findAmounts, parseUserAmount, merchantKey } from '../app/js/parser.js';

const today = new Date(2026, 9, 31);
let fails = 0;
let checks = 0;

function eq(name, field, got, exp) {
  checks++;
  const ok = typeof exp === 'number' ? got !== null && Math.abs(got - exp) < 0.005 : got === exp || (field === 'currency' && exp === 'CHF' && got === null);
  if (!ok) {
    fails++;
    console.log(`  ✗ ${name} ${field}: obtenu ${JSON.stringify(got)} attendu ${JSON.stringify(exp)}`);
  }
}

function check(name, text, exp) {
  const r = parseReceipt(text, { today });
  for (const k of Object.keys(exp)) {
    if (k === 'note') continue;
    eq(name, k, r[k], exp[k]);
  }
  return r;
}

// 1) textes OCR réels (tesseract natif sur les photos de test prétraitées)
const fx = JSON.parse(fs.readFileSync('fixtures/manifest.json', 'utf8'));
for (const [file, exp] of Object.entries(fx)) {
  const p = path.join('ocr_prep', file + '.txt');
  if (!fs.existsSync(p)) continue;
  const e = Object.assign({}, exp);
  const r = check(file, fs.readFileSync(p, 'utf8'), e);
  console.log(`${file.padEnd(22)} date=${r.date} montant=${r.amount} tva=${r.vat} ${r.currency} "${r.merchant}" ${r.payment} [${r.category}] sûr=${JSON.stringify(r.sure)}`);
}

// 2) cas écrits à la main (variantes de mise en page et erreurs OCR typiques)
const cases = [
  ['facture swisscom (texte pdf)', `Swisscom (Suisse) SA\nCase postale, 3050 Berne\nEntreprise Exemple Sàrl\nFacture\nN° de facture 702 118 3345\nDate de facture 05.02.2026\nPériode 01.01.2026 - 31.01.2026\nÉchéance 07.03.2026\nPrestation Montant CHF\nAbonnement inOne mobile 65.00\nInternet Business 500 19.90\nOptions et appels 5.00\nTotal hors TVA 83.16\nTVA 8.1% 6.74\nMontant total CHF 89.90\nPayable dans les 30 jours.`,
    { date: '2026-02-05', amount: 89.9, vat: 6.74, merchant: 'Swisscom', currency: 'CHF', category: 'informatique' }],
  ['billet cff', `SBB CFF FFS\nBillet\nGenève -> Lausanne\n2e classe demi-tarif\nPrix CHF 11.50\nTVA 8.1% incl. 0.86\nDate d'achat: 12.01.2026 07:55\nValable jusqu'au 13.01.2026`,
    { date: '2026-01-12', amount: 11.5, vat: 0.86, merchant: 'CFF', category: 'transport' }],
  ['hotel', `HOTEL DU LAC\nQuai du Mont-Blanc 1\n1201 Genève\nFacture N° 2231\nArrivée 10.03.2026  Départ 12.03.2026\n2 nuits chambre simple   280.00\nTaxe de séjour             7.50\nPetit déjeuner            36.00\nTotal CHF                323.50\ndont TVA 3.8%             11.20\nPayé par Mastercard`,
    { date: '2026-03-10', amount: 323.5, vat: 11.2, merchant: 'Hotel du Lac', category: 'hotel', payment: 'Carte' }],
  ['ocr bruité T0TAL', `MIGROS\nM Plainpalais\nPain 2.40\nT0TAL CHF 1 2.40\nTOTAI    12.40\nCarte 12.40\n0l.O3.2O26 10:01`,
    { amount: 12.4, date: '2026-03-01', merchant: 'Migros' }],
  ['montant format suisse 12.-', `Garage du Centre\nLavage voiture\nTotal CHF 25.-\nTWINT 25.-\n15.05.2026`,
    { amount: 25, payment: 'TWINT', date: '2026-05-15', merchant: 'Garage du Centre' }],
  ['milliers avec apostrophe', `Digitec Galaxus AG\nRechnung\nRechnungsdatum: 3. März 2026\nMacBook Air 13\nGesamtbetrag CHF 1'349.00\ninkl. MWST 8.1% 101.07`,
    { amount: 1349, date: '2026-03-03', vat: 101.07, merchant: 'Digitec', category: 'informatique' }],
  ['date en lettres fr', `Boucherie Dupont\nLe 7 février 2026\nEntrecôte 34,80\nTotal 34,80 €\nCB 34,80`,
    { date: '2026-02-07', amount: 34.8, currency: 'EUR', payment: 'Carte' }],
  ['rendu monnaie', `Kiosque de la Gare\n14.06.2026 08:12\nJournal 4.50\nCafé 3.20\nTOTAL 7.70\nEspèces 20.00\nRendu 12.30`,
    { amount: 7.7, payment: 'Espèces', date: '2026-06-14' }],
  ['sans mot total', `Pressing Express\n02.04.2026\nChemise x3   15.00\nPantalon      9.00\n24.00\nVISA 24.00`,
    { amount: 24, date: '2026-04-02', payment: 'Carte' }],
  ['facture avec échéance avant date', `Entreprise Martin SA\nÉchéance: 30.04.2026\nDate: 31.03.2026\nTravaux de peinture 1'200.00\nTVA 8.1% 97.20\nTotal TTC CHF 1'297.20`,
    { date: '2026-03-31', amount: 1297.2, vat: 97.2 }],
  ['date future = échéance', `Plombier Sàrl\nFacture du 20.10.2026\nPayable jusqu'au 19.11.2026\nTotal CHF 450.00`,
    { date: '2026-10-20', amount: 450 }],
  ['iso + usd', `Amazon.com\nOrder date 2026-08-14\nGrand Total: $59.99\nVisa ending 1234`, { date: '2026-08-14', amount: 59.99, currency: 'USD', merchant: 'Amazon' }],
  ['parking ticket', `PARKING DU MONT-BLANC\nHorodateur 12\nDurée 2h00\nMontant 6.00\n12/09/2026 16:31`, { amount: 6, date: '2026-09-12', category: 'parking', merchant: 'Parking du Mont-Blanc' }],
  ['ticket allemand mwst tableau', `Restaurant Zum Hirschen\nDatum 21.09.2026\nTotal CHF 88.00\nMWST  Satz   Netto   MWST   Brutto\nA     8.1%   81.41   6.59   88.00`, { amount: 88, vat: 6.59, date: '2026-09-21' }],
];
for (const [name, text, exp] of cases) {
  const r = check(name, text, exp);
  console.log(`${name.padEnd(32)} date=${r.date} montant=${r.amount} tva=${r.vat} ${r.currency} "${r.merchant}" ${r.payment} [${r.category}]`);
}

// 3) petites fonctions
const amt = (s) => findAmounts(s).map((a) => a.value);
eq('findAmounts', 'date ignorée', JSON.stringify(amt('17.02.2026 14:32 Caisse 3')), '[]');
eq('findAmounts', 'CHE ignoré', JSON.stringify(amt('CHE-116.320.524 MWST')), '[]');
eq('findAmounts', 'pourcentage ignoré', JSON.stringify(amt('TVA 8.10 % 3.86')), '[3.86]');
eq('findAmounts', 'milliers', JSON.stringify(amt("Total 1'245.60 et 1 245,60")), '[1245.6,1245.6]');
eq('parseUserAmount', '1', parseUserAmount("1'234,50"), 1234.5);
eq('parseUserAmount', '2', parseUserAmount('12.-'), 12);
eq('parseUserAmount', '3', parseUserAmount('1.234,5'), 1234.5);
eq('parseUserAmount', '4', parseUserAmount('abc'), null);
eq('merchantKey', '1', merchantKey('Migros Genève Plainpalais'), 'migros geneve');
eq('merchantKey', '2', merchantKey('Swisscom (Suisse) SA'), 'swisscom suisse');
eq('merchantKey', '3', merchantKey('Restaurant du Lac'), 'restaurant lac');

console.log(`\n${checks - fails}/${checks} vérifications OK`);
process.exit(fails ? 1 : 0);
