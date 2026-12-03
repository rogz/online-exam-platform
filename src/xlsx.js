// A small Excel (.xlsx) writer for the grade sheet: one worksheet, text / numbers / formulas, merged header cells,
// bold headers and column widths. No library needed: an .xlsx file is a zip of a few XML files.
const zlib = require('zlib');

// ── zip (deflate) ──
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  files.forEach(({ name, data }) => {
    const bin = Buffer.isBuffer(data), raw = bin ? data : Buffer.from(data, 'utf8'), comp = bin ? raw : zlib.deflateRawSync(raw), nm = Buffer.from(name, 'utf8'), crc = crc32(raw);
    const method = bin ? 0 : 8, flags = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0; // stored / deflated; UTF-8 file name
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nm, comp);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nm);
    offset += 30 + nm.length + comp.length;
  });
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ── worksheet ──
const col = (n) => { let s = ''; n += 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }; // 0 → A
const ref = (c, r) => col(c) + r;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** cells: Map "A1" → { v, f, s } (value, formula, style index). */
function sheetXml(cells, merges, widths) {
  const rows = {};
  for (const [r, cell] of cells) { const m = /^([A-Z]+)(\d+)$/.exec(r); (rows[m[2]] = rows[m[2]] || []).push([m[1], cell]); }
  const colNum = (s) => s.split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const body = Object.keys(rows).map(Number).sort((a, b) => a - b).map((r) => '<row r="' + r + '">' +
    rows[r].sort((a, b) => colNum(a[0]) - colNum(b[0])).map(([c, x]) => {
      const at = ' r="' + c + r + '"' + (x.s ? ' s="' + x.s + '"' : '');
      if (x.f) return '<c' + at + (x.str ? ' t="str"' : '') + '><f>' + esc(x.f) + '</f></c>';
      if (typeof x.v === 'number') return '<c' + at + '><v>' + x.v + '</v></c>';
      if (x.v === undefined || x.v === null || x.v === '') return '<c' + at + '/>';
      return '<c' + at + ' t="inlineStr"><is><t xml:space="preserve">' + esc(x.v) + '</t></is></c>';
    }).join('') + '</row>').join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane xSplit="3" ySplit="7" topLeftCell="D8" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
    '<cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols>' +
    '<sheetData>' + body + '</sheetData>' +
    (merges.length ? '<mergeCells count="' + merges.length + '">' + merges.map((m) => '<mergeCell ref="' + m + '"/>').join('') + '</mergeCells>' : '') +
    '</worksheet>';
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>' +
  '<fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF6"/></patternFill></fill></fills>' +
  '<borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders>' +
  '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5">' +
  '<xf/>' + // 0 plain
  '<xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' + // 1 header
  '<xf borderId="1" applyBorder="1"/>' + // 2 cell
  '<xf numFmtId="164" borderId="1" applyNumberFormat="1" applyBorder="1"/>' + // 3 number 0.00
  '<xf fontId="1" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>' + // 4 bold centred
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

/** The grade sheet as an .xlsx, laid out like the class record, with formulas. */
function gradeWorkbook(cls, sheet) {
  const { config: cfg, students, scores } = sheet;
  const cells = new Map(), merges = [];
  const put = (c, r, x) => cells.set(ref(c, r), x);
  const H = 1, B = 4; // styles: header, bold centred
  const first = 8, last = first + Math.max(students.length, 1) - 1;
  ['ASSESSMENT STRATEGIES/TOOLS:', 'COURSE OUTCOMES CODE:', 'INTENDED LEARNING OUTCOMES CODE:', 'ASSESSMENT CODE:'].forEach((t, i) => { put(0, i + 1, { v: t, s: B }); merges.push(ref(0, i + 1) + ':' + ref(2, i + 1)); });
  put(0, 5, { v: (cls.name || '') + (cls.section ? ' — ' + cls.section : ''), s: B }); merges.push('A5:C5');
  put(0, 6, { v: 'No.', s: H }); put(1, 6, { v: 'I.D NUMBER', s: H }); put(2, 6, { v: 'NAME (Number of Items →)', s: H });
  const widths = [5, 13, 30];
  let c = 3;
  const weightedCols = [], itemCols = [];
  cfg.categories.forEach((cat) => {
    const start = c;
    cat.items.forEach((it) => {
      put(c, 2, { v: it.co, s: H }); put(c, 3, { v: it.ilo, s: H }); put(c, 4, { v: it.code, s: H }); put(c, 6, { v: it.max, s: H });
      itemCols.push({ c, it, cat }); widths.push(8);
      students.forEach((s, i) => { const v = (scores[s.id] || {})[it.id]; put(c, first + i, typeof v === 'number' ? { v, s: 2 } : { s: 2 }); });
      c++;
    });
    const tc = c, wc = c + 1;
    put(tc, 2, { v: 'TOTAL', s: H }); merges.push(ref(tc, 2) + ':' + ref(tc, 5));
    put(tc, 6, cat.items.length ? { f: 'SUM(' + ref(start, 6) + ':' + ref(c - 1, 6) + ')', s: H } : { v: 0, s: H });
    put(wc, 2, { v: cat.name.toUpperCase() + ' WEIGHTED POINTS (' + cat.weight + '%)', s: H }); merges.push(ref(wc, 2) + ':' + ref(wc, 5));
    put(wc, 6, { v: cat.weight, s: H });
    put(start, 1, { v: cat.name.toUpperCase(), s: H }); merges.push(ref(start, 1) + ':' + ref(wc, 1));
    students.forEach((s, i) => {
      const r = first + i;
      put(tc, r, cat.items.length ? { f: 'SUM(' + ref(start, r) + ':' + ref(tc - 1, r) + ')', s: 3 } : { v: 0, s: 3 });
      put(wc, r, { f: 'IF(' + ref(tc, 6) + '>0,' + ref(tc, r) + '/' + '$' + col(tc) + '$6*100*' + cat.weight + '/100,0)', s: 3 });
    });
    weightedCols.push(wc); widths.push(9, 13);
    c = wc + 1;
  });
  const totC = c, grC = c + 1, prC = c + 2;
  [['TOTAL WEIGHTED POINTS (100%)', totC], ['EQUIVALENT GRADE', grC], ['PROMOTION EQUIVALENT GRADE', prC]].forEach(([t, cc]) => { put(cc, 1, { v: t, s: H }); merges.push(ref(cc, 1) + ':' + ref(cc, 6)); });
  widths.push(12, 11, 13);
  const scale = cfg.scale.slice().sort((a, b) => b.min - a.min);
  const gradeF = (x) => scale.reduce((acc, s) => acc.replace('§', 'IF(' + x + '>=' + s.min + ',"' + s.grade + '",§)'), '§')
    .replace('§', cfg.incMin > 0 ? 'IF(' + x + '>=' + cfg.incMin + ',"INC","' + cfg.failGrade + '")' : '"' + cfg.failGrade + '"');
  const lowest = scale.length ? scale[scale.length - 1].min : 0;
  students.forEach((s, i) => {
    const r = first + i;
    put(0, r, { v: i + 1, s: 2 }); put(1, r, { v: s.student_no || '', s: 2 }); put(2, r, { v: s.name, s: 2 });
    put(totC, r, { f: weightedCols.length ? weightedCols.map((wc) => ref(wc, r)).join('+') : '0', s: 3 });
    put(grC, r, { f: gradeF(ref(totC, r)), s: 4, str: true });
    put(prC, r, { f: 'IF(' + ref(totC, r) + '>=' + lowest + ',"PASSED",' + (cfg.incMin > 0 ? 'IF(' + ref(totC, r) + '>=' + cfg.incMin + ',"INC","FAILED")' : '"FAILED"') + ')', s: 4, str: true });
  });
  // CQI block
  let r = last + 2;
  const n = Math.max(students.length, 1);
  put(2, r, { v: 'Passing Score:', s: B }); put(2, r + 1, { v: 'No. of Students Passed:', s: B }); put(2, r + 2, { v: '% of Students Passed:', s: B });
  itemCols.forEach(({ c: cc, it }) => {
    put(cc, r, { f: ref(cc, 6) + '*' + cfg.passingPct + '/100', s: 3 });
    put(cc, r + 1, { f: 'COUNTIF(' + ref(cc, first) + ':' + ref(cc, last) + ',">="&' + ref(cc, r) + ')', s: 2 });
    put(cc, r + 2, { f: ref(cc, r + 1) + '/' + n + '*100', s: 3 });
    void it;
  });
  r += 4;
  put(2, r, { v: 'OVER-ALL COURSE OUTCOMES ATTAINMENT (%)', s: B });
  sheet.result.cqi.coAttainment.forEach((co, i) => {
    put(3, r + 1 + i, { v: co.co, s: B });
    const parts = cfg.categories.map((cat) => {
      const cs = itemCols.filter((x) => x.cat.id === cat.id && x.it.co === co.co);
      return cs.length ? { w: cat.weight, f: 'AVERAGE(' + cs.map((x) => ref(x.c, last + 4)).join(',') + ')' } : null;
    }).filter(Boolean);
    const wsum = parts.reduce((a, p) => a + p.w, 0);
    put(4, r + 1 + i, wsum ? { f: '(' + parts.map((p) => p.f + '*' + p.w).join('+') + ')/' + wsum, s: 3 } : { v: 0, s: 3 });
  });
  r += 2 + sheet.result.cqi.coAttainment.length;
  put(2, r, { v: 'GRADE COUNTS', s: B });
  const grades = scale.map((s) => s.grade).concat(cfg.incMin > 0 ? ['INC'] : [], [cfg.failGrade]);
  grades.forEach((g, i) => {
    put(3, r + 1 + i, { v: g, s: B });
    put(4, r + 1 + i, { f: 'COUNTIF(' + ref(grC, first) + ':' + ref(grC, last) + ',"' + g + '")', s: 2 });
    put(5, r + 1 + i, { f: ref(4, r + 1 + i) + '/' + n + '*100', s: 3 });
  });
  const files = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="' + esc(((cls.name || 'Grades') + (cls.section ? ' ' + cls.section : '')).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)) + '" sheetId="1" r:id="rId1"/></sheets><calcPr fullCalcOnLoad="1"/></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: STYLES },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml(cells, merges, widths) },
  ];
  return zip(files);
}

module.exports = { gradeWorkbook, zip, crc32 };
