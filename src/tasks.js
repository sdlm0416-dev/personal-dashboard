import { randomUUID } from 'node:crypto';
import { localDate, shiftDate } from './config.js';
import { growth, orderTasks, updateCompletion } from './gamification.js';
import { applyEventAction, monthEntries, plannerItem } from './planner.js';
import { dailySummary, recentReviews } from './review.js';
import { fitsStorageLimit } from './storage.js';
import { fields, InputError, isDate, isRecordId, requireValid, recurringSchedule, taskContent, validateAmount, validateRatings, verifySnapshot } from './validation.js';

function contentOf({ name, notes, importance, type, target, unit }) {
  return type === 'quantity' ? { name, notes, importance, type, target, unit } : { name, notes, importance, type };
}

function createTask(content, date, now, sources = {}) {
  return {
    id: sources.id ?? randomUUID(), date, ...content,
    ...(content.type === 'quantity' ? { current: 0 } : {}),
    completed: false, createdAt: now.toISOString(), completedAt: null, earnedXp: 0,
    recurringId: sources.recurringId ?? null,
    continuedFrom: sources.continuedFrom ?? null
  };
}

function recurringSource(task, index) {
  let source = task;
  while (source) {
    if (source.recurringId) return source.recurringId;
    source = index.get(source.continuedFrom);
  }
  return null;
}

function matchesSchedule(recurring, date) {
  const schedule = recurring.schedule ?? { frequency: 'daily' };
  if (schedule.frequency === 'weekly') return schedule.days.includes(new Date(date + 'T12:00:00Z').getUTCDay());
  if (schedule.frequency === 'monthly') return Number(date.slice(8)) === schedule.day;
  return true;
}

function applyTemplate(data, recurring, date, now) {
  if (data.settings.generated.some(record => record.date === date && record.recurringId === recurring.id)) return;
  const index = new Map(data.tasks.map(task => [task.id, task]));
  if (data.settings.continued.some(record => record.date === date &&
    recurringSource(index.get(record.sourceId), index) === recurring.id)) return;
  if (recurring.firstDate > date) recurring.firstDate = date;
  data.tasks.push(createTask(contentOf(recurring), date, now, { recurringId: recurring.id }));
  data.settings.generated.push({ date, recurringId: recurring.id });
}

function generateToday(data, today, now) {
  const recorded = new Set(data.settings.generated.filter(record => record.date === today).map(record => record.recurringId));
  const index = new Map(data.tasks.map(task => [task.id, task]));
  const carriedSeries = new Set(data.settings.continued.filter(record => record.date === today)
    .map(record => recurringSource(index.get(record.sourceId), index)));
  for (const recurring of data.recurringTasks) {
    if (!recurring.active || recurring.firstDate > today || !matchesSchedule(recurring, today) || recorded.has(recurring.id) || carriedSeries.has(recurring.id)) continue;
    data.tasks.push(createTask(contentOf(recurring), today, now, { recurringId: recurring.id }));
    data.settings.generated.push({ date: today, recurringId: recurring.id });
  }
}

function tryGenerateToday(data, today, now) {
  const taskCount = data.tasks.length;
  const generatedCount = data.settings.generated.length;
  generateToday(data, today, now);
  if (data.tasks.length === taskCount || fitsStorageLimit(JSON.stringify(data), data)) return true;
  data.tasks.length = taskCount;
  data.settings.generated.length = generatedCount;
  return false;
}

