import { randomUUID } from 'node:crypto';
import { tools, states } from '../public/ai-catalog.js';
import { conversationKey, MAX_CONVERSATION_TITLE, MAX_INDEX_IMPORT, originalChatLink } from '../public/chatgpt-export.js';
import { fields, InputError, requireValid } from './validation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TURN_ID = /^[\w-]{1,100}$/;
const bounded = (value, max) => typeof value === 'string' && value.length <= max;
const nameValid = (value, max) => bounded(value, max) && value.length > 0 && value.trim() === value;
const inCatalog = (catalog, value) => typeof value === 'string' && Object.hasOwn(catalog, value);
const demoTools = new Set(['chatgpt', 'claude']);
const demoTaskName = '合成交接：列出三種紙船';
const demoStates = ['ready', 'failed', 'done'];

export function offlineHandoffView(dashboard, id) {
  const task = dashboard?.tasks.find(entry => entry.id === id && Object.hasOwn(entry, 'offlineHandoff'));
  if (!task) throw new InputError('找不到離線合成待辦。請回 AI 儀表板重新建立或開啟。', 404);
  return { id: task.id, name: demoTaskName, tool: task.tool, status: task.offlineHandoff };
}

export function emptyAiDashboard() {
  return { projects: [], tasks: [], slots: [...Object.keys(tools), null, null], syncEnabled: false };
}

