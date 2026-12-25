import { randomUUID } from 'node:crypto';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

const minute = 60_000;
const defaultGoals = [
  { id: 'd0000000-0000-4000-8000-000000000001', name: '學習' },
  { id: 'd0000000-0000-4000-8000-000000000002', name: '娛樂' },
  { id: 'd0000000-0000-4000-8000-000000000003', name: '休息' }
];
const emptyExpedition = () => ({ goals: defaultGoals.slice(), active: null, completed: false, records: [] });
const identityFields = ['id', 'goalName', 'startedAt', 'plannedMs'];
const activeStates = ['running', 'paused', 'confirmRunning', 'confirmPaused'];
const expeditionReward = 10;
const modeOf = entry => entry.mode ?? (entry.goalName === '休息' || entry.name === '休息' ? 'rest' : 'expedition');

function validateName(name) {
  requireValid(typeof name === 'string' && name.length > 0 && name.length <= 40 && name.trim() === name,
    '目標名稱須為 1 至 40 字元。');
}

function validateTiming(entry) {
  validateName(entry.goalName);
  requireValid(isRecordId(entry.id) && isTimestamp(entry.startedAt), '遠征識別碼或開始時間無效。');
  requireValid(Number.isInteger(entry.plannedMs) && entry.plannedMs % minute === 0 && entry.plannedMs >= minute
    && entry.plannedMs <= 1440 * minute, '專注時間須為 1 至 1440 的整數分鐘。');
  requireValid(Number.isInteger(entry.focusedMs) && entry.focusedMs >= 0 && entry.focusedMs <= entry.plannedMs,
    '實際專注時長無效。');
  if (entry.mode !== undefined) requireValid(['expedition', 'rest'].includes(entry.mode), '遠征模式無效。');
  if (entry.goalId !== undefined) requireValid(isRecordId(entry.goalId), '目標來源無效。');
}

export function validateExpedition(expedition) {
  fields(expedition, ['goals', 'active', 'completed', 'records']);
  requireValid(Array.isArray(expedition.goals) && Array.isArray(expedition.records), '遠征清單必須是陣列。');
  const goalIds = new Set();
  const names = new Set();
  for (const goal of expedition.goals) {
    fields(goal, ['id', 'name']);
    validateName(goal.name);
    requireValid(isRecordId(goal.id) && !goalIds.has(goal.id) && !names.has(goal.name), '目標識別碼或名稱無效或重複。');
    goalIds.add(goal.id);
    names.add(goal.name);
  }
  const recordIds = new Set();
  for (const record of expedition.records) {
    fields(record, [...identityFields, 'focusedMs', 'result'], ['mode', 'goalId', 'earnedXp']);
    validateTiming(record);
    requireValid(!recordIds.has(record.id), '遠征紀錄重複。');
    requireValid(record.focusedMs === record.plannedMs ? record.result === 'completed' : record.result === 'abandoned',
      '遠征結果與專注時長不符。');
    if (record.earnedXp !== undefined) requireValid(record.earnedXp ===
      (modeOf(record) === 'expedition' && record.result === 'completed' ? expeditionReward : 0), '遠征 XP 紀錄無效。');
    recordIds.add(record.id);
  }
  const { active } = expedition;
  requireValid(typeof expedition.completed === 'boolean'
    && (!expedition.completed || (active === null && expedition.records.at(-1)?.result === 'completed')),
    '遠征完成狀態無效。');
  if (active === null) return;
  fields(active, [...identityFields, 'focusedMs', 'status', 'runningSince', 'revision'], ['mode', 'goalId']);
  validateTiming(active);
  if (active.goalId !== undefined) requireValid(expedition.goals.some(goal => goal.id === active.goalId && goal.name === active.goalName),
    '進行中的遠征目標來源無效。');
  requireValid(active.focusedMs < active.plannedMs && !recordIds.has(active.id) && isRecordId(active.revision)
    && activeStates.includes(active.status) && isTimestamp(active.runningSince)
    && active.runningSince >= active.startedAt, '進行中的遠征狀態無效。');
}

// Reserve the extra digits and status characters a later timer operation can need.
export function expeditionReservedBytes(expedition) {
  const active = expedition?.active;
  if (!active) return 0;
  return String(active.plannedMs).length - String(active.focusedMs).length + 'confirmRunning'.length - active.status.length;
}

function focusedAt(active, now) {
  const runningMs = active.status === 'running' ? Math.max(0, now - Date.parse(active.runningSince)) : 0;
  return Math.min(active.plannedMs, active.focusedMs + runningMs);
}

function finish(expedition, focusedMs, result) {
  const { id, goalName, startedAt, plannedMs, goalId } = expedition.active;
  const mode = modeOf(expedition.active);
  expedition.records.push({ id, goalName, startedAt, plannedMs, focusedMs, result, mode,
    ...(goalId ? { goalId } : {}), earnedXp: mode === 'expedition' && result === 'completed' ? expeditionReward : 0 });
  expedition.active = null;
  expedition.completed = result === 'completed';
}

function settle(expedition, now) {
  const { active } = expedition;
  if (active && focusedAt(active, now) === active.plannedMs) {
    finish(expedition, active.plannedMs, 'completed');
  }
}

