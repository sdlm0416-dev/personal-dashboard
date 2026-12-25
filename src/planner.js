import { randomUUID } from 'node:crypto';
import { eventContent, fields, InputError, isDate, isRecordId, requireValid, verifySnapshot } from './validation.js';

function findItem(items, id) {
  const item = items.find(entry => entry.id === id);
  if (!item) throw new InputError('找不到此項目，請重新整理。', 404);
  return item;
}

export function applyEventAction(data, command) {
  switch (command.action) {
    case 'event.create': {
      fields(command, ['action', 'date', 'content'], ['requestId']);
      const content = eventContent(command.content);
      if (command.requestId !== undefined) {
        requireValid(isRecordId(command.requestId), '要求識別碼不符。');
        const existing = data.events?.find(event => event.id === command.requestId);
        if (existing) {
          requireValid(Object.entries(content).every(([key, value]) => existing[key] === value), '建立要求已用於其他內容。');
          return;
        }
      }
      (data.events ??= []).push({ id: command.requestId ?? randomUUID(), ...content });
      break;
    }
    case 'event.edit': {
      fields(command, ['action', 'date', 'id', 'content'], ['expected']);
      const event = findItem(data.events ?? [], command.id);
      verifySnapshot(event, command.expected);
      Object.assign(event, eventContent(command.content));
      break;
    }
    case 'event.delete':
      fields(command, ['action', 'date', 'id'], ['expected']);
      verifySnapshot(findItem(data.events ?? [], command.id), command.expected);
      data.events = data.events.filter(event => event.id !== command.id);
      if (!data.events.length) delete data.events;
      break;
  }
}

export function monthEntries(data, month) {
  requireValid(typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) && isDate(month + '-01'),
    '請提供有效的月份。');
  const tasksById = new Map(data.tasks.map(task => [task.id, task]));
  function templateOf(task) {
    while (task) {
      if (task.recurringId) return task.recurringId;
      task = tasksById.get(task.continuedFrom);
    }
    return null;
  }
  const entries = [
    ...(data.events ?? []).filter(event => event.date.slice(0, 7) === month).map(({ id, date, name, start, end }) =>
      ({ kind: 'event', id, date, name, start, end })),
    ...data.tasks.filter(task => task.date.slice(0, 7) === month).map(({ id, date, name, completed, type, current, target, unit, recurringId, continuedFrom }) =>
      ({ kind: 'task', id, date, name, completed, type, recurringId, continuedFrom, templateId: templateOf(tasksById.get(id)),
        ...(type === 'quantity' ? { current, target, unit } : {}) }))
  ];
  return entries.sort((a, b) => a.date.localeCompare(b.date)
    || (a.start ?? '24:00').localeCompare(b.start ?? '24:00') || a.name.localeCompare(b.name, 'zh-TW'));
}

export function plannerItem(data, kind, id) {
  requireValid(kind === 'event' || kind === 'task', '項目類型不符。');
  return findItem(kind === 'event' ? data.events ?? [] : data.tasks, id);
}
