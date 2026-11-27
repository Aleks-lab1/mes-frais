/*
 * Petit générateur de fichiers Excel (.xlsx) avec mise en forme, formules, liens et réglages d'impression.
 * Format Office Open XML, compressé avec JSZip.
 */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // caractères de contrôle interdits en XML
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function colName(n) {
  let s = '';
  n += 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function ref(row, col) {
  return colName(col) + (row + 1);
}

/** "2026-02-17" -> numéro de série Excel */
export function excelDate(iso) {
  const [y, m, d] = iso.split('-').map((x) => parseInt(x, 10));
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
}

class Sheet {
  constructor(wb, name) {
    this.wb = wb;
    this.name = name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    this.rows = new Map(); // row -> Map(col -> cell)
    this.heights = new Map();
    this.cols = [];
    this.merges = [];
    this.links = [];
    this.freezeRow = 0;
    this.autoFilter = null;
    this.print = null;
  }

  /** value: string | number | {date:'YYYY-MM-DD'} | {f:'FORMULE', v:valeurEnCache} | {text, link} */
  set(row, col, value, style) {
    if (!this.rows.has(row)) this.rows.set(row, new Map());
    this.rows.get(row).set(col, { value, style: style || 0 });
    if (value && typeof value === 'object' && value.link) this.links.push({ row, col, target: value.link });
  }

  height(row, h) {
    this.heights.set(row, h);
  }

  width(col, w) {
    this.cols[col] = w;
  }

  merge(r0, c0, r1, c1) {
    this.merges.push(ref(r0, c0) + ':' + ref(r1, c1));
  }

  quotedName() {
    return "'" + this.name.replace(/'/g, "''") + "'";
  }

  toXml(index) {
    const wb = this.wb;
    let maxR = 0;
    let maxC = 0;
    this.rows.forEach((cols, r) => {
      if (r > maxR) maxR = r;
      cols.forEach((_, c) => {
        if (c > maxC) maxC = c;
      });
    });
    const out = [];
    out.push(XML_HEAD + '<worksheet xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '">');
    out.push('<sheetPr>' + (this.print && this.print.fitToWidth ? '<pageSetUpPr fitToPage="1"/>' : '') + '</sheetPr>');
    out.push('<dimension ref="A1:' + ref(maxR, maxC) + '"/>');
    out.push('<sheetViews><sheetView workbookViewId="0"' + (index === 0 ? ' tabSelected="1"' : '') + '>');
    if (this.freezeRow) {
      const tl = ref(this.freezeRow, 0);
      out.push('<pane ySplit="' + this.freezeRow + '" topLeftCell="' + tl + '" activePane="bottomLeft" state="frozen"/>');
      out.push('<selection pane="bottomLeft" activeCell="' + tl + '" sqref="' + tl + '"/>');
    }
    out.push('</sheetView></sheetViews>');
    out.push('<sheetFormatPr defaultRowHeight="15"/>');
    if (this.cols.length) {
      out.push('<cols>');
      this.cols.forEach((w, c) => {
        if (w) out.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + w + '" customWidth="1"/>');
      });
      out.push('</cols>');
    }
    out.push('<sheetData>');
    const rowIdx = Array.from(this.rows.keys()).sort((a, b) => a - b);
    for (const r of rowIdx) {
      const cols = this.rows.get(r);
      const h = this.heights.get(r);
      out.push('<row r="' + (r + 1) + '"' + (h ? ' ht="' + h + '" customHeight="1"' : '') + '>');
      const colIdx = Array.from(cols.keys()).sort((a, b) => a - b);
      for (const c of colIdx) {
        const { value, style } = cols.get(c);
        const a = ref(r, c);
        const s = style ? ' s="' + style + '"' : '';
        if (value === null || value === undefined || value === '') {
          out.push('<c r="' + a + '"' + s + '/>');
        } else if (typeof value === 'number') {
          out.push('<c r="' + a + '"' + s + '><v>' + (isFinite(value) ? value : 0) + '</v></c>');
        } else if (typeof value === 'string') {
          out.push('<c r="' + a + '"' + s + ' t="s"><v>' + wb.sharedString(value) + '</v></c>');
        } else if (value.date) {
          out.push('<c r="' + a + '"' + s + '><v>' + excelDate(value.date) + '</v></c>');
        } else if (value.f) {
          const v = value.v;
          if (typeof v === 'string') out.push('<c r="' + a + '"' + s + ' t="str"><f>' + esc(value.f) + '</f><v>' + esc(v) + '</v></c>');
          else out.push('<c r="' + a + '"' + s + '><f>' + esc(value.f) + '</f>' + (typeof v === 'number' ? '<v>' + v + '</v>' : '') + '</c>');
        } else if (value.link !== undefined) {
          out.push('<c r="' + a + '"' + s + ' t="s"><v>' + wb.sharedString(value.text || value.link) + '</v></c>');
        }
      }
      out.push('</row>');
    }
    out.push('</sheetData>');
    if (this.autoFilter) out.push('<autoFilter ref="' + this.autoFilter + '"/>');
    if (this.merges.length) {
      out.push('<mergeCells count="' + this.merges.length + '">');
      this.merges.forEach((m) => out.push('<mergeCell ref="' + m + '"/>'));
      out.push('</mergeCells>');
    }
    if (this.links.length) {
      out.push('<hyperlinks>');
      this.links.forEach((l, i) => out.push('<hyperlink ref="' + ref(l.row, l.col) + '" r:id="rId' + (i + 1) + '"/>'));
      out.push('</hyperlinks>');
    }
    if (this.print) out.push('<printOptions horizontalCentered="1"/>');
    out.push('<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/>');
    if (this.print) {
      out.push(
        '<pageSetup paperSize="9" orientation="' +
          (this.print.landscape ? 'landscape' : 'portrait') +
          '"' +
          (this.print.fitToWidth ? ' fitToWidth="1" fitToHeight="0"' : '') +
          '/>'
      );
      out.push('<headerFooter><oddFooter>' + esc('&L' + (this.print.footer || '') + '&RPage &P / &N') + '</oddFooter></headerFooter>');
    }
    out.push('</worksheet>');
    return out.join('');
  }

  relsXml() {
    if (!this.links.length) return null;
    const rels = this.links
      .map(
        (l, i) =>
          '<Relationship Id="rId' +
          (i + 1) +
          '" Type="' +
          NS_REL +
          '/hyperlink" Target="' +
          esc(encodeURI(l.target)) +
          '" TargetMode="External"/>'
      )
      .join('');
    return XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + '</Relationships>';
  }
}

export class Workbook {
  constructor() {
    this.sheets = [];
    this.strings = [];
    this.stringIndex = new Map();
    this.fonts = ['<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    this.numFmts = [];
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    this.styleCache = new Map();
    this.title = '';
    this.creator = 'Mes Frais';
  }

  addSheet(name) {
    const s = new Sheet(this, name);
    this.sheets.push(s);
    return s;
  }

  sharedString(s) {
    s = String(s);
    if (!this.stringIndex.has(s)) {
      this.stringIndex.set(s, this.strings.length);
      this.strings.push(s);
    }
    return this.stringIndex.get(s);
  }

  _index(list, xml) {
    let i = list.indexOf(xml);
    if (i === -1) {
      list.push(xml);
      i = list.length - 1;
    }
    return i;
  }

  /**
   * Crée (ou réutilise) un style de cellule.
   * opts: { bold, italic, underline, size, color:'RRGGBB', fill:'RRGGBB', border:'thin'|'none', borderColor, topBorder:'medium'|'double',
   *         numFmt: id(number) | 'dd.mm.yyyy', h:'left'|'center'|'right', v:'center'|'top', wrap }
   */
  style(opts) {
    const key = JSON.stringify(opts || {});
    if (this.styleCache.has(key)) return this.styleCache.get(key);
    const o = opts || {};
    const font =
      '<font>' +
      (o.bold ? '<b/>' : '') +
      (o.italic ? '<i/>' : '') +
      (o.underline ? '<u/>' : '') +
      '<sz val="' +
      (o.size || 11) +
      '"/>' +
      (o.color ? '<color rgb="FF' + o.color + '"/>' : '<color theme="1"/>') +
      '<name val="Calibri"/><family val="2"/>' +
      (o.color ? '' : '<scheme val="minor"/>') +
      '</font>';
    const fontId = this._index(this.fonts, font);
    let fillId = 0;
    if (o.fill) fillId = this._index(this.fills, '<fill><patternFill patternType="solid"><fgColor rgb="FF' + o.fill + '"/><bgColor indexed="64"/></patternFill></fill>');
    let borderId = 0;
    if (o.border === 'thin' || o.topBorder) {
      const c = '<color rgb="FF' + (o.borderColor || 'C9D1DB') + '"/>';
      const side = (name, st) => (st ? '<' + name + ' style="' + st + '">' + c + '</' + name + '>' : '<' + name + '/>');
      const thin = o.border === 'thin' ? 'thin' : null;
      const b =
        '<border>' + side('left', thin) + side('right', thin) + side('top', o.topBorder || thin) + side('bottom', thin) + '<diagonal/></border>';
      borderId = this._index(this.borders, b);
    }
    let numFmtId = 0;
    if (typeof o.numFmt === 'number') numFmtId = o.numFmt;
    else if (typeof o.numFmt === 'string') {
      let f = this.numFmts.find((x) => x.code === o.numFmt);
      if (!f) {
        f = { id: 164 + this.numFmts.length, code: o.numFmt };
        this.numFmts.push(f);
      }
      numFmtId = f.id;
    }
    const align =
      o.h || o.v || o.wrap
        ? '<alignment' + (o.h ? ' horizontal="' + o.h + '"' : '') + ' vertical="' + (o.v || 'center') + '"' + (o.wrap ? ' wrapText="1"' : '') + '/>'
        : '';
    const xf =
      '<xf numFmtId="' +
      numFmtId +
      '" fontId="' +
      fontId +
      '" fillId="' +
      fillId +
      '" borderId="' +
      borderId +
      '" xfId="0"' +
      (numFmtId ? ' applyNumberFormat="1"' : '') +
      (fontId ? ' applyFont="1"' : '') +
      (fillId ? ' applyFill="1"' : '') +
      (borderId ? ' applyBorder="1"' : '') +
      (align ? ' applyAlignment="1">' + align + '</xf>' : '/>');
    const id = this._index(this.xfs, xf);
    this.styleCache.set(key, id);
    return id;
  }

  stylesXml() {
    const nf = this.numFmts.length
      ? '<numFmts count="' + this.numFmts.length + '">' + this.numFmts.map((f) => '<numFmt numFmtId="' + f.id + '" formatCode="' + esc(f.code) + '"/>').join('') + '</numFmts>'
      : '';
    return (
      XML_HEAD +
      '<styleSheet xmlns="' +
      NS_MAIN +
      '">' +
      nf +
      '<fonts count="' +
      this.fonts.length +
      '">' +
      this.fonts.join('') +
      '</fonts>' +
      '<fills count="' +
      this.fills.length +
      '">' +
      this.fills.join('') +
      '</fills>' +
      '<borders count="' +
      this.borders.length +
      '">' +
      this.borders.join('') +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="' +
      this.xfs.length +
      '">' +
      this.xfs.join('') +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>' +
      '</styleSheet>'
    );
  }

  /** @returns {Promise<Blob>} */
  async toBlob(JSZip) {
    const zip = new JSZip();
    const n = this.sheets.length;
    // les feuilles d'abord : elles remplissent la table des textes
    const sheetXml = this.sheets.map((s, i) => s.toXml(i));
    let ct =
      XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
    for (let i = 0; i < n; i++)
      ct += '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    ct +=
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>';
    zip.file('[Content_Types].xml', ct);
    zip.file(
      '_rels/.rels',
      XML_HEAD +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="' +
        NS_REL +
        '/officeDocument" Target="xl/workbook.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '<Relationship Id="rId3" Type="' +
        NS_REL +
        '/extended-properties" Target="docProps/app.xml"/>' +
        '</Relationships>'
    );
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    zip.file(
      'docProps/core.xml',
      XML_HEAD +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        '<dc:title>' +
        esc(this.title) +
        '</dc:title><dc:creator>' +
        esc(this.creator) +
        '</dc:creator><cp:lastModifiedBy>' +
        esc(this.creator) +
        '</cp:lastModifiedBy>' +
        '<dcterms:created xsi:type="dcterms:W3CDTF">' +
        now +
        '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' +
        now +
        '</dcterms:modified></cp:coreProperties>'
    );
    zip.file(
      'docProps/app.xml',
      XML_HEAD +
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Mes Frais</Application></Properties>'
    );
    let wbXml =
      XML_HEAD +
      '<workbook xmlns="' +
      NS_MAIN +
      '" xmlns:r="' +
      NS_REL +
      '"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" activeTab="0"/></bookViews><sheets>';
    this.sheets.forEach((s, i) => (wbXml += '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'));
    wbXml += '</sheets>';
    const names = [];
    this.sheets.forEach((s, i) => {
      if (s.autoFilter) {
        const [a, b] = s.autoFilter.split(':');
        const abs = (x) => x.replace(/([A-Z]+)(\d+)/, '$$$1$$$2');
        names.push('<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">' + esc(s.quotedName()) + '!' + abs(a) + ':' + abs(b) + '</definedName>');
      }
      if (s.print && s.print.titleRow !== undefined) {
        const r = s.print.titleRow + 1;
        names.push('<definedName name="_xlnm.Print_Titles" localSheetId="' + i + '">' + esc(s.quotedName()) + '!$' + r + ':$' + r + '</definedName>');
      }
    });
    if (names.length) wbXml += '<definedNames>' + names.join('') + '</definedNames>';
    wbXml += '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';
    zip.file('xl/workbook.xml', wbXml);
    let wbRels = XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
    for (let i = 0; i < n; i++) wbRels += '<Relationship Id="rId' + (i + 1) + '" Type="' + NS_REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
    wbRels +=
      '<Relationship Id="rId' +
      (n + 1) +
      '" Type="' +
      NS_REL +
      '/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId' +
      (n + 2) +
      '" Type="' +
      NS_REL +
      '/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
    zip.file('xl/_rels/workbook.xml.rels', wbRels);
    sheetXml.forEach((x, i) => {
      zip.file('xl/worksheets/sheet' + (i + 1) + '.xml', x);
      const rels = this.sheets[i].relsXml();
      if (rels) zip.file('xl/worksheets/_rels/sheet' + (i + 1) + '.xml.rels', rels);
    });
    zip.file('xl/styles.xml', this.stylesXml());
    zip.file(
      'xl/sharedStrings.xml',
      XML_HEAD +
        '<sst xmlns="' +
        NS_MAIN +
        '" count="' +
        this.strings.length +
        '" uniqueCount="' +
        this.strings.length +
        '">' +
        this.strings.map((s) => '<si><t xml:space="preserve">' + esc(s) + '</t></si>').join('') +
        '</sst>'
    );
    return zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }
}