function viewToday(data, today, capacityReached = false) {
  const tasks = orderTasks(data.tasks.filter(task => task.date === today));
  const ids = new Set(data.settings.continued.filter(record => record.date === today).map(record => record.sourceId));
  const activeSeries = new Set(data.settings.generated.filter(record => record.date === today).map(record => record.recurringId));
  const index = new Map(data.tasks.map(task => [task.id, task]));
  const yesterday = shiftDate(today, -1);
  const carryable = data.tasks.filter(task => task.date === yesterday && !task.completed && !ids.has(task.id)
    && !activeSeries.has(recurringSource(task, index)));
  const manual = data.settings.priorities.find(record => record.date === today)?.taskId;
  return {
    date: today, tasks, carryable, recurringTasks: data.recurringTasks,
    generatedToday: [...new Set([...activeSeries, ...data.settings.continued.filter(record => record.date === today)
      .map(record => recurringSource(index.get(record.sourceId), index)).filter(Boolean)])],
    priorityId: manual ?? tasks.find(task => !task.completed)?.id ?? null,
    manualPriority: Boolean(manual),
    growth: growth(data.tasks, data.expedition?.records), reviews: recentReviews(data, today),
    ...(capacityReached ? { capacityReached } : {})
  };
}

function findRecurring(data, id) {
  const recurring = data.recurringTasks.find(entry => entry.id === id);
  if (!recurring) throw new InputError('找不到固定任務範本。', 404);
  return recurring;
}

function canMoveTask(data, task) {
  return !task.completed && !task.recurringId && !task.continuedFrom &&
    !data.settings.continued.some(record => record.sourceId === task.id);
}

function verifyTaskStatus(task, expected) {
  if (expected === undefined) return;
  requireValid(expected && typeof expected === 'object' && !Array.isArray(expected), '任務狀態不符。');
  if (['type', 'completed', 'current', 'target', 'unit'].some(key => expected[key] !== task[key])) {
    throw new InputError('任務狀態已更新，請重新整理後操作。', 409);
  }
}

function addPlannedTask(data, command, date, now) {
  const content = taskContent(command.content);
  if (command.requestId !== undefined) {
    requireValid(isRecordId(command.requestId), '要求識別碼不符。');
    const existing = data.tasks.find(task => task.id === command.requestId);
    if (existing) {
      requireValid(existing.date === date && JSON.stringify(contentOf(existing)) === JSON.stringify(content), '建立要求已用於其他內容。');
      return;
    }
  }
  data.tasks.push(createTask(content, date, now, { id: command.requestId }));
}

function findTodayTask(data, today, id) {
  const task = data.tasks.find(entry => entry.id === id && entry.date === today);
  if (!task) throw new InputError('找不到今日任務。', 404);
  return task;
}

function clearPriority(data, today, id) {
  data.settings.priorities = data.settings.priorities.filter(record =>
    record.date !== today || (id !== undefined && record.taskId !== id));
}

function editTask(task, content, now) {
  const current = task.type === 'quantity' ? task.current : Number(task.completed) * (content.target ?? 0);
  Object.assign(task, content);
  if (content.type === 'quantity') {
    task.current = current;
    updateCompletion(task, task.current >= task.target, now);
  } else {
    delete task.target;
    delete task.unit;
    delete task.current;
  }
}

function removeTask(data, task, confirmCompleted) {
  requireValid(typeof confirmCompleted === 'boolean', '任務刪除確認格式不符。');
  if (task.completed && !confirmCompleted) throw new InputError('此任務已完成，請確認刪除與撤回 XP。', 409);
  // Keep already-created continuations and their generation deduplication when deleting a source.
  const index = new Map(data.tasks.map(entry => [entry.id, entry]));
  const series = recurringSource(task, index);
  for (const record of data.settings.continued.filter(entry => entry.sourceId === task.id)) {
    const copy = data.tasks.find(entry => entry.date === record.date && entry.continuedFrom === task.id);
    if (series) data.settings.generated.push({ date: record.date, recurringId: series });
    if (copy) {
      copy.continuedFrom = null;
      copy.recurringId = series;
    }
  }
  data.settings.continued = data.settings.continued.filter(entry => entry.sourceId !== task.id);
  data.tasks = data.tasks.filter(entry => entry !== task);
  clearPriority(data, task.date, task.id);
}

function requirePlanningDate(date) {
  requireValid(isDate(date), '請選擇有效的任務日期。');
}