function safeUrl(value, codex = false) {
  if (!bounded(value, 2048) || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  if (/^https?:\/\//i.test(value)) return true;
  return codex && /^codex:\/\/threads\/[0-9a-f-]+\/?$/i.test(value)
    && UUID.test(url.pathname.replace(/^\/|\/$/g, ''));
}

function validateSlot(slot) {
  if (slot === null || inCatalog(tools, slot)) return;
  fields(slot, ['name', 'url']);
  requireValid(nameValid(slot.name, 24) && safeUrl(slot.url), '請輸入工具名稱與有效的 HTTP(S) 網址。');
}

function validateConversation(entry, stored = false) {
  fields(entry, stored ? ['id', 'project', 'title', 'date', 'link'] : ['title', 'date', 'link']);
  requireValid(nameValid(entry.title, MAX_CONVERSATION_TITLE) && !/[\u0000-\u001f\u007f]/u.test(entry.title), '對話索引標題不符。');
  requireValid(entry.date === null || (bounded(entry.date, 24) && entry.date.length === 24 &&
    Number.isFinite(Date.parse(entry.date)) && new Date(entry.date).toISOString() === entry.date), '對話索引日期不符。');
  requireValid(entry.link === '' || (typeof entry.link === 'string' && originalChatLink(entry.link) === entry.link), '原始 ChatGPT 對話連結不符。');
}

export function validateAiDashboard(data) {
  fields(data, ['projects', 'tasks', 'slots', 'syncEnabled'], ['conversations']);
  requireValid(typeof data.syncEnabled === 'boolean' && Array.isArray(data.projects) &&
    Array.isArray(data.tasks) && Array.isArray(data.slots) && data.slots.length === 7, 'AI 儀表板資料格式不符。');
  const ids = new Set();
  const names = new Set();
  for (const project of data.projects) {
    fields(project, ['id', 'name']);
    requireValid(bounded(project.id, 36) && UUID.test(project.id) && !ids.has(project.id) &&
      nameValid(project.name, 48) && !names.has(project.name), 'AI 專案名稱或識別碼不符，名稱也不可重複。');
    ids.add(project.id);
    names.add(project.name);
  }
  const taskIds = new Set();
  for (const task of data.tasks) {
    fields(task, ['id', 'name', 'project', 'tool', 'status', 'link', 'threadId', 'turnId'], ['offlineHandoff']);
    requireValid(bounded(task.id, 36) && UUID.test(task.id) && !taskIds.has(task.id) &&
      nameValid(task.name, 72) && (task.project === '' || ids.has(task.project)) &&
      inCatalog(tools, task.tool) && inCatalog(states, task.status), 'AI 待辦名稱、專案、工具或狀態不符。');
    requireValid(task.link === '' || safeUrl(task.link, task.tool === 'codex'), '請輸入有效的來源對話連結。');
    requireValid(task.threadId === '' || (task.tool === 'codex' && bounded(task.threadId, 36) && UUID.test(task.threadId)),
      '請輸入有效的 Codex 對話 ID。');
    requireValid(task.turnId === '' || (task.threadId && bounded(task.turnId, 100) && TURN_ID.test(task.turnId)),
      '請確認 Codex 對話 ID 與回合 ID。');
    if (Object.hasOwn(task, 'offlineHandoff')) {
      requireValid(demoTools.has(task.tool) && task.name === demoTaskName && demoStates.includes(task.offlineHandoff) &&
        !task.project && !task.link && !task.threadId && !task.turnId, '離線交接只接受固定合成案例。');
    }
    taskIds.add(task.id);
  }
  const presets = data.slots.filter(slot => typeof slot === 'string');
  requireValid(new Set(presets).size === presets.length, '預設工具不可重複。');
  data.slots.forEach(validateSlot);
  if (Object.hasOwn(data, 'conversations')) {
    requireValid(Array.isArray(data.conversations), '對話索引格式不符。');
    const conversationIds = new Set();
    const keys = new Set();
    for (const entry of data.conversations) {
      validateConversation(entry, true);
      const key = conversationKey(entry);
      requireValid(bounded(entry.id, 36) && UUID.test(entry.id) && !conversationIds.has(entry.id)
        && !keys.has(key) && (entry.project === '' || ids.has(entry.project)), '對話索引重複或找不到專案。');
      conversationIds.add(entry.id);
      keys.add(key);
    }
  }
  return data;
}

export function changeAiDashboard(storage, input) {
  return storage.transact(data => {
    const ai = data.aiDashboard ??= emptyAiDashboard();
    switch (input?.action) {
      case 'project.save': {
        fields(input, ['action', 'id', 'name']);
        const project = ai.projects.find(entry => entry.id === input.id);
        requireValid(input.id === '' || project, '找不到此專案。');
        requireValid(nameValid(input.name, 48) && !ai.projects.some(entry => entry !== project && entry.name === input.name),
          '請輸入專案名稱，名稱不可重複。');
        if (project) project.name = input.name;
        else ai.projects.push({ id: randomUUID(), name: input.name });
        return { dashboard: ai, projectId: project?.id ?? ai.projects.at(-1).id };
      }
      case 'project.delete': {
        fields(input, ['action', 'id', 'expectedName']);
        const index = ai.projects.findIndex(entry => entry.id === input.id);
        if (index < 0 || ai.projects[index].name !== input.expectedName) {
          throw new InputError('專案已變更或不存在，請重新整理。', 409);
        }
        ai.projects.splice(index, 1);
        for (const task of ai.tasks) if (task.project === input.id) task.project = '';
        for (const entry of ai.conversations ?? []) if (entry.project === input.id) entry.project = '';
        for (const job of data.guild?.commissions ?? []) if (job.projectId === input.id) job.projectId = '';
        break;
      }
      case 'task.save': {
        fields(input, ['action', 'id', 'name', 'project', 'tool', 'link', 'threadId', 'turnId']);
        const task = ai.tasks.find(entry => entry.id === input.id);
        requireValid(input.id === '' || task, '找不到此待辦。');
        requireValid(!task || !Object.hasOwn(task, 'offlineHandoff'), '離線合成待辦使用固定案例。');
        const { action, id, ...details } = input;
        if (task) Object.assign(task, details);
        else ai.tasks.unshift({ ...details, id: randomUUID(), status: 'todo' });
        break;
      }
      case 'handoff.demo.create': {
        fields(input, ['action', 'tool']);
        requireValid(demoTools.has(input.tool), '此工具未提供離線交接案例。');
        let task = ai.tasks.find(entry => entry.tool === input.tool && Object.hasOwn(entry, 'offlineHandoff'));
        if (!task) {
          task = { id: randomUUID(), name: demoTaskName, project: '', tool: input.tool, status: 'todo',
            link: '', threadId: '', turnId: '', offlineHandoff: 'ready' };
          ai.tasks.unshift(task);
        }
        return { dashboard: ai, taskId: task.id };
      }
      case 'handoff.demo.run': {
        fields(input, ['action', 'id', 'outcome']);
        requireValid(['failed', 'done'].includes(input.outcome), '找不到此合成結果。');
        const demo = offlineHandoffView(ai, input.id);
        if (demo.status !== 'done') {
          const task = ai.tasks.find(entry => entry.id === demo.id);
          task.offlineHandoff = input.outcome;
        }
        return offlineHandoffView(ai, demo.id);
      }
      case 'task.status': {
        fields(input, ['action', 'id', 'status']);
        const task = ai.tasks.find(entry => entry.id === input.id);
        requireValid(task && inCatalog(states, input.status), '找不到待辦或狀態不符。');
        task.status = input.status;
        break;
      }
      case 'conversation.import': {
        fields(input, ['action', 'project', 'entries']);
        requireValid(input.project === '' || ai.projects.some(project => project.id === input.project), '找不到對話專案。');
        requireValid(Array.isArray(input.entries) && input.entries.length > 0 && input.entries.length <= MAX_INDEX_IMPORT, '每次可匯入 1 至 500 則對話。');
        input.entries.forEach(entry => validateConversation(entry));
        const current = ai.conversations ?? [];
        const keys = new Set(current.map(conversationKey));
        const additions = [];
        for (const entry of input.entries) {
          const key = conversationKey(entry);
          if (keys.has(key)) continue;
          keys.add(key);
          additions.push({ ...entry, id: randomUUID(), project: input.project });
        }
        if (additions.length) ai.conversations = [...additions, ...current];
        return { dashboard: ai, imported: additions.length, skipped: input.entries.length - additions.length };
      }
      case 'conversation.project':
      case 'conversation.remove': {
        const assigning = input.action === 'conversation.project';
        fields(input, assigning ? ['action', 'id', 'project'] : ['action', 'id']);
        const entry = ai.conversations?.find(record => record.id === input.id);
        requireValid(entry, '找不到此對話索引。');
        if (assigning) {
          requireValid(input.project === '' || ai.projects.some(project => project.id === input.project), '找不到對話專案。');
          entry.project = input.project;
        } else {
          ai.conversations = ai.conversations.filter(record => record !== entry);
        }
        break;
      }
      case 'shortcut.save': {
        fields(input, ['action', 'index', 'slot']);
        requireValid(Number.isInteger(input.index) && input.index >= 0 && input.index < ai.slots.length, '找不到此快捷格位。');
        validateSlot(input.slot);
        const other = typeof input.slot === 'string' ? ai.slots.indexOf(input.slot) : -1;
        if (other >= 0 && other !== input.index) ai.slots[other] = ai.slots[input.index];
        ai.slots[input.index] = input.slot;
        break;
      }
      case 'sync.enable':
        fields(input, ['action', 'enabled']);
        requireValid(typeof input.enabled === 'boolean', '同步設定不符。');
        ai.syncEnabled = input.enabled;
        break;
      default:
        requireValid(false, '找不到此 AI 儀表板操作。');
    }
    return { dashboard: ai };
  });
}
