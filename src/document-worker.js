import { parentPort, workerData } from 'node:worker_threads';
import { readOffice, writeOffice, column } from './document-office.js';
import { readPdf, writePdf } from './document-pdf.js';
import { check, limits, utf8 } from './document-package.js';

function csv(text) {
  const rows = [];
  let row = [], field = '', quoted = false, ended = false, cells = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; ended = true; }
    } else if (c === ',' || c === '\n' || c === undefined) {
      check(++cells <= limits.cells && row.length < 1024, 'limit');
      row.push(field);
      ended = false;
      field = '';
      if (c !== ',') {
        if (c || row.length > 1 || row[0]) rows.push(row);
        row = [];
      }
    } else {
      check(!ended && (c !== '"' || !field));
      if (c === '"') quoted = true;
      else field += c;
    }
  }
  check(!quoted);
  return rows;
}
function read(format, data, dir) {
  if (format === 'pdf') return readPdf(data, dir);
  if (['docx', 'xlsx', 'pptx'].includes(format)) return readOffice(data, format);
  const text = utf8(data).replace(/\r\n?/g, '\n');
  check(!/^(?:PK\x03\x04|%PDF-)|[\x00-\x08\x0b-\x1f]/.test(text));
  return format === 'csv' ? { text, sheets: [{ name: '資料', rows: csv(text) }] } : { text };
}

function wrap(line, width) {
  const lines = [];
  let s = '', n = 0;
  for (const ch of line.replaceAll('\t', '    ')) {
    const w = ch.codePointAt(0) > 126 ? 2 : 1;
    if (n + w > width) { lines.push(s); s = ''; n = 0; }
    s += ch;
    n += w;
  }
  return [...lines, s];
}
function slides(text) {
  const pages = [];
  for (const section of text.split(/\n(?=#{1,3} )|\n---+\n/)) {
    let page = [];
    for (const line of section.trim().split('\n').filter(Boolean)) {
      for (const chunk of wrap(line.replace(/^#{1,6}\s+/, ''), 26)) {
        if (page.length === 10) { pages.push(page); page = []; }
        page.push(chunk);
      }
    }
    if (page.length) pages.push(page);
  }
  check(pages.length && pages.length <= limits.pages, 'limit');
  return pages;
}
function table(text) {
  const lines = text.trim().split('\n');
  if (lines[0].startsWith('|')) return lines.filter(s => !/^\|[ |:-]+\|$/.test(s)).map(s => s.replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
  if (lines[0].includes(',')) return csv(text);
  return lines.map(s => s.split('\t'));
}
function total(rows, prompt) {
  check(rows.length >= 2, 'sum');
  const header = rows[0], body = rows.slice(1);
  const candidates = header.map((h, i) => i).filter(i => body.every(row => /^-?\d{1,12}(\.\d{1,6})?$/.test(row[i]?.trim())));
  const selected = header.map((_, i) => i).filter(i => header[i].trim() && prompt.includes(header[i].trim()));
  check(selected.length ? selected.length === 1 && candidates.includes(selected[0]) : candidates.length === 1, 'sum');
  const i = selected[0] ?? candidates[0];
  for (const row of body) {
    row[i] = row[i].trim().replace(/^(-?)0+(?=\d)/, '$1');
    check(row[i].length <= 15, 'sum');
  }
  const amount = body.reduce((n, row) => n + BigInt(row[i].trim().replace(/^(-?\d+)(?:\.(\d+))?$/, (_, whole, part = '') => whole + part.padEnd(6, '0'))), 0n);
  check(amount < 9007199254740991n && amount > -9007199254740991n, 'sum');
  const sum = String(Number(amount) / 1000000);
  const last = header.map(() => '');
  if (i > 0) last[0] = '合計';
  last[i] = sum;
  const col = column(i);
  const expression = 'SUM(' + col + '2:' + col + rows.length + ')';
  rows.push(last);
  return { address: col + rows.length, expression, sum };
}
function build({ format, doc, prompt, directory }) {
  let { text, sheets } = doc;
  let formula, pages;
  const sum = /合計|加總|總計|\bsum\b/i.test(prompt);
  if (format === 'xlsx' || format === 'csv' || sum) {
    sheets ??= [{ name: '資料', rows: doc.tables?.[0] ?? table(text) }];
    check(sheets.length === 1 || format === 'xlsx' && !sum, 'manySheets');
    if (sum) formula = total(sheets[0].rows, prompt);
    if (workerData.fromModel) {
      const rows = sheets[0].rows;
      check(rows.length && rows.every(row => row.length === rows[0].length) &&
        rows[0].every(label => label.trim()) && !text.includes('```'));
    }
  }
  if (sheets) text = sheets.map(({ name, rows }) => (sheets.length > 1 ? name + '\n' : '') +
    rows.map(row => row.join('\t')).join('\n')).join('\n\n');
  check(text.trim() && !/[\x00-\x08\x0b-\x1f]/.test(text), 'noText');
  let bytes;
  if (format === 'csv') {
    const safe = s => '"' + (/^\s*[=+@-]/.test(s.normalize('NFKC')) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
    bytes = Buffer.from('\ufeff' + sheets[0].rows.map(row => row.map(safe).join(',')).join('\r\n'));
  } else if (format === 'pdf') bytes = writePdf(text.split('\n').flatMap(line => wrap(line, 74)));
  else if (['xlsx','docx','pptx'].includes(format)) {
    if (format === 'pptx') pages = slides(text);
    bytes = writeOffice(format, { text, sheets, formula, pages });
  } else bytes = Buffer.from(text);
  check(bytes.length <= limits.upload, 'limit');
  const reopened = read(format, bytes, directory);
  check(reopened.text.trim());
  if (format === 'xlsx') check(JSON.stringify(sheets) === JSON.stringify(reopened.sheets));
  if (pages) check(pages.every((lines, i) => lines.join('\n') === reopened.pages[i]));
  if (format === 'pdf') check(reopened.pages.length === Math.ceil(text.split('\n').flatMap(l => wrap(l, 74)).length / 34));
  return { bytes, preview: reopened.text.slice(0, 1500), sum: formula?.sum };
}

try {
  const { format, data, directory } = workerData;
  const result = data ? read(format, Buffer.from(data), directory) : build(workerData);
  if (data) {
    check(result.text?.trim() && (!result.pages || result.pages.some(page => page.trim())), 'noText');
    check(result.text.length <= limits.chars, 'limit');
  }
  parentPort.postMessage({ result });
} catch (error) { parentPort.postMessage({ error: error.code ?? 'document' }); }
