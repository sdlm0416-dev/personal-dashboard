import { check, limits, unpack, zip, tree, all, relations, esc } from './document-package.js';

const value = node => all(node, 't').map(t => t.text).join('');
const indexOf = col => [...col].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
export const column = i => (i >= 26 ? column(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
const paragraphs = node => all(node, 'p').map(value).join('\n');

export function readOffice(data, format) {
  const files = unpack(data);
  const main = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' }[format];
  check(files.get('[Content_Types].xml').includes('/' + main));
  const root = tree(files.get(main));
  if (format === 'docx') {
    const lines = [], tables = [];
    for (const node of all(root, 'body')[0].children) {
      if (node.name === 'tbl') {
        const rows = all(node, 'tr').map(tr => all(tr, 'tc').map(paragraphs));
        tables.push(rows);
        lines.push(rows.map(row => row.join('\t')).join('\n'));
      } else if (node.name === 'p') {
        const style = all(node, 'pStyle')[0]?.attrs['w:val']?.match(/^Heading([1-6])$/i);
        lines.push((style ? '#'.repeat(Number(style[1])) + ' ' : '') + value(node));
      }
    }
    return { text: lines.join('\n'), tables };
  }
  const rel = relations(files, main);
  const load = ref => tree(files.get(rel.get(ref.attrs['r:id'])));
  if (format === 'pptx') {
    const parts = all(root, 'sldId');
    check(parts.length <= limits.pages, 'limit');
    const pages = parts.map(ref => paragraphs(load(ref)));
    return { text: pages.map((page, i) => '第 ' + (i + 1) + ' 頁\n' + page).join('\n\n'), pages };
  }
  const strings = files.has('xl/sharedStrings.xml') ? all(tree(files.get('xl/sharedStrings.xml')), 'si').map(value) : [];
  let cells = 0, chars = 0;
  const sheets = all(root, 'sheet').map(ref => {
    const rows = all(load(ref), 'row').map(row => {
      const values = [];
      for (const cell of all(row, 'c')) {
        const col = cell.attrs.r?.match(/^[A-Z]+/)?.[0];
        const i = col ? indexOf(col) : values.length;
        check(i >= values.length && i < 1024, 'limit');
        const raw = all(cell, 'v')[0]?.text ?? '';
        const text = cell.attrs.t === 's' ? strings[Number(raw)] : cell.attrs.t === 'inlineStr' ? value(cell) : raw;
        check(typeof text === 'string');
        check((chars += text.length) <= limits.chars, 'limit');
        while (values.length < i) values.push('');
        values.push(text);
      }
      check((cells += values.length) <= limits.cells, 'limit');
      return values;
    });
    return { name: ref.attrs.name, rows };
  });
  check(sheets.length && sheets.length <= 32, 'limit');
  return { sheets, text: sheets.map(sheet => '工作表 ' + sheet.name + '\n' + sheet.rows.map(r => r.join('\t')).join('\n')).join('\n\n') };
}

const ns = 'http://schemas.openxmlformats.org/';
const r = ns + 'officeDocument/2006/relationships';
const types = 'application/vnd.openxmlformats-officedocument.';
const rels = links => '<Relationships xmlns="' + ns + 'package/2006/relationships">' +
  links.map(([kind, path], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + r + '/' + kind + '" Target="' + path + '"/>').join('') + '</Relationships>';

export function writeOffice(format, { text, sheets, formula, pages }) {
  const files = {};
  let overrides = '';
  function part(path, type, content, links) {
    if (!Object.keys(files).length) files['_rels/.rels'] = rels([['officeDocument', path]]);
    overrides += '<Override PartName="/' + path + '" ContentType="' + types + type + '+xml"/>';
    files[path] = content;
    if (links) files[path.replace(/([^/]+)$/, '_rels/$1.rels')] = rels(links);
  }
  if (format === 'docx') {
    const w = ns + 'wordprocessingml/2006/main';
    const run = (s, properties = '') => '<w:r>' + (properties ? '<w:rPr>' + properties + '</w:rPr>' : '') +
      '<w:t xml:space="preserve">' + esc(s) + '</w:t></w:r>';
    const inline = s => s.split(/(\\[\\`*_{}\[\]()#+\-.!>|]|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g).map(part => {
      if (/^\\[\\`*_{}\[\]()#+\-.!>|]$/.test(part)) return run(part.slice(1));
      if (/^(?:\*\*[^*\n]+\*\*|__[^_\n]+__)$/.test(part)) return run(part.slice(2, -2), '<w:b/>');
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return run(part.slice(1, -1), '<w:i/>');
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return run(part.slice(1, -1), '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
      const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      return run(link ? link[1] === link[2] ? link[2] : link[1] + ' (' + link[2] + ')' : part);
    }).join('');
    const p = (s, properties = '', literal = false) => '<w:p>' +
      (properties ? '<w:pPr>' + properties + '</w:pPr>' : '') + (literal ? run(s) : inline(s)) + '</w:p>';
    const lines = text.split('\n');
    let content = '', fenced = false, activeList = null;
    const numbering = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/^\s*\\([>#])/, '$1');
      const quoted = /^\s*>/.test(line);
      const plain = quoted ? line.replace(/^\s*(?:>\s*)+/, '') : line;
      if (/^\s*```/.test(plain)) { fenced = !fenced; activeList = null; continue; }
      if (fenced) { content += p(plain, quoted ? '<w:ind w:left="360"/>' : '', true); continue; }
      const h = line.match(/^(#{1,6})\s+(.*)/);
      const item = line.match(/^\s*([-+*]|\d+\.)\s+(.+)$/);
      if (!item) activeList = null;
      if (/^\|.*\|$|\t/.test(lines[i])) {
        content += '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>';
        for (; i < lines.length && /^\|.*\|$|\t/.test(lines[i]); i++) {
          if (/^\|[ |:-]+\|$/.test(lines[i])) continue;
          const cells = lines[i].includes('\t') ? lines[i].split('\t') : lines[i].slice(1, -1).split('|');
          content += '<w:tr>' + cells.map(cell => '<w:tc>' + p(cell) + '</w:tc>').join('') + '</w:tr>';
        }
        i--;
        content += '</w:tbl>';
      } else if (h) content += p(h[2], '<w:pStyle w:val="Heading' + h[1].length + '"/>');
      else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        content += p('', '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="B19775"/></w:pBdr>');
      } else if (/^\s*>/.test(line)) {
        content += p(line.replace(/^\s*(?:>\s*)+/, ''), '<w:ind w:left="360"/>');
      } else {
        if (item) {
          const ordered = /^\d/.test(item[1]);
          const start = ordered ? Number.parseInt(item[1], 10) : 1;
          if (!activeList || activeList.ordered !== ordered || ordered && activeList.next !== start) {
            activeList = { id: numbering.length + 1, ordered, start, next: start };
            numbering.push(activeList);
          }
          content += p(item[2], '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + activeList.id + '"/></w:numPr>');
          activeList.next++;
        }
        else content += p(line);
      }
    }
    part('word/document.xml', 'wordprocessingml.document.main', '<w:document xmlns:w="' + w + '"><w:body>' +
      content + '<w:sectPr/></w:body></w:document>', [['styles', 'styles.xml'], ['numbering', 'numbering.xml']]);
    part('word/numbering.xml', 'wordprocessingml.numbering', '<w:numbering xmlns:w="' + w + '">' +
      [['bullet', '•'], ['decimal', '%1.']].map(([kind, label], i) => '<w:abstractNum w:abstractNumId="' + i +
        '"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="' + kind + '"/><w:lvlText w:val="' + label +
        '"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>').join('') +
      numbering.map(({ id, ordered, start }) => '<w:num w:numId="' + id + '"><w:abstractNumId w:val="' + Number(ordered) +
        '"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="' + start + '"/></w:lvlOverride></w:num>').join('') + '</w:numbering>');
    part('word/styles.xml', 'wordprocessingml.styles', '<w:styles xmlns:w="' + w + '">' +
      Array.from({ length: 6 }, (_, i) => '<w:style w:type="paragraph" w:styleId="Heading' + (i + 1) +
        '"><w:name w:val="heading ' + (i + 1) + '"/><w:pPr><w:outlineLvl w:val="' + i +
        '"/></w:pPr><w:rPr><w:b/><w:color w:val="59402A"/><w:sz w:val="' + (40 - 3 * i) + '"/></w:rPr></w:style>').join('') + '</w:styles>');
  } else if (format === 'xlsx') {
    const x = ns + 'spreadsheetml/2006/main';
    part('xl/workbook.xml', 'spreadsheetml.sheet.main', '<workbook xmlns="' + x + '" xmlns:r="' + r + '"><sheets>' +
      sheets.map(({ name }, i) => '<sheet name="' + esc(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') +
      '</sheets></workbook>', sheets.map((_, i) => ['worksheet', 'worksheets/sheet' + (i + 1) + '.xml']));
    sheets.forEach(({ rows }, s) => {
      const body = rows.map((row, i) => '<row r="' + (i + 1) + '">' + row.map((v, j) => {
        const address = column(j) + (i + 1);
        const sum = !s && formula?.address === address ? '<f>' + formula.expression + '</f>' : '';
        return '<c r="' + address + '"' + (sum || /^-?(0|[1-9]\d*)(\.\d+)?$/.test(v) && v.length <= 15 ?
          '>' + sum + '<v>' + esc(v) + '</v>' : ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is>') + '</c>';
      }).join('') + '</row>').join('');
      part('xl/worksheets/sheet' + (s + 1) + '.xml', 'spreadsheetml.worksheet', '<worksheet xmlns="' + x +
        '"><sheetFormatPr defaultColWidth="20" defaultRowHeight="18"/><sheetData>' + body + '</sheetData></worksheet>');
    });
  } else slides(part, pages);
  files['[Content_Types].xml'] = '<Types xmlns="' + ns + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + overrides + '</Types>';
  return zip(files);
}

function slides(part, pages) {
  const attrs = ' xmlns:p="' + ns + 'presentationml/2006/main" xmlns:a="' + ns + 'drawingml/2006/main" xmlns:r="' + r + '"';
  const group = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
  const end = '</p:spTree></p:cSld>';
  const ids = pages.map((_, i) => '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 2) + '"/>').join('');
  part('ppt/presentation.xml', 'presentationml.presentation.main', '<p:presentation' + attrs +
    '><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>' +
    ids + '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    [['slideMaster', 'slideMasters/slideMaster1.xml'], ...pages.map((_, i) => ['slide', 'slides/slide' + (i + 1) + '.xml'])]);
  part('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster', '<p:sldMaster' + attrs + '>' + group + end +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>',
    [['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']]);
  part('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout', '<p:sldLayout' + attrs + ' type="blank">' + group + end +
    '</p:sldLayout>', [['slideMaster', '../slideMasters/slideMaster1.xml']]);
  const palette = ['17293A','FFFFFF','714A28','FAF6EE','95652E','557C71','A64521','304457','9B8260','637481','205B93','684F79'];
  const colors = 'dk1 lt1 dk2 lt2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink'.split(' ')
    .map((key,i) => '<a:' + key + '><a:srgbClr val="' + palette[i] + '"/></a:' + key + '>').join('');
  const fonts = ['majorFont','minorFont'].map(key => '<a:' + key + '><a:latin typeface="Calibri"/><a:ea typeface="Microsoft JhengHei"/><a:cs typeface="Arial"/></a:' + key + '>').join('');
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  part('ppt/theme/theme1.xml', 'theme', '<a:theme' + attrs + ' name="Guild"><a:themeElements><a:clrScheme name="Guild">' + colors +
    '</a:clrScheme><a:fontScheme name="Guild">' + fonts + '</a:fontScheme><a:fmtScheme name="Guild"><a:fillStyleLst>' +
    fill.repeat(3) + '</a:fillStyleLst><a:lnStyleLst>' + ('<a:ln>' + fill + '</a:ln>').repeat(3) + '</a:lnStyleLst><a:effectStyleLst>' +
    '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) + '</a:effectStyleLst><a:bgFillStyleLst>' + fill.repeat(3) +
    '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>');
  pages.forEach((lines, i) => {
    const boxes = lines.map((line, j) => '<p:sp><p:nvSpPr><p:cNvPr id="' + (j + 2) + '" name="Text ' + j +
      '"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="630000" y="' +
      (j ? 1000000 + j * 520000 : 420000) + '"/><a:ext cx="10900000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
      '<p:txBody><a:bodyPr wrap="none"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-TW" sz="' + (j ? 1900 : 2800) +
      '" b="' + (j ? 0 : 1) + '"><a:solidFill><a:srgbClr val="' + (j ? '17293A' : '714A28') +
      '"/></a:solidFill><a:ea typeface="Microsoft JhengHei"/></a:rPr><a:t>' + esc(line) + '</a:t></a:r></a:p></p:txBody></p:sp>').join('');
    part('ppt/slides/slide' + (i + 1) + '.xml', 'presentationml.slide', '<p:sld' + attrs + '>' + group + boxes + end +
      '</p:sld>', [['slideLayout', '../slideLayouts/slideLayout1.xml']]);
  });
}
