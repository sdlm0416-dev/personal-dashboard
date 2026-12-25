import { randomUUID } from 'node:crypto';
import { fields, InputError, isDate, isRecordId, isTimestamp, requireValid } from './validation.js';

const timeZone = 'Asia/Taipei';
const minute = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 120 && name.trim() === name;

export function validateSchedule(entry) {
  fields(entry, ['id', 'name', 'scheduledAt', 'enabled']);
  requireValid(validName(entry.name) && validScheduledTime(entry.scheduledAt)
    && typeof entry.enabled === 'boolean', '排程提醒資料不符。');
}

function validScheduledTime(instant) {
  if (!isTimestamp(instant)) return false;
  const local = localTime(instant);
  return isDate(local.date) && Number(local.date.slice(0, 4)) > 0 && local.exactMinute;
}

function occurrenceKey({ id, scheduledAt }) {
  return id + '/' + scheduledAt;
}

export function validateScheduleHistory(history, schedules) {
  requireValid(Array.isArray(history), '到期紀錄必須為陣列。');
  const ids = new Set((schedules ?? []).map(entry => entry.id));
  const keys = new Set();
  for (const record of history) {
    fields(record, ['id', 'name', 'scheduledAt', 'detectedAt']);
    const key = occurrenceKey(record);
    requireValid(ids.has(record.id) && validName(record.name) && validScheduledTime(record.scheduledAt)
      && isTimestamp(record.detectedAt) && record.detectedAt >= record.scheduledAt && !keys.has(key), '到期紀錄資料不符或重複。');
    keys.add(key);
  }
}

function localTime(instant) {
  const local = Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone);
  return {
    date: local.toPlainDate().toString(),
    time: local.toPlainTime().toString({ smallestUnit: 'minute' }),
    exactMinute: local.second === 0 && local.millisecond === 0
  };
}

export function parseScheduleTime(date, time) {
  requireValid(isDate(date) && Number(date.slice(0, 4)) > 0, '請填寫有效的日期。');
  requireValid(typeof time === 'string' && minute.test(time), '請填寫有效的時間。');
  try {
    return Temporal.PlainDateTime.from(date + 'T' + time)
      .toZonedDateTime(timeZone, { disambiguation: 'reject' }).toInstant().toString({ smallestUnit: 'millisecond' });
  } catch {
    throw new InputError('此日期與時間在 Asia/Taipei 無法唯一對應，請選擇其他時間。');
  }
}

function snapshot(data, now) {
  return (data.schedules ?? []).toSorted((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).map(entry => {
    const { date, time } = localTime(entry.scheduledAt);
    return { ...entry, date, time, due: Date.parse(entry.scheduledAt) <= now.getTime() };
  });
}

function checkSnapshot(data, now) {
  const history = data.scheduleHistory ?? [];
  const recorded = new Set(history.map(occurrenceKey));
  return {
    checkedAt: now.toISOString(),
    schedules: snapshot(data, now).map(entry => ({ ...entry, recorded: recorded.has(occurrenceKey(entry)) })),
    history: history.toSorted((a, b) => b.detectedAt.localeCompare(a.detectedAt))
  };
}

export function createSchedules(storage, clock) {
  return {
    view: async () => snapshot(await storage.read(), clock()),
    check: async () => checkSnapshot(await storage.read(), clock()),
    record: input => {
      fields(input, ['occurrences']);
      requireValid(Array.isArray(input.occurrences), '到期提醒必須為陣列。');
      for (const occurrence of input.occurrences) {
        fields(occurrence, ['id', 'name', 'scheduledAt', 'detectedAt']);
        requireValid(isRecordId(occurrence.id) && validName(occurrence.name) && isTimestamp(occurrence.scheduledAt)
          && isTimestamp(occurrence.detectedAt) && occurrence.detectedAt >= occurrence.scheduledAt, '到期提醒資料不符。');
      }
      return storage.transact((data, now) => {
        const active = new Map((data.schedules ?? []).filter(entry => entry.enabled).map(entry => [entry.id, entry]));
        const recorded = new Set((data.scheduleHistory ?? []).map(occurrenceKey));
        const checkedAt = now.toISOString();
        for (const { id, name, scheduledAt, detectedAt } of input.occurrences) {
          const entry = active.get(id);
          const key = occurrenceKey({ id, scheduledAt });
          if (entry?.scheduledAt !== scheduledAt || detectedAt > checkedAt || recorded.has(key)) continue;
          (data.scheduleHistory ??= []).push({ id, name, scheduledAt, detectedAt });
          recorded.add(key);
        }
        return checkSnapshot(data, now);
      });
    },
    change: input => {
      const action = input?.action;
      requireValid(['create', 'edit', 'disable', 'enable'].includes(action), '排程操作不符。');
      const editing = action === 'edit' || (action === 'enable' && Object.hasOwn(input, 'name'));
      const hasContent = action === 'create' || editing;
      fields(input, ['action', ...(action === 'create' ? [] : ['id']), ...(hasContent ? ['name', 'date', 'time'] : [])]);
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (hasContent) requireValid(validName(name), '提醒名稱必須為 1 至 120 字元。');
      const scheduledAt = hasContent ? parseScheduleTime(input.date, input.time) : undefined;
      return storage.transact((data, now) => {
        if (action !== 'create') requireValid(isRecordId(input.id), '排程識別碼不符。');
        const entry = data.schedules?.find(record => record.id === input.id);
        if (action !== 'create' && !entry) throw new InputError('找不到這筆排程提醒。', 404);
        if (action === 'create' || action === 'enable' || (editing && scheduledAt !== entry.scheduledAt)) {
          requireValid(Date.parse(scheduledAt ?? entry.scheduledAt) > now.getTime(), '請填寫未來的日期及時間（Asia/Taipei）。');
        }
        if (action === 'create') {
          const id = randomUUID();
          (data.schedules ??= []).push({ id, name, scheduledAt, enabled: true });
          return { id, schedules: snapshot(data, now) };
        }
        if (editing) Object.assign(entry, { name, scheduledAt });
        if (action === 'enable' || action === 'disable') entry.enabled = action === 'enable';
        return { id: entry.id, schedules: snapshot(data, now) };
      });
    }
  };
}