function applyAction(data, command, today, now) {
  switch (command.action) {
    case 'task.create': {
      fields(command, ['action', 'date', 'content'], ['requestId']);
      addPlannedTask(data, command, today, now);
      break;
    }
    case 'task.edit': {
      fields(command, ['action', 'date', 'id', 'content']);
      editTask(findTodayTask(data, today, command.id), taskContent(command.content), now);
      break;
    }
    case 'task.delete': {
      fields(command, ['action', 'date', 'id', 'confirmCompleted']);
      removeTask(data, findTodayTask(data, today, command.id), command.confirmCompleted);
      break;
    }
    case 'task.plan.create': {
      fields(command, ['action', 'date', 'taskDate', 'content'], ['requestId']);
      requirePlanningDate(command.taskDate);
      addPlannedTask(data, command, command.taskDate, now);
      break;
    }
    case 'task.plan.edit': {
      fields(command, ['action', 'date', 'id', 'taskDate', 'content'], ['expected']);
      const task = plannerItem(data, 'task', command.id);
      verifySnapshot(task, command.expected);
      requirePlanningDate(command.taskDate);
      if (task.date !== command.taskDate) {
        requireValid(canMoveTask(data, task), '已完成、固定或有延續關聯的任務日期不可移動。');
        clearPriority(data, task.date, task.id);
        task.date = command.taskDate;
      }
      const content = taskContent(command.content);
      editTask(task, content, now);
      if (task.completed) clearPriority(data, task.date, task.id);
      break;
    }
    case 'task.plan.delete': {
      fields(command, ['action', 'date', 'id', 'confirmCompleted'], ['taskDate','expected','expectedStatus']);
      const task = plannerItem(data, 'task', command.id);
      verifySnapshot(task, command.expected);
      verifyTaskStatus(task, command.expectedStatus);
      if (command.taskDate !== undefined && task.date !== command.taskDate) throw new InputError('任務日期已變更，請重新選取。', 409);
      removeTask(data, task, command.confirmCompleted);
      break;
    }
    case 'task.plan.move': {
      fields(command, ['action','date','id','taskDate','newDate']);
      const task = plannerItem(data, 'task', command.id);
      requirePlanningDate(command.newDate);
      if (task.date !== command.taskDate) throw new InputError('任務日期已變更，請重新選取。', 409);
      requireValid(canMoveTask(data, task), '已完成、固定或有延續關聯的任務日期不可移動。');
      if (task.date !== command.newDate) {
        clearPriority(data, task.date, task.id);
        task.date = command.newDate;
      }
      break;
    }
    case 'task.plan.check':
    case 'task.plan.progress': {
      const isCheck = command.action === 'task.plan.check';
      fields(command, ['action', 'date', 'id', 'taskDate', isCheck ? 'completed' : 'current'], ['expected','expectedStatus']);
      const task = plannerItem(data, 'task', command.id);
      verifySnapshot(task, command.expected);
      verifyTaskStatus(task, command.expectedStatus);
      if (task.date !== command.taskDate) throw new InputError('任務日期已變更，請重新選取。', 409);
      if (isCheck) {
        requireValid(task.type === 'check' && typeof command.completed === 'boolean', '勾選操作不符。');
        updateCompletion(task, command.completed, now);
      } else {
        requireValid(task.type === 'quantity', '此任務沒有數量進度。');
        validateAmount(command.current);
        task.current = command.current;
        updateCompletion(task, task.current >= task.target, now);
      }
      if (task.completed) clearPriority(data, task.date, task.id);
      break;
    }
    case 'event.create':
    case 'event.edit':
    case 'event.delete': {
      applyEventAction(data, command);
      break;
    }
    case 'task.check': {
      fields(command, ['action', 'date', 'id', 'completed']);
      const task = findTodayTask(data, today, command.id);
      requireValid(task.type === 'check' && typeof command.completed === 'boolean', '勾選操作不符。');
      updateCompletion(task, command.completed, now);
      break;
    }
    case 'task.progress': {
      fields(command, ['action', 'date', 'id', 'current']);
      const task = findTodayTask(data, today, command.id);
      requireValid(task.type === 'quantity', '此任務沒有數量進度。');
      validateAmount(command.current);
      task.current = command.current;
      updateCompletion(task, task.current >= task.target, now);
      break;
    }
    case 'task.continue': {
      fields(command, ['action', 'date', 'id']);
      const source = viewToday(data, today).carryable.find(task => task.id === command.id);
      if (!source) throw new InputError('這項昨日任務已延續或目前無法延續。', 409);
      data.settings.continued.push({ date: today, sourceId: source.id });
      data.tasks.push(createTask(contentOf(source), today, now, { continuedFrom: source.id }));
      break;
    }
    case 'recurring.create': {
      fields(command, ['action', 'date', 'content', 'includeToday'], ['schedule','requestId']);
      requireValid(typeof command.includeToday === 'boolean', '加入今日的設定不符。');
      const content = taskContent(command.content);
      if (command.requestId !== undefined) {
        requireValid(isRecordId(command.requestId), '要求識別碼不符。');
        const previous = data.recurringTasks.find(entry => entry.id === command.requestId);
        if (previous) {
          requireValid(JSON.stringify(contentOf(previous)) === JSON.stringify(content) &&
            JSON.stringify(recurringSchedule(previous.schedule)) === JSON.stringify(recurringSchedule(command.schedule)), '建立要求已用於其他內容。');
          return;
        }
      }
      const recurring = {
        ...content, id: command.requestId ?? randomUUID(), createdAt: now.toISOString(),
        firstDate: command.includeToday ? today : shiftDate(today, 1), active: true,
        ...(command.schedule === undefined ? {} : { schedule: recurringSchedule(command.schedule) })
      };
      data.recurringTasks.push(recurring);
      if (command.includeToday) applyTemplate(data, recurring, today, now);
      break;
    }
    case 'recurring.edit': {
      fields(command, ['action', 'date', 'id', 'content'], ['schedule','expected']);
      const recurring = findRecurring(data, command.id);
      verifySnapshot(recurring, command.expected);
      const { id, createdAt, firstDate, active, schedule } = recurring;
      data.recurringTasks[data.recurringTasks.indexOf(recurring)] = { id, createdAt, firstDate, active, ...taskContent(command.content),
        ...(command.schedule !== undefined ? { schedule: recurringSchedule(command.schedule) } : schedule ? { schedule } : {}) };
      break;
    }
    case 'recurring.delete': {
      fields(command, ['action', 'date', 'id']);
      const index = data.recurringTasks.findIndex(entry => entry.id === command.id);
      if (index < 0) throw new InputError('找不到此固定任務，請重新整理。', 409);
      data.recurringTasks.splice(index, 1);
      data.settings.generated = data.settings.generated.filter(record => record.recurringId !== command.id);
      // Keep generated tasks, including completed XP and continuation chains.
      for (const task of data.tasks) {
        if (task.recurringId === command.id) task.recurringId = null;
      }
      break;
    }
    case 'recurring.disable': {
      fields(command, ['action', 'date', 'id']);
      findRecurring(data, command.id).active = false;
      break;
    }
    case 'recurring.enable': {
      fields(command, ['action','date','id']);
      const recurring = findRecurring(data, command.id);
      recurring.active = true;
      if (recurring.firstDate <= today && matchesSchedule(recurring, today)) applyTemplate(data, recurring, today, now);
      break;
    }
    case 'recurring.apply.today': {
      fields(command, ['action','date','id']);
      applyTemplate(data, findRecurring(data, command.id), today, now);
      break;
    }
    case 'priority.set': {
      fields(command, ['action', 'date', 'id']);
      clearPriority(data, today);
      if (command.id !== null) {
        const task = findTodayTask(data, today, command.id);
        requireValid(!task.completed, '請選擇未完成的任務。');
        data.settings.priorities.push({ date: today, taskId: task.id });
      }
      break;
    }
    case 'review.save': {
      fields(command, ['action', 'date', 'ratings']);
      validateRatings(command.ratings);
      data.dailyReviews = data.dailyReviews.filter(review => review.date !== today);
      if (Object.keys(command.ratings).length) data.dailyReviews.push({ date: today, ratings: command.ratings });
      break;
    }
    default:
      throw new InputError('不支援此操作。');
  }
  const priority = data.settings.priorities.find(record => record.date === today);
  if (priority && data.tasks.find(task => task.id === priority.taskId)?.completed) clearPriority(data, today);
}

