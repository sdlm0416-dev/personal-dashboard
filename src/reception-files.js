import { Worker } from 'node:worker_threads';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { InputError, isRecordId, requireValid } from './validation.js';
import { deskDigest } from './reception-desk.js';
import { limits } from './document-package.js';

const office = 'application/vnd.openxmlformats-officedocument.';
export const media = Object.freeze({ txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', pdf: 'application/pdf',
  docx: office + 'wordprocessingml.document', xlsx: office + 'spreadsheetml.sheet', pptx: office + 'presentationml.presentation' });
export const fileErrors = {
  limit: '文件超出大小、頁數、儲存格或處理時間上限，請先分割。',
  document: '檔案損壞、格式不符或內容無法安全處理。請另存為標準文件或 UTF-8 文字。',
  noText: '未取得可讀文字，掃描檔請先轉為文字層 PDF 或 TXT。',
  unsafeFile: '不接受加密、巨集、外部參照或特殊嵌入物件。請先另存純文字版本。',
  pdfTool: '缺少受支援的 Windows 字型或 Git for Windows 的 pdftotext。',
  pdfRead: 'PDF 無法讀取，請解除加密或重新匯出含文字層的 PDF。',
  glyph: 'PDF 字型缺少部分字元，請改用 DOCX 或移除特殊符號。',
  sum: '請提供含表頭及明確數值欄的表格，並指定要合計的欄名。',
  manySheets: '多工作表請先選取單一工作表另存，或輸出 XLSX。',
  expired: '附件已失效，請重新選取檔案。',
  previous: '此對話沒有可直接匯出的同平台回答。請切回原模型或貼上內容。'
};
function error(code) {
  if (!Object.hasOwn(fileErrors, code)) code = 'document';
  return Object.assign(new InputError(fileErrors[code]), { code });
}
export async function processFile(input, signal) {
  signal?.throwIfAborted();
  const directory = mkdtempSync(join(tmpdir(), 'guild-doc-'));
  let worker, timer, abort;
  try {
    worker = new Worker(new URL('./document-worker.js', import.meta.url), {
      workerData: { ...input, directory }, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 160 }
    });
    return await new Promise((resolve, reject) => {
      abort = () => reject(error('expired'));
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(error('limit')), limits.timeout);
      worker.once('error', () => reject(error('document')));
      worker.once('exit', () => reject(error('document')));
      worker.once('message', msg => msg.error ? reject(error(msg.error)) : resolve(msg.result));
    });
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
    await worker?.terminate();
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

const owner = (thread, access) => {
  requireValid(isRecordId(thread) && isRecordId(access), '缺少分頁存取許可。');
  return deskDigest([thread, access]);
};

function pageNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const parts = value.replaceAll('兩', '二').match(/^(?:一百[零〇]?)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九]?)$/);
  if (!parts) return NaN;
  const digit = s => '〇一二三四五六七八九'.indexOf(s);
  return (value.startsWith('一百') ? 100 : 0) + (parts[1] === undefined ? 0 : (digit(parts[1]) || 1) * 10) + digit(parts[2]);
}

// A page constraint must never silently expand to the entire document.
function excerptScope({ text, pages }, objective) {
  const instruction = objective.normalize('NFKC').replace(/\s+/g, '');
  if (!pages || !/頁|投影片|pages?\d/i.test(instruction)) return { range: text, label: '擷取文字' };
  const selection = instruction.match(/(?:第|pages?)([\d一二兩三四五六七八九十百零〇]+)(?:頁?(?:至|到|[-~–—])第?([\d一二兩三四五六七八九十百零〇]+))?(?:頁|張投影片)?/i);
  const rest = selection && instruction.replace(selection[0], '');
  requireValid(selection && !/頁|投影片|pages?\d|第[\d一二三四五六七八九十]|^[、,~-]\d/i.test(rest),
    '請明確指定頁碼，例如「第 2 頁」或「第 2 至 3 頁」。');
  const start = pageNumber(selection[1]), end = pageNumber(selection[2] ?? selection[1]);
  requireValid(start >= 1 && end >= start && end <= pages.length, '指定頁面不存在。');
  return { range: pages.slice(start - 1, end).join('\n\n'), label: '第 ' + start + (end === start ? '' : ' 至 ' + end) + ' 頁' };
}

