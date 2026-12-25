const CHAT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const CHAT_PATH = /^\/(?:g\/g-[a-z0-9-]+\/)?c\/([^/]+)\/?$/i;
const WEB_HOSTS = new Set(['chatgpt.com', 'chat.openai.com']);
const CONVERSATION_FILE = /^conversations?(?:[-_]?\d+)?\.json$/i;
const CLEAN_TITLE = /[\u0000-\u001f\u007f]/gu;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_CONVERSATION_TITLE = 300;
export const MAX_INDEX_IMPORT = 500;
export const MAX_INDEX_REQUEST_BYTES = 768 * 1024;

export function originalChatLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value)
      || /[\s\\]/u.test(value)) return '';
  const url = URL.parse(value);
  if (!url || !WEB_HOSTS.has(url.hostname) || url.username || url.password || url.port) return '';
  const match = CHAT_PATH.exec(url.pathname);
  if (!match || !CHAT_ID.test(match[1])) return '';
  return url.origin + url.pathname.replace(/\/$/, '');
}

export function conversationKey({ title, date, link }) {
  return link ? link.slice(link.lastIndexOf('/') + 1).toLowerCase() : JSON.stringify([title, date]);
}

function exportDate(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 253402300800) return null;
  return new Date(seconds * 1000).toISOString();
}

export function projectExportConversations(data) {
  if (!Array.isArray(data)) throw new Error('對話 JSON 格式不符，請選擇 ChatGPT 匯出的 conversations.json 或編號檔。');
  const records = [];
  for (const entry of data) {
    if (typeof entry?.title !== 'string' || !['create_time', 'update_time', 'conversation_id', 'id', 'mapping', 'url', 'conversation_url']
      .some(key => Object.hasOwn(entry, key))) continue;
    const title = entry.title.replace(CLEAN_TITLE, ' ').trim();
    if (!title || title.length > MAX_CONVERSATION_TITLE) continue;
    const date = exportDate(entry.create_time) ?? exportDate(entry.update_time);
    const identifier = [entry.conversation_id, entry.id].find(id => typeof id === 'string' && CHAT_ID.test(id));
    const explicit = [entry.conversation_url, entry.url].map(originalChatLink)
      .find(url => url && (!identifier || url.toLowerCase().endsWith('/' + identifier.toLowerCase())));
    const link = explicit ?? (identifier ? 'https://chatgpt.com/c/' + identifier : '');
    records.push({ title, date, link });
  }
  return records;
}

export async function readExportConversations(files) {
  if (files.some(file => !CONVERSATION_FILE.test(file.name))) {
    throw new Error('請先解壓 ZIP，再選擇 conversations.json 或編號的對話 JSON。');
  }
  if (files.some(file => file.size > MAX_FILE_BYTES) || files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
    throw new Error('每個對話 JSON 上限為 64 MiB，每次預覽合計上限為 128 MiB。請分批選取。');
  }
  const unique = new Map();
  let excluded = 0;
  for (const file of files) {
    let data;
    try {
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      throw new Error('無法讀取對話 JSON，請重新選擇有效的匯出檔。');
    }
    const records = projectExportConversations(data);
    excluded += data.length - records.length;
    for (const record of records) {
      const key = conversationKey(record);
      if (!unique.has(key)) unique.set(key, record);
      else excluded++;
      if (unique.size > 20000) throw new Error('每次可預覽最多 20,000 則對話，請分批選取。');
    }
  }
  return { records: [...unique.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')), excluded };
}