export function createDashboard(storage, clock = () => new Date()) {
  return {
    sceneSummary: async () => {
      const data = await storage.read();
      const now = clock();
      const date = localDate(now);
      const tasks = orderTasks(data.tasks.filter(task => task.date === date && !task.completed));
      const reviews = recentReviews(data, date);
      const counts = new Map();
      for (const task of data.aiDashboard?.tasks ?? []) {
        const count = counts.get(task.project) ?? { total: 0, done: 0 };
        count.total++;
        if (task.status === 'done') count.done++;
        counts.set(task.project, count);
      }
      return {
        date,
        tasks: tasks.slice(0, 4)
          .map(({ name, type, current, target, unit }) => ({ name, type, current, target, unit })),
        reviews: reviews.map(({ date, total, completed }) => ({ date, total, completed })),
        projects: (data.aiDashboard?.projects ?? []).map(({ id, name }) =>
          ({ name, ...(counts.get(id) ?? { total: 0, done: 0 }) })),
        dueReminders: (data.schedules ?? []).filter(entry => entry.enabled && Date.parse(entry.scheduledAt) <= now.getTime()).length,
        queuedCommissions: (data.guild?.commissions ?? []).filter(job => job.status === 'queued').length
      };
    },
    plannerMonth: async month => ({ month, entries: monthEntries(await storage.read(), month) }),
    plannerItem: async (kind, id) => plannerItem(await storage.read(), kind, id),
    today: () => storage.transact((data, now) => {
      const today = localDate(now);
      return viewToday(data, today, !tryGenerateToday(data, today, now));
    }),
    pendingTasks: () => storage.transact((data, now) => {
      const today = localDate(now);
      const view = viewToday(data, today, !tryGenerateToday(data, today, now));
      // Only expose the fields needed for the cross-page work list.
      const index = new Map(data.tasks.map(task => [task.id, task]));
      const entries = data.tasks.filter(task => !task.completed).sort((a,b) => a.date.localeCompare(b.date))
        .map(task => ({ id: task.id, date: task.date, name: task.name, type: task.type,
          recurringId: task.recurringId, continuedFrom: task.continuedFrom, templateId: recurringSource(task, index), canMove: canMoveTask(data, task),
          ...(task.type === 'quantity' ? { current: task.current, target: task.target, unit: task.unit } : {}) }));
      return { today: view, entries };
    }),
    change: (command) => storage.transact((data, now) => {
      requireValid(isDate(command?.date) && typeof command.action === 'string', '請提供操作和畫面日期。');
      const today = localDate(now);
      if (command.date !== today) throw new InputError('日期已切換，請在更新後的工作台重新操作。', 409);
      const generated = tryGenerateToday(data, today, now);
      applyAction(data, command, today, now);
      // An action can make room or disable a task whose generation was deferred.
      const capacityReached = !generated && !tryGenerateToday(data, today, now);
      return viewToday(data, today, capacityReached);
    }),
    history: async date => {
      const data = await storage.read();
      const today = localDate(clock());
      const dates = [...new Set([...data.tasks, ...data.dailyReviews].map(record => record.date))]
        .filter(day => day < today).sort().reverse();
      const selected = date ?? dates[0] ?? null;
      requireValid(selected === null || (isDate(selected) && selected < today), '請選擇今天以前的有效日期。');
      if (!selected) return { date: null, dates, tasks: [], summary: null };
      const tasks = orderTasks(data.tasks.filter(task => task.date === selected));
      return {
        date: selected, dates, tasks,
        summary: dailySummary(selected, tasks, data.dailyReviews.find(review => review.date === selected))
      };
    }
  };
}
