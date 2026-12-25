import { DATA_VERSION, REVIEW_KEYS, XP, shiftDate } from './config.js';
import { validateAiDashboard } from './ai-dashboard.js';
import { validateGuild } from './guild.js';
import { validateWarehouse } from './warehouse.js';
import { validateExpedition } from './expedition.js';
import { validateLibrary } from './library.js';
import { validateResources } from './resources.js';
import { validateResearch, validateResearchHandoffs } from './research.js';
import { validateProduction } from './production.js';
import { validateSchedule, validateScheduleHistory } from './schedules.js';

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function requireValid(condition, message) {
  if (!condition) throw new InputError(message);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max) => typeof value === 'string' && value.length <= max;
const clean = (value, max) => string(value, max) && value.length > 0 && value.trim() === value;
const id = value => string(value, 36) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const timestamp = value => string(value, 24) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export { id as isRecordId, timestamp as isTimestamp };

export function isDate(value) {
  return string(value, 10) && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function fields(value, required, optional = []) {
  requireValid(isObject(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key)), '資料欄位不符。');
}

export function verifySnapshot(record, expected) {
  if (expected === undefined) return;
  requireValid(typeof expected === 'string', '版本核對格式不符。');
  if (JSON.stringify(record) !== expected) throw new InputError('項目已變更，請重新讀取後再操作。', 409);
}

const contentKeys = ['name', 'notes', 'importance', 'type'];
const quantityKeys = ['target', 'unit'];

export function validateAmount(value, minimum = 0) {
  requireValid(Number.isFinite(value) && value >= minimum && value <= 1_000_000, '數量必須介於 ' + minimum + ' 至 1,000,000。');
}

function validateContent(value) {
  requireValid(clean(value.name, 120), '任務名稱必須為 1 至 120 字元。');
  requireValid(string(value.notes, 2000), '備註最多 2,000 字元。');
  requireValid(typeof value.importance === 'string' && Object.hasOwn(XP, value.importance), '重要程度不符。');
  requireValid(value.type === 'check' || value.type === 'quantity', '任務類型不符。');
  if (value.type === 'quantity') {
    validateAmount(value.target, 0.01);
    requireValid(clean(value.unit, 24), '請填寫單位，最多 24 字元。');
  }
}

export function taskContent(input) {
  const quantity = input?.type === 'quantity';
  fields(input, ['name'], [...contentKeys.slice(1), ...(quantity ? quantityKeys : [])]);
  const result = {
    name: typeof input.name === 'string' ? input.name.trim() : input.name,
    notes: input.notes === undefined ? '' : input.notes,
    importance: input.importance === undefined ? 'normal' : input.importance,
    type: input.type === undefined ? 'check' : input.type
  };
  if (quantity) {
    result.target = input.target;
    result.unit = typeof input.unit === 'string' ? input.unit.trim() : input.unit;
  }
  validateContent(result);
  return result;
}

const eventKeys = ['name', 'category', 'date', 'start', 'end', 'notes'];
const plannerTime = /^(?:[01][0-9]|2[0-3]):[0-5][05]$/;

function validateEventContent(event) {
  requireValid(clean(event.name, 120), '活動名稱必須為 1 至 120 字元。');
  requireValid(clean(event.category, 40), '活動類別必須為 1 至 40 字元。');
  requireValid(isDate(event.date), '請選擇有效的活動日期。');
  requireValid([event.start, event.end].every(value => string(value, 5) && plannerTime.test(value)),
    '活動時間使用 24 小時制，分鐘須為 5 分鐘的倍數。');
  requireValid(event.start < event.end, '結束時間須晚於開始時間。');
  requireValid(string(event.notes, 2000), '詳細內容最多 2,000 字元。');
}

export function eventContent(input) {
  fields(input, eventKeys);
  const event = { ...input };
  for (const key of ['name', 'category']) {
    if (typeof event[key] === 'string') event[key] = event[key].trim();
  }
  validateEventContent(event);
  return event;
}

function validateEvent(event) {
  fields(event, ['id', ...eventKeys]);
  validateEventContent(event);
}

