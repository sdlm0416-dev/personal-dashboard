import { randomUUID } from 'node:crypto';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

export const MAX_CHATS = 50;
const SESSION_CHATS = 12;
const SESSION_BYTES = 256 * 1024;
const MAX_MESSAGES = 100;
const titleValid = title => typeof title === 'string' && title.trim() === title && title.length >= 1 && title.length <= 120;
const messageValid = text => typeof text === 'string' && text.trim().length > 0 && text.length <= 2000;
const memoryStates = ['none', 'used', 'unavailable'];

export function validateConversations(chats) {
  requireValid(Array.isArray(chats) && chats.length <= MAX_CHATS, '已保存對話最多 50 筆。');
  const ids = new Set();
  for (const chat of chats) {
    fields(chat, ['id', 'title', 'revision', 'createdAt', 'updatedAt', 'messages']);
    requireValid(isRecordId(chat.id) && !ids.has(chat.id) && isRecordId(chat.revision) && titleValid(chat.title), '對話識別碼、版本或名稱不符。');
    requireValid(isTimestamp(chat.createdAt) && isTimestamp(chat.updatedAt) && chat.updatedAt >= chat.createdAt, '對話時間不符。');
    requireValid(Array.isArray(chat.messages) && chat.messages.length <= MAX_MESSAGES && chat.messages.length % 2 === 0, '每筆對話最多 50 輪。');
    ids.add(chat.id);
    const turns = new Set();
    let previous = chat.createdAt;
    for (let index = 0; index < chat.messages.length; index += 2) {
      const [question, answer] = chat.messages.slice(index, index + 2);
      fields(question, ['id', 'role', 'text', 'at']);
      fields(answer, ['id', 'role', 'text', 'at', 'memory']);
      requireValid(isRecordId(question.id) && answer.id === question.id && !turns.has(question.id), '訊息識別碼重複或不符。');
      requireValid(question.role === 'user' && answer.role === 'assistant' && messageValid(question.text) && messageValid(answer.text), '訊息內容不符。');
      requireValid(isTimestamp(question.at) && isTimestamp(answer.at) && question.at >= previous && answer.at >= question.at && answer.at <= chat.updatedAt, '訊息時間不符。');
      requireValid(memoryStates.includes(answer.memory), '記憶使用狀態不符。');
      turns.add(question.id);
      previous = answer.at;
    }
  }
  return chats;
}

const view = (chat, saved) => ({ ...chat, saved });
const conflict = () => new InputError('對話已更新、刪除或變更保存狀態，請重新載入。', 409);

