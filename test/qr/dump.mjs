import { qrMatrix } from '../../app/js/qr.js';
const texts = JSON.parse(process.argv[2]);
console.log(JSON.stringify(texts.map(t => qrMatrix(t).map(r => r.map(v => v ? 1 : 0).join('')))));