export function validateRatings(value) {
  fields(value, [], REVIEW_KEYS);
  requireValid(Object.values(value).every(score => Number.isInteger(score) && score >= 1 && score <= 5), '評分須為 1 至 5 的整數。');
}

function indexRecords(records, validator) {
  requireValid(Array.isArray(records), '紀錄必須為陣列。');
  const index = new Map();
  for (const record of records) {
    validator(record);
    requireValid(id(record.id) && !index.has(record.id), '紀錄識別碼無效或重複。');
    index.set(record.id, record);
  }
  return index;
}

function validateRecurring(entry) {
  fields(entry, ['id', 'createdAt', 'firstDate', 'active', ...contentKeys, ...(entry?.type === 'quantity' ? quantityKeys : [])], ['schedule']);
  validateContent(entry);
  requireValid(timestamp(entry.createdAt) && isDate(entry.firstDate) && typeof entry.active === 'boolean', '固定任務設定不符。');
  if (entry.schedule !== undefined) recurringSchedule(entry.schedule);
}

export function recurringSchedule(value) {
  if (value === undefined) return { frequency: 'daily' };
  requireValid(isObject(value) && ['daily','weekly','monthly'].includes(value.frequency), '固定任務週期不符。');
  if (value.frequency === 'weekly') {
    fields(value, ['frequency','days']);
    requireValid(Array.isArray(value.days) && value.days.length > 0 && value.days.length <= 7 &&
      new Set(value.days).size === value.days.length && value.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6), '請選擇有效的星期。');
    return { frequency: 'weekly', days: [...value.days].sort((a,b) => a-b) };
  }
  if (value.frequency === 'monthly') {
    fields(value, ['frequency','day']);
    requireValid(Number.isInteger(value.day) && value.day >= 1 && value.day <= 31, '每月日期須為 1 至 31。');
    return { frequency: 'monthly', day: value.day };
  }
  fields(value, ['frequency']);
  return { frequency: 'daily' };
}

function validateTask(task) {
  const quantity = task?.type === 'quantity';
  fields(task, ['id', 'date', 'createdAt', 'completed', 'completedAt', 'earnedXp', 'recurringId', 'continuedFrom',
    ...contentKeys, ...(quantity ? [...quantityKeys, 'current'] : [])]);
  validateContent(task);
  requireValid(isDate(task.date) && timestamp(task.createdAt), '任務日期或建立時間不符。');
  requireValid(typeof task.completed === 'boolean', '完成狀態不符。');
  if (quantity) {
    validateAmount(task.current);
    requireValid(task.completed === (task.current >= task.target), '數量與完成狀態不一致。');
  }
  requireValid(task.completed
    ? timestamp(task.completedAt) && task.completedAt >= task.createdAt && Object.values(XP).includes(task.earnedXp)
    : task.completedAt === null && task.earnedXp === 0, '完成時間或 XP 不一致。');
  requireValid(task.recurringId === null || id(task.recurringId), '固定任務來源不符。');
  requireValid(task.continuedFrom === null || id(task.continuedFrom), '延續來源不符。');
  requireValid(!(task.recurringId && task.continuedFrom), '任務只能有一種直接來源。');
}

function uniqueKeys(records, keys, toKey) {
  requireValid(Array.isArray(records), '日期索引必須為陣列。');
  const index = new Set();
  for (const record of records) {
    fields(record, keys);
    const key = toKey(record);
    requireValid(!index.has(key), '日期索引重複。');
    index.add(key);
  }
  return index;
}