export function createConversationActions(data, clock, respond, selectMemory) {
  const pending = new Set();
  function find(chats, session, id) {
    const local = session.chats.get(id);
    if (local) return view(local, false);
    const saved = chats.find(chat => chat.id === id);
    if (!saved) throw new InputError('找不到對話。', 404);
    return view(saved, true);
  }

  function checkRevision(chat, expected) {
    if (chat.revision !== expected) throw conflict();
  }

  function revise(chat, changes) {
    const { saved, ...record } = chat;
    const now = new Date(clock()).toISOString();
    return { ...record, ...changes, revision: randomUUID(), updatedAt: now < record.updatedAt ? record.updatedAt : now };
  }

  function rememberLocal(chats, record) {
    const replacement = new Map(chats);
    replacement.set(record.id, record);
    if (replacement.size > SESSION_CHATS || Buffer.byteLength(JSON.stringify([...replacement.values()])) > SESSION_BYTES) {
      throw new InputError('本次工作階段的未保存對話已達容量上限。', 413);
    }
    return replacement;
  }

  async function change(session, guard, input, operation) {
    return data.changeConversations(guard, async (chats, persist) => {
      const chat = find(chats, session, input.id);
      checkRevision(chat, input.revision);
      const next = operation(chat);
      const kept = chats.filter(item => item.id !== chat.id);
      const isSaved = input.action === 'save' ? input.enabled : chat.saved;
      const local = new Map(session.chats);
      local.delete(chat.id);
      const nextLocal = next && !isSaved ? rememberLocal(local, next) : local;
      if (chat.saved || (next && isSaved)) await persist(next && isSaved ? [...kept, next] : kept);
      session.chats = nextLocal;
      return next ? view(next, isSaved) : { deleted: true };
    });
  }

  async function memoryFor(chat, text, guard) {
    try {
      const { records } = await data.retrieve(guard);
      return { selected: selectMemory(records, chat.messages, text), unavailable: false };
    } catch {
      guard();
      return { selected: [], unavailable: true };
    }
  }

  async function send(session, guard, input) {
    fields(input, ['action', 'id', 'revision', 'turn', 'text']);
    requireValid(isRecordId(input.turn) && messageValid(input.text), '訊息必填，最多 2,000 個字元。');
    const chat = find(await data.readConversations(guard), session, input.id);
    const existing = chat.messages.find(item => item.role === 'user' && item.id === input.turn);
    if (existing) {
      if (existing.text !== input.text) throw conflict();
      return chat;
    }
    checkRevision(chat, input.revision);
    requireValid(chat.messages.length < MAX_MESSAGES, '每筆對話最多 50 輪。');
    if (pending.has(chat.id)) throw new InputError('知遠正在回覆這筆對話。', 409);
    pending.add(chat.id);
    const began = new Date(Math.max(clock(), Date.parse(chat.updatedAt))).toISOString();
    try {
      let memory = await memoryFor(chat, input.text, guard);
      const context = { history: chat.messages.slice(-12), text: input.text };
      const generate = async () => {
        let answer;
        try { answer = await respond({ ...context, memory: memory.selected }); } catch {
          throw new InputError('離線回覆失敗。草稿可重試。', 503);
        }
        if (!messageValid(answer)) throw new InputError('離線回覆失敗。草稿可重試。', 503);
        return answer;
      };
      let answer = await generate();
      // Keep the final memory eligibility check and transcript write in the same storage queue.
      return await data.changeConversations(guard, async (chats, persist, approved) => {
        const latest = find(chats, session, input.id);
        checkRevision(latest, input.revision);
        if (memory.selected.some(seed => !approved.some(candidate => candidate.id === seed.id && candidate.content === seed.content))) {
          memory = { selected: [], unavailable: true };
          answer = await generate();
          guard();
        }
        const at = new Date(Math.max(clock(), Date.parse(began))).toISOString();
        const usage = memory.unavailable ? 'unavailable' : memory.selected.length ? 'used' : 'none';
        const messages = [...latest.messages, { id: input.turn, role: 'user', text: input.text, at: began },
          { id: input.turn, role: 'assistant', text: answer, at, memory: usage }];
        const next = revise(latest, { messages });
        if (next.updatedAt < at) next.updatedAt = at;
        if (latest.saved) await persist(chats.map(item => item.id === next.id ? next : item));
        else session.chats = rememberLocal(session.chats, next);
        return view(next, latest.saved);
      });
    } finally {
      pending.delete(chat.id);
    }
  }

  return async (input, guard) => {
    const session = guard();
    switch (input?.action) {
      case 'list': {
        fields(input, ['action']);
        const saved = await data.readConversations(guard);
        const chats = [...saved.map(chat => view(chat, true)), ...[...session.chats.values()].map(chat => view(chat, false))];
        return chats.map(({ messages, ...chat }) => chat).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
      case 'open':
        fields(input, ['action', 'id']);
        return find(await data.readConversations(guard), session, input.id);
      case 'create': {
        fields(input, ['action']);
        return data.changeConversations(guard, () => {
          const now = new Date(clock()).toISOString();
          const chat = { id: randomUUID(), revision: randomUUID(), title: '新對話', createdAt: now, updatedAt: now, messages: [] };
          session.chats = rememberLocal(session.chats, chat);
          return view(chat, false);
        });
      }
      case 'rename': {
        fields(input, ['action', 'id', 'revision', 'title']);
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        requireValid(titleValid(title), '對話名稱須為 1 至 120 個字元。');
        return change(session, guard, input, chat => revise(chat, { title }));
      }
      case 'save':
        fields(input, ['action', 'id', 'revision', 'enabled']);
        requireValid(typeof input.enabled === 'boolean', '保存設定不符。');
        return change(session, guard, input, chat => revise(chat, {}));
      case 'delete':
        fields(input, ['action', 'id', 'revision']);
        return change(session, guard, input, () => null);
      case 'send':
        return send(session, guard, input);
      default:
        throw new InputError('對話操作不符。');
    }
  };
}
