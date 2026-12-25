import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { posix } from 'node:path';

export const limits = Object.freeze({ upload: 10 * 1024 ** 2, expanded: 32 * 1024 ** 2,
  pages: 150, cells: 50000, chars: 500000, timeout: 15000, excerpt: 3000 });
export function check(ok, code = 'document') {
  if (!ok) throw Object.assign(new Error(code), { code });
}
export const utf8 = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// Only in-memory ZIP32, no filesystem paths or executable content. Check bounds before inflation.
export function unpack(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('504b0506', 'hex'));
  check(end >= 22 && bytes.readUInt32LE(0) === 0x04034b50 && bytes.readUInt32LE(end + 4) === 0);
  let offset = bytes.readUInt32LE(end + 16), total = 0;
  const count = bytes.readUInt16LE(end + 10), files = new Map();
  check(count <= 1024 && offset + bytes.readUInt32LE(end + 12) === end);
  for (let i = 0; i < count; i++) {
    check(offset < end && bytes.readUInt32LE(offset) === 0x02014b50);
    const method = bytes.readUInt16LE(offset + 10), size = bytes.readUInt32LE(offset + 24);
    const length = bytes.readUInt32LE(offset + 20), p = bytes.readUInt32LE(offset + 42);
    const n = bytes.readUInt16LE(offset + 28);
    const name = utf8(bytes.subarray(offset + 46, offset + 46 + n));
    check(n <= 512 && !files.has(name) && !/\\|\.\.|^\/|:|\0/.test(name));
    check(!/vbaProject|activeX|embeddings\/|externalLinks\/|\.bin$|connections\.xml|macrosheets/i.test(name), 'unsafeFile');
    check([0, 8].includes(method) && !(bytes.readUInt16LE(offset + 8) & 1) &&
      bytes.readUInt32LE(p) === 0x04034b50 && bytes.readUInt16LE(p + 8) === method &&
      bytes.readUInt16LE(p + 26) === n && utf8(bytes.subarray(p + 30, p + 30 + n)) === name);
    const start = p + 30 + n + bytes.readUInt16LE(p + 28);
    total += size;
    check(total <= limits.expanded && start + length <= end && (method || size === length), 'limit');
    const chunk = bytes.subarray(start, start + length);
    const data = method ? inflateRawSync(chunk, { maxOutputLength: size || 1 }) : chunk;
    check(data.length === size && crc32(data) === bytes.readUInt32LE(offset + 16));
    if (/\.(xml|rels)$/i.test(name)) {
      const xml = utf8(data);
      check(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|\0|macroEnabled|vbaProject|TargetMode\s*=\s*['"]External|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE/i.test(xml), 'unsafeFile');
      files.set(name, xml);
    }
    offset += 46 + n + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  check(offset === end && files.has('[Content_Types].xml') && files.has('_rels/.rels'));
  return files;
}

export function zip(files) {
  const chunks = [], index = [];
  let pos = 0, size = 0;
  for (const [path, xml] of Object.entries(files)) {
    const name = Buffer.from(path), bytes = Buffer.from(xml), compressed = deflateRawSync(bytes);
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(pos, 42);
    chunks.push(header, name, compressed);
    index.push(entry, name);
    pos += header.length + name.length + compressed.length;
    size += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(index.length / 2, 8);
  end.writeUInt16LE(index.length / 2, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(pos, 16);
  return Buffer.concat([...chunks, ...index, end]);
}

const entities = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const decode = text => text.replace(/&(lt|gt|amp|quot|apos|#x[\da-fA-F]+|#\d+);/g, (_, id) =>
  entities[id] ?? String.fromCodePoint(Number(id.slice(1).replace(/^x/, '0x'))));

// Restricted OOXML reader. No DTD, processing instructions, external resolution, or formula evaluation.
export function tree(xml) {
  check(typeof xml === 'string');
  const root = { children: [] }, stack = [root];
  let count = 0, offset = 0;
  for (const match of xml.matchAll(/<\?xml\s[^>]*\?>|<!--[\s\S]*?-->|<\/?[\w.:-]+(?:\s[^<>]*?)?\/?>|[^<]+/g)) {
    const token = match[0], current = stack.at(-1);
    check(match.index === offset && stack.length < 100 && ++count < 500000, 'limit');
    offset += token.length;
    if (token.startsWith('<?') || token.startsWith('<!--')) continue;
    if (token.startsWith('</')) {
      check(stack.length > 1 && stack.pop().tag === token.slice(2, -1).trim());
    } else if (token.startsWith('<')) {
      const tag = token.match(/^<([\w.:-]+)/)[1];
      const attrs = Object.create(null);
      for (const [, key,, value] of token.matchAll(/([\w.:-]+)\s*=\s*(["'])(.*?)\2/g)) attrs[key] = decode(value);
      const node = { tag, name: tag.split(':').at(-1), attrs, children: [], text: '' };
      current.children.push(node);
      if (!token.endsWith('/>')) stack.push(node);
    } else if (current !== root) current.text += decode(token);
  }
  check(stack.length === 1 && root.children.length === 1 && offset === xml.length);
  return root.children[0];
}
export function all(node, name, out = []) {
  if (node.name === name) out.push(node);
  else for (const child of node.children) all(child, name, out);
  return out;
}
export function relations(files, path) {
  const dir = posix.dirname(path);
  return new Map(all(tree(files.get(posix.join(dir, '_rels', posix.basename(path) + '.rels'))), 'Relationship')
    .map(({ attrs }) => {
      check(!/[:\\]/.test(attrs.Target) && attrs.TargetMode !== 'External', 'unsafeFile');
      return [attrs.Id, posix.resolve('/', dir, attrs.Target).slice(1)];
    }));
}