export function validateData(data) {
  fields(data, ['meta', 'recurringTasks', 'tasks', 'dailyReviews', 'settings'],
    ['events', 'aiDashboard', 'guild', 'warehouse', 'expedition', 'library', 'resources', 'resourceTypes', 'mineResearch',
      'forgeResearchHandoffs', 'forgeProduction', 'schedules', 'scheduleHistory']);
  fields(data.meta, ['version', 'createdAt', 'updatedAt']);
  requireValid(data.meta.version === DATA_VERSION, '不支援此資料版本。');
  requireValid(timestamp(data.meta.createdAt) && timestamp(data.meta.updatedAt)
    && data.meta.updatedAt >= data.meta.createdAt, '資料時間戳記不符。');
  const recurring = indexRecords(data.recurringTasks, validateRecurring);
  const tasks = indexRecords(data.tasks, validateTask);
  if (Object.hasOwn(data, 'events')) indexRecords(data.events, validateEvent);
  if (Object.hasOwn(data, 'aiDashboard')) validateAiDashboard(data.aiDashboard);
  if (Object.hasOwn(data, 'guild')) validateGuild(data.guild, data.aiDashboard?.projects);
  if (Object.hasOwn(data, 'warehouse')) validateWarehouse(data.warehouse);
  if (Object.hasOwn(data, 'expedition')) validateExpedition(data.expedition);
  if (Object.hasOwn(data, 'library')) validateLibrary(data.library);
  if (Object.hasOwn(data, 'resources') || Object.hasOwn(data, 'resourceTypes')) {
    validateResources(Object.hasOwn(data, 'resources') ? data.resources : [], data.resourceTypes);
  }
  if (Object.hasOwn(data, 'mineResearch')) validateResearch(data.mineResearch);
  if (Object.hasOwn(data, 'forgeResearchHandoffs')) validateResearchHandoffs(data.forgeResearchHandoffs);
  if (Object.hasOwn(data, 'forgeProduction')) validateProduction(data.forgeProduction);
  if (Object.hasOwn(data, 'schedules')) indexRecords(data.schedules, validateSchedule);
  if (Object.hasOwn(data, 'scheduleHistory')) validateScheduleHistory(data.scheduleHistory, data.schedules);
  fields(data.settings, ['generated', 'continued', 'priorities']);
  const generated = uniqueKeys(data.settings.generated, ['date', 'recurringId'], ({ date, recurringId }) => {
    const entry = recurring.get(recurringId);
    requireValid(isDate(date) && entry && date >= entry.firstDate, '固定任務生成紀錄的關聯不符。');
    return date + '/' + recurringId;
  });
  const continued = uniqueKeys(data.settings.continued, ['date', 'sourceId'], ({ date, sourceId }) => {
    const source = tasks.get(sourceId);
    // A previously continued task may subsequently be marked complete in the calendar.
    requireValid(isDate(date) && source && source.date === shiftDate(date, -1), '延續紀錄的關聯不符。');
    return date + '/' + sourceId;
  });
  uniqueKeys(data.settings.priorities, ['date', 'taskId'], ({ date, taskId }) => {
    const task = tasks.get(taskId);
    requireValid(isDate(date) && task?.date === date && !task.completed, '優先任務的關聯不符。');
    return date;
  });
  const instances = new Set();
  const copies = new Set();
  for (const task of tasks.values()) {
    if (task.recurringId) {
      const key = task.date + '/' + task.recurringId;
      requireValid(generated.has(key) && !instances.has(key), '固定任務實例的關聯不符或重複。');
      instances.add(key);
    }
    if (task.continuedFrom) {
      const key = task.date + '/' + task.continuedFrom;
      requireValid(continued.has(key) && !copies.has(key), '延續實例的關聯不符或重複。');
      copies.add(key);
    }
  }
  const fixedSources = new Map();
  for (const task of [...tasks.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    const source = task.recurringId ?? fixedSources.get(task.continuedFrom);
    if (source) fixedSources.set(task.id, source);
  }
  const coveredSeries = new Set(generated);
  for (const record of data.settings.continued) {
    const series = fixedSources.get(record.sourceId);
    if (!series) continue;
    const key = record.date + '/' + series;
    requireValid(!coveredSeries.has(key), '延續任務與同日固定任務或延續紀錄重複。');
    coveredSeries.add(key);
  }
  uniqueKeys(data.dailyReviews, ['date', 'ratings'], ({ date, ratings }) => {
    requireValid(isDate(date), '回顧日期不符。');
    validateRatings(ratings);
    requireValid(Object.keys(ratings).length > 0, '空白評分不應儲存。');
    return date;
  });
  return data;
}
