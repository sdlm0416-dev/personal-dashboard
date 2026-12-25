import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { check, limits, utf8 } from './document-package.js';

export function readPdf(data, directory) {
  const source = data.toString('latin1');
  check(source.startsWith('%PDF-') && /%%EOF\s*$/.test(source));
  check(!/\/(?:Encrypt|JavaScript|JS|OpenAction|Launch|EmbeddedFile|RichMedia|JPXDecode|Type3)\b/.test(source.replace(/\bstream\r?\n[\s\S]*?\bendstream\b/g, '')), 'unsafeFile');
  const file = join(directory, 'source.pdf');
  writeFileSync(file, data, { flag: 'wx' });
  const result = spawnSync('C:/Program Files/Git/ucrt64/bin/pdftotext.exe',
    ['-cfg', 'NUL', '-enc', 'UTF-8', '-eol', 'unix', '-l', String(limits.pages + 1), file, '-'],
    { cwd: directory, windowsHide: true, env: { SystemRoot: 'C:\\Windows' }, timeout: 7000, maxBuffer: 3000000 });
  check(result.error?.code !== 'ENOENT', 'pdfTool');
  check(result.status === 0 && !/error:/i.test(result.stderr.toString()), 'pdfRead');
  const pages = utf8(result.stdout).replace(/\f\s*$/, '').split('\f').map(s => s.trim());
  check(pages.length <= limits.pages, 'limit');
  check(pages.some(Boolean), 'noText');
  return { pages, text: pages.map((page, i) => '第 ' + (i + 1) + ' 頁\n' + page).join('\n\n') };
}

// Use the installed Windows Traditional Chinese font only if editable embedding is allowed.
// Map BMP character codes to the original glyph ids. Never redistribute the font as a separate asset.
function fontMap(font) {
  const u16 = i => font.readUInt16BE(i);
  function table(name) {
    for (let i = 12; i < 12 + 16 * u16(4); i += 16) {
      if (font.toString('ascii', i, i + 4) === name) return font.readUInt32BE(i + 8);
    }
    check(false, 'pdfTool');
  }
  check([0, 8].includes(u16(table('OS/2') + 8)), 'pdfTool');
  const cmap = table('cmap');
  for (let i = cmap + 4; i < cmap + 4 + u16(cmap + 2) * 8; i += 8) {
    const p = cmap + font.readUInt32BE(i + 4);
    if (u16(i) !== 3 || u16(i + 2) !== 1 || u16(p) !== 4) continue;
    const n = u16(p + 6), map = Buffer.alloc(131072);
    for (let j = p + 14; j < p + 14 + n; j += 2) {
      const start = u16(j + n + 2), delta = u16(j + n * 2 + 2), at = j + n * 3 + 2;
      for (let c = start; c <= u16(j); c++) {
        const glyph = u16(at) ? u16(at + u16(at) + 2 * (c - start)) : c;
        if (glyph) map.writeUInt16BE((glyph + delta) & 65535, c * 2);
      }
    }
    return map;
  }
  check(false, 'pdfTool');
}

export function writePdf(lines) {
  const font = readFileSync('C:/Windows/Fonts/kaiu.ttf'), map = fontMap(font);
  const objs = [null, '<< /Type /Catalog /Pages 2 0 R >>', null];
  const stream = (data, extra = '') => {
    const bytes = deflateSync(data);
    return '<< /Length ' + bytes.length + ' /Filter /FlateDecode ' + extra + ' >>\nstream\n' + bytes.toString('latin1') + '\nendstream';
  };
  objs.push('<< /Type /Font /Subtype /Type0 /BaseFont /DFKaiShu-SB-Estd-BF /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /DFKaiShu-SB-Estd-BF /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /CIDToGIDMap 7 0 R /DW 1000 /W [32 126 500] >>',
    '<< /Type /FontDescriptor /FontName /DFKaiShu-SB-Estd-BF /Flags 4 /FontBBox [-250 -250 1200 1100] /Ascent 880 /Descent -120 /CapHeight 720 /ItalicAngle 0 /StemV 80 /FontFile2 8 0 R >>',
    stream('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Guild-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0000> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end'),
    stream(map), stream(font, '/Length1 ' + font.length));
  const kids = [];
  const encode = text => {
    for (const ch of text) check(map.readUInt16BE(ch.charCodeAt(0) * 2), 'glyph');
    return '<' + Buffer.from(text, 'utf16le').swap16().toString('hex') + '> Tj\n';
  };
  for (let i = 0; i < lines.length; i += 34) {
    check(kids.length < limits.pages, 'limit');
    kids.push(objs.length + ' 0 R');
    const body = 'BT /F1 13 Tf 22 TL 48 786 Td\n' + lines.slice(i, i + 34).map(encode).join('T*\n') +
      'ET\nBT /F1 10 Tf 279 30 Td ' + encode(String(kids.length)) + 'ET';
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
      (objs.length + 1) + ' 0 R >>', stream(body));
  }
  objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
  let pdf = '%PDF-1.7\n%âãÏÓ\n', xref = 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
  for (let i = 1; i < objs.length; i++) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += i + ' 0 obj\n' + objs[i] + '\nendobj\n';
  }
  return Buffer.from(pdf + xref + 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n', 'latin1');
}