function snapshot(expedition, now) {
  const { active, ...rest } = expedition;
  return { ...rest, active: active && { ...active, focusedMs: focusedAt(active, now) } };
}

function startTimer(expedition, now, minutes, goalName, mode, goalId) {
  requireValid(Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440, '請輸入 1 至 1440 的整數分鐘。');
  const startedAt = now.toISOString();
  expedition.active = { id: randomUUID(), goalName, mode, ...(goalId ? { goalId } : {}), startedAt,
    plannedMs: minutes * minute, focusedMs: 0, status: 'running', runningSince: startedAt, revision: randomUUID() };
  expedition.completed = false;
}

function changeTimer(expedition, input, now) {
  fields(input, ['action', 'id', 'revision']);
  requireValid(isRecordId(input.id) && isRecordId(input.revision), '遠征識別碼或操作版本無效。');
  const { active } = expedition;
  if (!active || active.id !== input.id || active.revision !== input.revision) return false;
  const confirming = active.status === 'confirmRunning' || active.status === 'confirmPaused';
  const running = active.status === 'running';
  switch (input.action) {
    case 'pause':
      if (!running) return false;
      active.focusedMs = focusedAt(active, now);
      active.status = 'paused';
      break;
    case 'continue':
    case 'return':
      if (input.action === 'return' ? !confirming : active.status !== 'paused') return false;
      active.status = active.status === 'confirmPaused' ? 'paused' : 'running';
      if (active.status === 'running') active.runningSince = new Date(Math.max(now, Date.parse(active.startedAt))).toISOString();
      break;
    case 'abandon':
      if (confirming) return false;
      active.focusedMs = focusedAt(active, now);
      active.status = running ? 'confirmRunning' : 'confirmPaused';
      break;
    case 'save':
    case 'discard':
      if (!confirming) return false;
      if (input.action === 'save') finish(expedition, active.focusedMs, 'abandoned');
      else expedition.active = null;
      return true;
  }
  active.revision = randomUUID();
  return true;
}

export function createExpedition(storage) {
  return {
    view: () => storage.transact((data, now) => {
      const expedition = data.expedition ?? emptyExpedition();
      settle(expedition, now);
      return snapshot(expedition, now);
    }),
    backup: () => storage.transact((data, now) => {
      if (data.expedition) settle(data.expedition, now);
      return data;
    }),
    change: async input => {
      const result = await storage.transact((data, now) => {
        const expedition = data.expedition ?? emptyExpedition();
        settle(expedition, now);
        switch (input?.action) {
          case 'goal.create': {
            fields(input, ['action', 'name']);
            const name = typeof input.name === 'string' ? input.name.trim() : input.name;
            validateName(name);
            requireValid(!expedition.goals.some(goal => goal.name === name), '目標名稱已存在。');
            expedition.goals.push({ id: randomUUID(), name });
            break;
          }
          case 'goal.delete': {
            fields(input, ['action', 'id']);
            requireValid(isRecordId(input.id), '請選擇要刪除的目標。');
            const index = expedition.goals.findIndex(goal => goal.id === input.id);
            if (index < 0) return null;
            const active = expedition.active;
            if (active && (active.goalId === input.id || (!active.goalId && active.goalName === expedition.goals[index].name))) {
              throw new InputError('此目標正在使用，請先完成或放棄計時。', 409);
            }
            expedition.goals.splice(index, 1);
            break;
          }
          case 'record.delete': {
            fields(input, ['action', 'id']);
            requireValid(isRecordId(input.id), '請選擇要刪除的遠征紀錄。');
            const index = expedition.records.findIndex(record => record.id === input.id);
            if (index < 0) return null;
            if (index === expedition.records.length - 1) expedition.completed = false;
            expedition.records.splice(index, 1);
            break;
          }
          case 'start': {
            fields(input, ['action', 'goalId', 'minutes']);
            requireValid(isRecordId(input.goalId), '請選擇遠征目標。');
            const goal = expedition.goals.find(entry => entry.id === input.goalId);
            if (expedition.active || !goal) return null;
            startTimer(expedition, now, input.minutes, goal.name, modeOf(goal), goal.id);
            break;
          }
          case 'rest': {
            fields(input, ['action', 'id', 'minutes']);
            const completed = expedition.records.at(-1);
            if (!expedition.completed || completed?.id !== input.id || modeOf(completed) !== 'expedition') return null;
            startTimer(expedition, now, input.minutes, '休息', 'rest', expedition.goals.find(goal => goal.name === '休息')?.id);
            break;
          }
          case 'plan': {
            fields(input, ['action', 'id']);
            if (!expedition.completed || expedition.records.at(-1).id !== input.id) return null;
            expedition.completed = false;
            break;
          }
          case 'pause':
          case 'continue':
          case 'return':
          case 'abandon':
          case 'save':
          case 'discard':
            if (!changeTimer(expedition, input, now)) return null;
            break;
          default:
            throw new InputError('找不到此遠征操作。');
        }
        data.expedition = expedition;
        return snapshot(expedition, now);
      });
      if (!result) throw new InputError('遠征或目標狀態已變更，請確認目前畫面。', 409);
      return result;
    }
  };
}