export function receptionFiles(db, clock) {
  const pending = new Map(), claimed = new Map();
  const now = () => clock().getTime();
  let loading = false, closed = false;
  db.exec('CREATE TABLE IF NOT EXISTS desk_files (id TEXT PRIMARY KEY, run TEXT, owner TEXT, expires INTEGER, format TEXT, preview TEXT, bytes BLOB)');
  const purge = db.prepare('DELETE FROM desk_files WHERE expires <= ?');
  const sweep = () => {
    for (const [id, file] of pending) if (file.expires <= now()) pending.delete(id);
    purge.run(now());
  };
  sweep();
  const timer = setInterval(sweep, 60000).unref();
  function lookup(id, auth) {
    const file = pending.get(id);
    if (!file || file.owner !== auth || file.expires <= now()) throw error('expired');
    return file;
  }
  return {
    async upload(request, thread) {
      const auth = owner(thread, request.headers['x-desk-access']);
      let name;
      try { name = decodeURIComponent(request.headers['x-file-name'] ?? ''); } catch { throw error('document'); }
      const format = name.split('.').at(-1).toLowerCase();
      const type = (request.headers['content-type'] ?? '').split(';')[0].toLowerCase();
      requireValid(/^[^/\\:\x00-\x1f]{1,150}\.[a-z0-9]+$/i.test(name) && Object.hasOwn(media, format) &&
        (type === media[format] || type === 'application/octet-stream' || format === 'md' && ['text/plain','text/x-markdown'].includes(type)
          || format === 'csv' && ['text/plain','application/vnd.ms-excel'].includes(type)), '附件名稱、類型或副檔名不符。');
      sweep();
      requireValid(!loading && pending.size + claimed.size < 12, '附件暫存區忙碌，請稍後重試。');
      if (Number(request.headers['content-length']) > limits.upload) throw new InputError(fileErrors.limit, 413);
      loading = true;
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          if ((size += chunk.length) > limits.upload) throw new InputError(fileErrors.limit, 413);
          chunks.push(chunk);
        }
        requireValid(size > 0 && request.complete, '未收到完整附件。');
        const doc = await processFile({ data: Buffer.concat(chunks), format });
        requireValid(!closed, '服務已停止。');
        const expires = now() + 1800000, id = randomUUID();
        pending.set(id, { owner: auth, doc, expires });
        return { id, name, size, format, expires };
      } finally { loading = false; }
    },
    extract(id, thread, access, discard) {
      const file = lookup(id, owner(thread, access));
      if (discard) pending.delete(id);
      return discard ? '' : file.doc.text;
    },
    authorize(input, desk, run) {
      if (!input.attachmentIds) return;
      const id = input.attachmentIds[0], auth = owner(input.thread, input.access), file = lookup(id, auth);
      let excerpt;
      if (desk.tool !== 'local') {
        const { range, label } = excerptScope(file.doc, input.objective);
        requireValid(range?.trim(), '指定頁面不存在或沒有文字。');
        excerpt = range.slice(0, limits.excerpt);
        const digest = deskDigest([desk, input.requestId, id, auth, excerpt]);
        if (!input.consentId) {
          file.consent = { id: randomUUID(), digest, expires: now() + 300000 };
          const platform = { gemini: 'Google', groq: 'Groq', openrouter: 'OpenRouter', nvidia: 'NVIDIA NIM' }[desk.provider];
          return { needsFileConsent: true, consentId: file.consent.id, label: desk.label.startsWith(platform + ' · ') ? desk.label : platform + ' · ' + desk.label, excerpt,
            range: label + '前 ' + excerpt.length + ' 字／共 ' + range.length + ' 字' };
        }
        requireValid(file.consent?.id === input.consentId && file.consent?.digest === digest && file.consent.expires > now(),
          '外送內容或模型已改變，請重新確認。');
      }
      pending.delete(id);
      claimed.set(run, { doc: file.doc, excerpt, expires: file.expires });
      desk.attachment = true;
    },
    release(id) { claimed.delete(id); },
    get(id) {
      const file = claimed.get(id);
      if (!file || file.expires <= now()) throw error('expired');
      return file;
    },
    async produce(job, desk, reply, signal) {
      const previous = desk.exportLast && db.prepare("SELECT result, source FROM runs WHERE roleId=? AND status='done' AND json_extract(source,'$.thread')=? AND json_extract(source,'$.owner') IS ? AND json_extract(source,'$.kind')='desk' AND json_extract(source,'$.reference') IS NULL AND json_extract(source,'$.tool') NOT IN ('image','local') ORDER BY rowid DESC LIMIT 1").get(job.roleId, desk.thread, desk.owner ?? null);
      if (desk.exportLast && (!previous || (desk.fromProvider !== 'local' && JSON.parse(previous.source).provider !== desk.fromProvider))) throw error('previous');
      const source = previous ? JSON.parse(previous.source) : reply;
      const citations = source?.links?.map(({ title, href }) => title + ' ' + href).join('\n');
      const sheet = ['csv', 'xlsx'].includes(desk.format);
      const text = (previous?.result ?? reply?.text ?? desk.objective.split('\n').slice(1).join('\n')) +
        (citations && !sheet ? '\n\n## 來源\n' + citations : '');
      const doc = desk.attachment && !reply ? this.get(job.id).doc : { text };
      const { bytes, preview, sum } = await processFile({ format: desk.format, doc, fromModel: Boolean(reply),
        prompt: reply ? '' : desk.objective.split('\n')[0] }, signal);
      signal.throwIfAborted();
      const id = randomUUID(), expires = now() + 86400000;
      db.prepare('INSERT INTO desk_files VALUES (?,?,?,?,?,?,?)').run(id, job.id, desk.owner, expires, desk.format, preview, bytes);
      desk.artifacts = [{ id, name: '櫃檯文件-' + id.slice(0, 8) + '.' + desk.format, expires, size: bytes.length, type: media[desk.format] }];
      return { text: '已在本機產生 ' + desk.format.toUpperCase() + '。' + (sum ? '合計 ' + sum + '。' : ''), links: source?.links };
    },
    bind(desk, input) { if (input.access !== undefined) desk.owner = owner(input.thread, input.access); },
    download(id, thread, access, preview, roleId = 'reception') {
      const auth = owner(thread, access);
      const file = db.prepare('SELECT format,' + (preview ? 'preview' : 'bytes') +
        " AS content FROM desk_files f JOIN runs r ON r.id=f.run WHERE f.id=? AND f.owner=? AND f.expires>? AND r.status='done' AND r.roleId=?").get(id, auth, now(), roleId);
      if (!file) throw new InputError('成果已過期或不屬於本分頁。', 404);
      return { type: preview ? 'text/plain' : media[file.format], data: preview ? file.content : Buffer.from(file.content) };
    },
    close() { closed = true; clearInterval(timer); pending.clear(); claimed.clear(); }
  };
}
