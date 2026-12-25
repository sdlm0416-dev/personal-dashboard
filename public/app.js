import { chatAgents, isChatAgent } from './chat-agents.js';
import { setupPlanner } from './planner.js';
import { taskAction } from './task-actions.js';
import { setupAiDashboard } from './ai-dashboard.js';
import { setupAgentCockpit } from './agent-cockpit.js';
import { setupGuild } from './guild.js';
import { guildAreas } from './guild-catalog.js';
import { setupWarehouse } from './warehouse.js';
import { setupResources } from './resources.js';
import { setupResearch } from './research.js';
import { setupResearchHandoffs } from './research-handoffs.js';
import { setupProduction } from './production.js';
import { setupExpedition } from './expedition.js';
import { setupLibrary } from './library.js';
import { setupPending } from './pending.js';
import { setupGlobalSearch } from './global-search.js';
import { setupSchedules } from './schedules.js';
import { scenes, pageScenes, sceneHref, viewHref, setupScenes } from './guild-scenes.js';
import { applyGuildTheme, setupDialogObjects } from './guild-art.js';
import { setupDraftGuard, surfaces } from './guild-work.js';

const byId = id => document.getElementById(id);
const titles = { today: '公會大廳', ...guildAreas, church: '教會', pending: '待處理事項', schedules: '排程', search: '全域搜尋', calendar: '行事曆', memo: '備忘錄', library: '圖書館', warehouse: '倉庫', expedition: '遠征', 'katago-go': 'KataGo 圍棋', tarot: '塔羅牌桌', 'ai-dashboard': 'AI 儀表板', recurring: '固定任務', history: '歷史紀錄', settings: '設定與資料' };
const standalonePages = ['pending', 'search', 'schedules', 'katago-go', 'tarot'];
const importanceLabels = { low: '低', normal: '普通', high: '高' };
const questions = {
  start: '今天使用工作台後，是否更容易開始任務？',
  motivation: '今天的遊戲化回饋是否提高了行動意願？',
  effort: '今天管理任務的負擔是否在可接受範圍？'
};
const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full' });
const timeFormat = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
const scoutPixels = [
  '..............',
  '....hhhh......',
  '...hbbbbhh....',
  '..hbbbbbbbh...',
  '..hbhhbbhhh...',
  '...hsessesh...',
  '....ssssss....',
  '.....ssss.....',
  '....ggcgg.....',
  '...gggcggg....',
  '..hgpgcgsg....',
  '..hgggogg.....',
  '..hggggggg....',
  '...ppp.ppp....',
  '...pp..pp.....',
  '..hhh..hhh....'
];
const scoutColors = { h: '#241810', b: '#896145', s: '#eec695', e: '#241810', g: '#52624a', c: '#899567', p: '#423733', o: '#d19a50' };
let state;
let stateRevision = 0;
let observedDate;
let page;
let route;
let historyDate;
let reviewDraft = {};
let busy = false;
let polling = false;
let editorContext;
let feedbackTimer;

const showingPlanner = () => page === 'calendar' || page === 'memo';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, handler, className = 'quiet', id) {
  const node = element('button', text, 'button ' + className);
  node.type = 'button';
  if (id) node.id = id;
  node.addEventListener('click', handler);
  return node;
}

function setError(message = '', target = 'error') {
  const node = byId(target);
  node.textContent = message;
  node.hidden = !message;
}

function feedback(message) {
  const node = byId('feedback');
  window.clearTimeout(feedbackTimer);
  node.textContent = message;
  feedbackTimer = window.setTimeout(() => { node.textContent = ''; }, 3600);
}

async function request(path, options) {
  let response;
  try {
    response = await fetch(path, { ...options, cache: 'no-store' });
  } catch {
    throw new Error('無法連線。請確認本機工作台仍在執行。');
  }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? '操作失敗。'), { status: response.status });
  return result;
}

function reportLoadFailure(error) {
  setError(error.message);
  byId('loading').hidden = true;
}

function applyState(next, resetDraft = false) {
  if (!state || next.date !== state.date || resetDraft) reviewDraft = { ...next.reviews[0].ratings };
  state = next;
  observedDate = state.date;
  render();
}

async function refreshToday(resetDraft = true) {
  const revision = stateRevision;
  let next;
  try {
    next = await request('/api/today');
  } catch (error) {
    if (error.status === 500) {
      observedDate = (await request('/api/day')).date;
      state = undefined;
      byId('today-content').hidden = true;
      if (byId('editor').open) byId('editor').close();
      planner.closeDialogs();
    }
    throw error;
  }
  if (revision !== stateRevision) return;
  if (state && next.date !== state.date) {
    if (byId('editor').open) byId('editor').close();
    planner.closeDialogs();
  }
  applyState(next, resetDraft);
}

async function refresh() {
  if (!page) return sceneShell.refresh();
  if (page === 'pending') return pending.refresh();
  if (page === 'search') return globalSearch.search();
  if (page === 'schedules') return schedules.refresh();
  await refreshToday();
  if (page === 'history') await loadHistory();
  if (showingPlanner()) await planner.refresh();
  if (page === 'ai-dashboard') await aiDashboard.refresh();
  if (page === 'warehouse') await refreshWarehouse();
  if (page === 'expedition') await expedition.refresh();
  if (page === 'library') await library.refresh();
  if (page === 'mine' && !byId('mine-research').hidden) await research.refresh();
  if (page === 'forge') await refreshForge();
  if (Object.hasOwn(guildAreas, page)) await guild.refresh();
}

async function perform(operation, target = 'error') {
  if (busy) return false;
  busy = true;
  setError('', target);
  try {
    await operation();
    return true;
  } catch (error) {
    try {
      if (error.status === 409 && (await request('/api/day')).date !== observedDate) {
        if (state) await refresh();
        else observedDate = (await request('/api/day')).date;
        setError(error.message);
        return false;
      }
    } catch {
      setError('無法更新今日狀態，請重新整理。');
      return false;
    }
    setError(error.message, target);
    return false;
  } finally {
    busy = false;
  }
}

function change(action, details = {}, { message, target, date = state?.date } = {}) {
  if (!state) return false;
  return perform(async () => {
    stateRevision++;
    const previous = state.tasks.find(task => task.id === details.id);
    const next = await request('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, date, ...details })
    });
    const updated = next.tasks.find(task => task.id === details.id);
    stateRevision++;
    applyState(next, action === 'review.save');
    if (previous && !previous.completed && updated?.completed) feedback('已完成「' + updated.name + '」 · +' + updated.earnedXp + ' XP');
    else if (previous?.completed && updated && !updated.completed) feedback('已取消完成 · 撤回 ' + previous.earnedXp + ' XP');
    else if (message) feedback(message);
  }, target);
}

function meter(value, max, label) {
  const node = element('progress');
  node.max = max;
  node.value = value;
  node.setAttribute('aria-label', label);
  return node;
}

function growthScout() {
  const sprite = element('canvas', undefined, 'growth-scout');
  sprite.width = scoutPixels[0].length;
  sprite.height = scoutPixels.length;
  sprite.setAttribute('aria-hidden', 'true');
  const context = sprite.getContext('2d');
  if (context) scoutPixels.forEach((row, y) => Array.from(row).forEach((pixel, x) => {
    if (pixel === '.') return;
    context.fillStyle = scoutColors[pixel];
    context.fillRect(x, y, 1, 1);
  }));
  return sprite;
}

const scout = growthScout();

function renderOverview() {
  const summary = state.reviews[0];
  const progress = element('p', summary.completed + ' / ' + summary.total, 'metric-value numeric');
  progress.append(element('small', ' 項完成'));
  byId('daily-progress').replaceChildren(element('h2', '每日進度'), progress,
    meter(summary.completed, summary.total || 1, '今日完成進度'),
    element('p', summary.rate === null ? '尚未安排任務' : '完成率 ' + percent(summary.rate), 'muted'));

  const { totalXp, level, levelXp, levelGoal } = state.growth;
  const growth = element('p', 'Lv. ' + level, 'metric-value numeric');
  growth.append(element('small', ' · 累積 ' + totalXp + ' XP'));
  const values = element('div', undefined, 'growth-values');
  values.append(growth, meter(levelXp, levelGoal, '升級進度'),
    element('p', '升級進度 ' + levelXp + ' / ' + levelGoal + ' XP', 'muted numeric'));
  const growthBody = element('div', undefined, 'growth-body');
  growthBody.append(scout, values);
  byId('growth').replaceChildren(element('h2', '角色成長'), growthBody);

  const priority = state.tasks.find(task => task.id === state.priorityId);
  const node = byId('priority');
  node.replaceChildren(element('h2', '優先行動'));
  if (!priority) {
    node.append(element('p', state.tasks.length ? '今日任務皆已完成' : '新增任務後顯示建議', 'muted'));
    return;
  }
  node.append(element('strong', priority.name), element('span', state.manualPriority ? '手動指定' : '自動推薦', 'muted'));
  if (state.manualPriority) {
    node.append(button('恢復自動', () => change('priority.set', { id: null }, { message: '已恢復自動推薦' })));
  }
}

function taskText(task, flags = []) {
  const body = element('div', undefined, 'item-body');
  body.append(element('p', task.name, 'item-name'));
  const metadata = [importanceLabels[task.importance] + '重要程度', ...flags].filter(Boolean);
  body.append(element('p', metadata.join(' · '), 'muted'));
  if (task.notes) body.append(element('p', task.notes, 'item-note'));
  return body;
}

function quantityForm(task, historical = false) {
  const form = element('form', undefined, 'quantity-form');
  const id = (historical ? 'history-amount-' : 'amount-') + task.id;
  const label = element('label', '「' + task.name + '」目前數量', 'sr-only');
  label.htmlFor = id;
  const input = element('input');
  Object.assign(input, { id, type: 'number', min: '0', max: '1000000', step: 'any', required: true, value: task.current });
  const save = element('button', '更新', 'button quiet');
  save.type = 'submit';
  save.id = (historical ? 'history-save-' : 'save-') + task.id;
  form.append(label, input, element('span', '/ ' + task.target + ' ' + task.unit, 'muted numeric'), save);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = input.valueAsNumber;
    const changed = await taskAction(form.closest('li'), async () => {
      const result = await change(historical ? 'task.plan.progress' : 'task.progress',
        { id: task.id, current, ...(historical ? { taskDate: task.date, expected: JSON.stringify(task) } : {}) }, { message: '已更新進度' });
      if (result && historical) await loadHistory(task.date).catch(reportLoadFailure);
      return result;
    }, { completed: current >= task.target });
    if (!changed && input.isConnected) input.value = task.current;
  });
  return form;
}

function deleteTaskButton(task, prefix = 'delete-', historical = false) {
  const remove = button('刪除', () => {
    const consequence = task.completed ? ' 這會撤回 ' + task.earnedXp + ' XP。' : '';
    if (window.confirm('刪除「' + task.name + '」？' + consequence)) {
      const row = remove.closest('li');
      void taskAction(row, async () => {
        const result = await change(historical ? 'task.plan.delete' : 'task.delete',
          { id: task.id, confirmCompleted: task.completed, ...(historical ? { taskDate: task.date, expected: JSON.stringify(task) } : {}) }, { message: '已刪除任務' });
        if (result && historical) await loadHistory(task.date).catch(reportLoadFailure);
        return result;
      }, { hide: true });
    }
  }, 'quiet danger', prefix + task.id);
  remove.setAttribute('aria-label', '刪除任務「' + task.name + '」');
  return remove;
}

function taskRow(task, editable = false, historical = false) {
  const row = element('li', undefined, task.completed ? 'item complete' : 'item');
  row.id = (historical ? 'history-task-' : 'task-') + task.id;
  row.tabIndex = -1;
  if ((editable || historical) && task.type === 'check') {
    const check = element('input');
    Object.assign(check, { type: 'checkbox', checked: task.completed, id: (historical ? 'history-check-' : 'check-') + task.id });
    check.setAttribute('aria-label', '完成「' + task.name + '」');
    check.addEventListener('change', async () => {
      const completed = check.checked;
      if (!await taskAction(row, async () => {
        const result = await change(historical ? 'task.plan.check' : 'task.check',
          { id: task.id, completed, ...(historical ? { taskDate: task.date, expected: JSON.stringify(task) } : {}) });
        if (result && historical) await loadHistory(task.date).catch(reportLoadFailure);
        return result;
      }, { completed })) check.checked = task.completed;
    });
    row.append(check);
  }
  const started = task.type === 'quantity' && task.current > 0;
  const flags = [task.recurringId ? '固定任務' : task.continuedFrom ? '延續任務' : null];
  if (!editable && !historical && task.type === 'quantity') flags.push(task.current + ' / ' + task.target + ' ' + task.unit);
  const body = taskText(task, flags);
  const status = element('p', task.completed ? '完成 · +' + task.earnedXp + ' XP' : (started ? '進行中' : '待辦'), 'guild-task-state');
  status.dataset.state = task.completed ? 'complete' : (started ? 'started' : 'ready');
  body.append(status);
  if ((editable || historical) && task.type === 'quantity') body.append(quantityForm(task, historical));
  row.append(body);
  if (editable) {
    const controls = element('div', undefined, 'item-controls');
    if (!task.completed && task.id !== state.priorityId) {
      controls.append(button('設為優先', () => change('priority.set', { id: task.id }, { message: '已指定優先任務' }), 'quiet', 'priority-' + task.id));
    } else if (!task.completed && !state.manualPriority) {
      controls.append(button('固定優先', () => change('priority.set', { id: task.id }, { message: '已指定優先任務' }), 'quiet', 'priority-' + task.id));
    }
    controls.append(button('編輯', () => openEditor('task.edit', task), 'quiet', 'edit-' + task.id),
      deleteTaskButton(task));
    row.append(controls);
  } else if (historical) {
    const controls = element('div', undefined, 'item-controls');
    controls.append(button('詳情', () => planner.openDetail({ kind: 'task', id: task.id })),
      button('編輯', () => openEditor('task.plan.edit', task, task.date)), deleteTaskButton(task, 'history-delete-', true));
    if (task.recurringId) controls.append(plannerLink('recurring', task.recurringId, '值勤簿'));
    row.append(controls);
  }
  return row;
}

function renderTasks() {
  byId('task-list').replaceChildren(...state.tasks.map(task => taskRow(task, true)));
  byId('task-empty').hidden = state.tasks.length > 0;
  byId('task-count').textContent = state.tasks.length + ' 項';
  byId('carry-panel').hidden = !state.carryable.length;
  byId('carry-list').replaceChildren(...state.carryable.map(task => {
    const node = element('li', undefined, 'item');
    node.append(taskText(task), button('延續至今日', () => change('task.continue', { id: task.id }, { message: '已加入今日任務' })));
    return node;
  }));
}

const percent = rate => Math.round(rate * 100) + '%';

function summaryPanel(summary, includeRatings = false) {
  const list = element('dl', undefined, 'stat-list numeric');
  const completion = summary.firstCompletion ? new Date(summary.firstCompletion) : null;
  const completionDay = completion ? [completion.getFullYear(), String(completion.getMonth() + 1).padStart(2, '0'),
    String(completion.getDate()).padStart(2, '0')].join('-') : '';
  const stats = [
    ['任務總數', summary.total],
    ['完成數量', summary.completed],
    ['完成率', summary.rate === null ? '—' : percent(summary.rate)],
    ['首次有效完成', completion ? (completionDay === summary.date ? '' : completionDay + ' ') + timeFormat.format(completion) : '—'],
    ['該日任務 XP', summary.xp]
  ];
  if (includeRatings) {
    for (const [key, question] of Object.entries(questions)) {
      if (summary.ratings[key]) stats.push([question, summary.ratings[key] + ' / 5']);
    }
  }
  for (const [label, value] of stats) list.append(element('dt', label), element('dd', value));
  return list;
}

function renderReview() {
  byId('review-stats').replaceChildren(summaryPanel(state.reviews[0]));
  byId('review-fields').replaceChildren(...Object.entries(questions).map(([key, question]) => {
    const row = element('div', undefined, 'rating-row');
    const label = element('label', question);
    const select = element('select');
    select.id = 'rating-' + key;
    label.htmlFor = select.id;
    select.append(new Option('未填', ''), ...[1, 2, 3, 4, 5].map(score => new Option(score, score)));
    select.value = reviewDraft[key] ?? '';
    select.addEventListener('change', () => {
      if (select.value) reviewDraft[key] = Number(select.value);
      else delete reviewDraft[key];
    });
    row.append(label, select);
    return row;
  }));
  byId('week').replaceChildren(...state.reviews.map(summary => {
    const node = element('div', undefined, 'week-row numeric');
    const day = element('time', summary.date.slice(5).replace('-', '/'));
    day.dateTime = summary.date;
    const status = summary.rate === null ? '無任務紀錄' : summary.completed + '/' + summary.total + ' · ' + percent(summary.rate);
    const last = summary.rate !== null ? summary.xp + ' XP' : Object.keys(summary.ratings).length ? '已評分' : '—';
    node.append(day, element('span', status, 'muted'), element('span', last, 'gold'));
    return node;
  }));
}

function renderRecurring() {
  byId('recurring-empty').hidden = state.recurringTasks.length > 0;
  byId('recurring-list').replaceChildren(...state.recurringTasks.map(task => {
    const row = element('li', undefined, 'item');
    row.id = 'template-' + task.id;
    row.tabIndex = -1;
    const availability = task.active ? '啟用中 · 自 ' + task.firstDate + ' 起' : '已停用';
    const quantity = task.type === 'quantity' ? '目標 ' + task.target + ' ' + task.unit : '一般勾選';
    const schedule = task.schedule ?? { frequency: 'daily' };
    const cycle = schedule.frequency === 'weekly' ? '每週 ' + schedule.days.map(day => '日一二三四五六'[day]).join('、') :
      schedule.frequency === 'monthly' ? '每月 ' + schedule.day + ' 日' : '每日';
    const applied = state.tasks.some(instance => instance.recurringId === task.id) || state.generatedToday?.includes(task.id);
    row.append(taskText(task, ['範本', availability, cycle, quantity, 'XP ' + ({ low: 5, normal: 10, high: 20 })[task.importance]]));
    const controls = element('div', undefined, 'item-controls');
    controls.append(button('編輯', () => openEditor('recurring.edit', task), 'quiet', 'edit-recurring-' + task.id));
    const apply = button(applied ? '今日已套用' : '立即套用至今日', () =>
      void taskAction(row, () => change('recurring.apply.today', { id: task.id }, { message: '已套用至今日' })));
    apply.disabled = Boolean(applied);
    controls.append(apply);
    if (task.active) {
      controls.append(button('停用', () => {
          if (window.confirm('停用「' + task.name + '」？既有任務仍會保留。')) {
            void change('recurring.disable', { id: task.id }, { message: '已停用固定任務' });
          }
        }, 'quiet danger', 'disable-' + task.id));
    } else {
      controls.append(button('啟用', () => void taskAction(row, () => change('recurring.enable', { id: task.id }, { message: '已啟用固定任務' }))));
    }
    controls.append(button('刪除', () => {
      if (window.confirm('刪除固定任務「' + task.name + '」？將停止生成，已建立的任務與 XP 會保留。')) {
        void change('recurring.delete', { id: task.id }, { message: '已刪除固定任務' });
      }
    }, 'quiet danger', 'delete-recurring-' + task.id));
    row.append(controls);
    return row;
  }));
}

function showDate(date) {
  byId('date-label').textContent = dateFormat.format(new Date(date + 'T12:00:00'));
}

function render() {
  const focused = document.activeElement?.id;
  showDate(state.date);
  byId('history-date').max = state.reviews[1].date;
  byId('today-content').hidden = false;
  byId('capacity-warning').hidden = !state.capacityReached;
  byId('loading').hidden = true;
  renderOverview();
  renderTasks();
  renderReview();
  renderRecurring();
  if (page === 'bounty') renderBoardTasks();
  if (focused && document.activeElement === document.body) byId(focused)?.focus({ preventScroll: true });
}

function renderBoardTasks() {
  const rows = state.tasks.map(task => {
    const row = element('li');
    const link = element('a', task.name);
    const url = new URL(viewHref('today', { from: route.from }), location.href);
    url.searchParams.set('pending-item', task.id);
    url.searchParams.set('action', 'board-task');
    link.href = url.href;
    link.dataset.guildRoute = '';
    link.className = 'poster-title';
    link.title = task.name;
    const controls = element('div', undefined, 'poster-actions');
    const edit = button('編輯', () => openEditor('task.edit', task), 'quiet', 'board-edit-' + task.id);
    const remove = deleteTaskButton(task, 'board-delete-');
    edit.setAttribute('aria-label', '編輯任務「' + task.name + '」');
    controls.append(edit, remove);
    row.className = 'notice-poster';
    row.append(element('span', task.completed ? '已完成' : '待辦', 'poster-type'), link, controls);
    return row;
  });
  byId('guild-board-tasks').replaceChildren(...(rows.length ? rows : [element('li', '今天尚未安排任務。')]));
}

let historyRequestId = 0;
async function loadHistory(selected = historyDate) {
  const sequence = ++historyRequestId;
  const result = await request('/api/history' + (selected ? '?date=' + encodeURIComponent(selected) : ''));
  if (sequence !== historyRequestId) return;
  historyDate = selected;
  byId('history-date').value = result.date ?? '';
  const dates = byId('recorded-dates');
  dates.replaceChildren(new Option('選擇日期', ''), ...result.dates.map(date => new Option(date, date)));
  dates.value = result.dates.includes(result.date) ? result.date : '';
  dates.disabled = result.dates.length === 0;
  byId('history-stats').replaceChildren(...(result.summary ? [summaryPanel(result.summary, true)] : []));
  byId('history-list').replaceChildren(...result.tasks.map(task => taskRow(task, false, true)));
  const noRecord = byId('history-empty');
  noRecord.hidden = result.tasks.length > 0;
  noRecord.textContent = result.date ? '這天沒有任務紀錄。' : '尚未有過去日期的紀錄。';
}

function toggleQuantity() {
  const quantity = byId('type').value === 'quantity';
  byId('quantity-fields').hidden = !quantity;
  for (const id of ['target', 'unit']) {
    byId(id).required = quantity;
    byId(id).disabled = !quantity;
  }
}

function openEditor(action, task, taskDate) {
  if (!state || busy) return;
  editorContext = { action, date: state.date, task, taskDate, requestId: task ? undefined : crypto.randomUUID() };
  byId('editor-form').reset();
  byId('editor-title').textContent = ({
    'task.create': '新增任務', 'task.edit': '編輯任務',
    'task.plan.create': '新增任務', 'task.plan.edit': '編輯任務',
    'recurring.create': '新增固定任務', 'recurring.edit': '編輯固定任務'
  })[action];
  byId('name').value = task?.name ?? (action === 'task.create' ? byId('quick-name').value : '');
  byId('notes').value = task?.notes ?? '';
  byId('importance').value = task?.importance ?? 'normal';
  byId('type').value = task?.type ?? 'check';
  byId('target').value = task?.target ?? '';
  byId('unit').value = task?.unit ?? '';
  byId('include-today').hidden = action !== 'recurring.create';
  const template = action.startsWith('recurring.');
  byId('recurring-schedule-fields').hidden = !template;
  const schedule = task?.schedule ?? { frequency: 'daily' };
  byId('recurring-frequency').value = schedule.frequency;
  byId('recurring-month-day').value = schedule.day ?? 1;
  for (const input of byId('recurring-weekdays').querySelectorAll('input')) input.checked = schedule.days?.includes(Number(input.value)) ?? false;
  toggleRecurringSchedule();
  const dateInput = byId('task-date');
  byId('task-date-field').hidden = !taskDate;
  dateInput.removeAttribute('min');
  dateInput.value = taskDate ?? '';
  dateInput.disabled = !taskDate || Boolean(task?.completed || task?.recurringId || task?.continuedFrom);
  dateInput.required = Boolean(taskDate) && !dateInput.disabled;
  setError('', 'editor-error');
  toggleQuantity();
  byId('editor').showModal();
  byId('name').focus();
}

const planner = setupPlanner({
  byId, element, button, request, change, perform, setError, openEditor, getToday: () => state?.date, linkTo: plannerLink,
  onChanged: async () => { if (page === 'history') await loadHistory().catch(reportLoadFailure); }
});
function toggleRecurringSchedule() {
  const frequency = byId('recurring-frequency').value;
  byId('recurring-weekdays').hidden = frequency !== 'weekly';
  byId('recurring-month-day-field').hidden = frequency !== 'monthly';
  byId('recurring-month-day').disabled = frequency !== 'monthly';
  byId('recurring-month-day').required = frequency === 'monthly';
}
byId('recurring-frequency').addEventListener('change', toggleRecurringSchedule);
function plannerLink(view, id, label, close, date) {
  const link = element('a', label, 'button quiet cross-page-link');
  const url = new URL(viewHref(view, { from: route?.from ?? 'hall', action: view === 'recurring' ? 'template-edit' : undefined }), location.href);
  url.searchParams.set('pending-item', id);
  url.searchParams.set('return-view', page ?? 'calendar');
  const returnDate = page === 'history' ? historyDate : showingPlanner() ? planner.getSelected() : null;
  if (returnDate) url.searchParams.set('return-date', returnDate);
  if (date) url.searchParams.set('date', date);
  link.href = url.href;
  link.dataset.guildRoute = '';
  if (close) link.addEventListener('click', close);
  return link;
}
const aiDashboard = setupAiDashboard({ request, element });
const navigateCockpit = setupAgentCockpit(request, element, viewHref);
const library = setupLibrary({ byId, request, element, button, setError });
const resources = setupResources({ byId, request, element, button, setError,
  onDelete: () => { if (page === 'search') void globalSearch.search(); }
});
const research = setupResearch({
  byId, request, element, button, setError, library, resources, startHandoff: entry => handoffs.start(entry)
});
const handoffs = setupResearchHandoffs({
  byId, request, element, button, setError, openSource: research.openSource,
  startProduction: (...args) => production.start(...args),
  showForge: () => {
    openRoute(viewHref('forge', { from: 'forge', tab: 'handoffs' }));
  }
});
const production = setupProduction({
  byId, request, element, button, setError,
  openVersionTransfer: resources.openVersionTransfer,
  showList: () => selectForgeView('production'),
  openResearch: research.openSource,
  openSource: record => {
    selectForgeView('handoffs');
    handoffs.showRecord(record);
  }
});
const forgeViews = { handoffs, production };
let forgeView = 'handoffs';
const refreshForge = () => forgeViews[forgeView].refresh();

function renderForgeViews() {
  byId('forge-entries').hidden = page !== 'forge';
  for (const key of Object.keys(forgeViews)) {
    byId('forge-' + key).hidden = page !== 'forge' || key !== forgeView;
    byId('forge-' + key + '-entry').setAttribute('aria-pressed', String(key === forgeView));
  }
}

function selectForgeView(view) {
  forgeView = view;
  const url = new URL(location.href);
  url.searchParams.set('tab', view);
  history.replaceState(history.state, '', url);
  renderForgeViews();
  void refreshForge();
}

for (const key of Object.keys(forgeViews)) {
  byId('forge-' + key + '-entry').addEventListener('click', () => openRoute(viewHref('forge', { from: route.from, tab: key }), false));
}

const guild = setupGuild({ byId, request, element, button, refreshResearch: research.refresh });
const warehouse = setupWarehouse({ byId, request, element, button, setError });
const warehouseViews = [
  { tab: 'reviews', panel: byId('warehouse-reviews'), entry: byId('warehouse-reviews-entry'), refresh: warehouse.refresh },
  { tab: 'resources', panel: byId('warehouse-resources'), entry: byId('warehouse-resources-entry'), refresh: resources.refresh }
];
const refreshWarehouse = () => warehouseViews.find(view => !view.panel.hidden).refresh();
for (const view of warehouseViews) {
  view.entry.addEventListener('click', () => openRoute(viewHref('warehouse', { from: route.from, tab: view.tab }), false));
}
for (const tab of ['research', 'simulation']) {
  byId('mine-' + tab + '-entry').addEventListener('click', () => openRoute(viewHref('mine', { from: route.from, tab }), false));
}

function renderWarehouseView(tab) {
  const selected = warehouseViews.find(view => view.tab === tab) ?? warehouseViews[0];
  for (const view of warehouseViews) {
    view.panel.hidden = view !== selected;
    view.entry.setAttribute('aria-pressed', String(view === selected));
  }
}
const expedition = setupExpedition({ byId, request, element, button, setError,
  onRecordsChanged: () => refreshToday(false).catch(reportLoadFailure) });
let goMount;
let goPending;
let goSaved;

function navigateGo(active) {
  if (!active) {
    goPending = undefined;
    if (goMount) goSaved = goMount.unmount();
    goMount = undefined;
    return;
  }
  if (goMount || goPending) return;

  const container = byId('katago-go');
  container.textContent = '載入圍棋中…';
  const pending = Promise.all([import('/mini-apps/katago-go/app.js'), goSaved]);
  goPending = pending;
  void pending.then(([{ mount }]) => {
    if (goPending !== pending) return;
    container.replaceChildren();
    goMount = mount(container);
  }).catch(() => {
    if (goPending === pending) container.textContent = '無法載入圍棋。請關閉彈窗後重新開啟。';
  }).finally(() => {
    if (goPending === pending) goPending = undefined;
  });
}

async function checkChurch() {
  const check = byId('church-check');
  if (check.disabled) return;
  check.disabled = true;
  byId('church-open').hidden = true;
  byId('church-status').textContent = '正在確認茶館服務…';
  try {
    const { available } = await request('/api/church/status');
    byId('church-open').hidden = !available;
    byId('church-help').hidden = available;
    byId('church-status').textContent = available ? '茶館已開放，請在獨立分頁登入。' : '尚未連上茶館私密服務。';
  } catch {
    byId('church-help').hidden = false;
    byId('church-status').textContent = '無法確認茶館狀態。請重新啟動工作台後再試。';
  } finally {
    check.disabled = false;
  }
}
byId('church-check').addEventListener('click', checkChurch);
window.addEventListener('focus', () => { if (page === 'church') void checkChurch(); });

const pending = setupPending({ byId, request, element, button, change, applyToday: applyState,
  getStateRevision: () => stateRevision, showDate, setError });
const schedules = setupSchedules({ byId, request, element, button, setError });
const globalSearch = setupGlobalSearch({ byId, request, element, button, library, resources, research, route: openRoute });
const sceneShell = setupScenes({ byId, request, element, showDate, openRoute });
const work = byId('guild-work');
const styleWorkObject = setupDialogObjects(work);
const drafts = setupDraftGuard(work, () => window.confirm('這裡有尚未儲存的內容。要離開嗎？'));
const overlayState = 'guildNavigation';
let historyIndex = history.state?.[overlayState]?.index ?? 0;
let routeURL = location.href;
let returnFocus;
let restoreIndex;
history.replaceState({ ...history.state, [overlayState]: { index: historyIndex, sceneIndex: null } }, '', routeURL);
const sharedTools = [...document.querySelectorAll('.guild-tools > a[data-guild-route]')];
for (const link of sharedTools) link.dataset.view = new URL(link.href).searchParams.get('view');

function parseRoute(url) {
  const { searchParams } = new URL(url, location.href);
  const view = searchParams.get('view');
  const scene = searchParams.get('scene');
  const from = searchParams.get('from');
  if (!Object.hasOwn(titles, view)) return { scene: Object.hasOwn(scenes, scene) ? scene : 'hall' };
  const supportsItem = ['today','schedules','recurring','calendar','history'].includes(view) || (Object.hasOwn(guildAreas, view) && view !== 'bounty');
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  return {
    view,
    from: Object.hasOwn(scenes, from) ? from : (pageScenes[view] ?? 'hall'),
    tab: searchParams.get('tab'),
    targetId: supportsItem ? searchParams.get('pending-item') : null,
    entryId: /^[0-9a-f-]{36}$/.test(searchParams.get('item') ?? '') ? searchParams.get('item') : null,
    action: searchParams.get('action'),
    returnView: ['calendar','memo','history','pending','today'].includes(searchParams.get('return-view')) ? searchParams.get('return-view') : null,
    date: validDate(searchParams.get('date')) ? searchParams.get('date') : null,
    returnDate: validDate(searchParams.get('return-date')) ? searchParams.get('return-date') : null
  };
}

function navigate(next, focus = true, trigger) {
  const previous = page;
  const previousRoom = route?.scene ?? route?.from;
  route = next;
  page = next.view;
  const { targetId } = next;
  if (previous === 'pending' && page !== 'pending') pending.leave();
  if (previous === 'schedules' && page !== 'schedules') schedules.leave();
  byId('pending-return').hidden = !targetId;
  for (const key of Object.keys(titles)) {
    if (!Object.hasOwn(guildAreas, key)) byId(key).hidden = key !== page;
  }
  guild.navigate(Object.hasOwn(guildAreas, page) ? page : undefined, targetId, next.tab, next.action);
  const scene = next.scene ?? next.from;
  const artRoom = page === 'history' ? scene : (pageScenes[page] ?? scene);
  applyGuildTheme(document.body, scene);
  applyGuildTheme(work, artRoom, page);
  work.dataset.guildView = page ?? '';
  work.dataset.surface = page === 'bounty' && scene === 'office' ? 'map' : surfaces[page] ?? '';
  styleWorkObject(page);
  const fromBoard = next.action === 'board-task';
  const returnView = fromBoard ? 'bounty' : next.returnView ?? 'pending';
  const returnUrl = new URL(viewHref(returnView, { from: scene }), location.href);
  if (next.returnDate) returnUrl.searchParams.set('date', next.returnDate);
  byId('pending-return').href = returnUrl.href;
  byId('pending-return').textContent = '返回' + (returnView === 'today' ? '今日任務' : titles[returnView]);
  for (const link of sharedTools) {
    link.href = viewHref(link.dataset.view, { from: scene });
    if (link.dataset.view === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('page-title').textContent = page === 'reception' && next.action === 'chat' && isChatAgent(next.tab)
    ? chatAgents[next.tab].title + ' · 對話任務' : page === 'today' ? '今日任務' : titles[page] ?? '';
  byId('hud-today').href = viewHref('today', { from: scene });
  byId('hud-today').hidden = false;
  setError();
  sceneShell.render(scene);
  if (page) {
    sceneShell.styleWorkMenu(trigger, Boolean(previous && previousRoom === scene && trigger && work.contains(trigger)));
    if (!work.open) work.showModal();
    if (focus) {
      byId('guild-work-content').scrollTop = 0;
      byId('page-title').focus({ preventScroll: true });
    }
  } else {
    if (work.open) {
      work.close();
      void sceneShell.refresh();
    }
    if (focus) {
      (returnFocus?.isConnected && returnFocus.getClientRects().length ? returnFocus : byId('scene-heading')).focus({ preventScroll: true });
    }
    returnFocus = undefined;
  }
  byId('guild-board-task-link').href = viewHref('today', { from: scene });
  if (page === 'bounty' && state) renderBoardTasks();
  if (page === 'forge') forgeView = next.tab === 'production' ? 'production' : 'handoffs';
  renderForgeViews();
  expedition.navigate(page === 'expedition', next.action === 'plan');
  navigateGo(page === 'katago-go');
  if (page === 'tarot') {
    const frame = byId('tarot-table');
    if (!frame.hasAttribute('src')) frame.src = frame.dataset.src;
  }
  navigateCockpit(page === 'ai-dashboard');
  if (page === 'church') void checkChurch();
  if (!page) return;

  // The scene uses a read-only summary. Full task pages retain their daily task generation.
  if (!standalonePages.includes(page) && (!state || page === 'today' || page === 'settings')) {
    refreshToday().then(() => {
      if (route !== next) return;
      if (page === 'today' && targetId) (byId('check-' + targetId) ?? byId('amount-' + targetId) ?? byId('task-' + targetId))?.focus();
      if (page === 'recurring' && targetId) focusTemplate(next);
      if (page === 'today' && next.action === 'task') openEditor('task.create');
      if (showingPlanner()) return planner.refresh().then(() => {
        if (route === next && targetId) byId('entry-calendar-task-' + targetId)?.focus();
      });
    }).catch(error => { if (route === next) reportLoadFailure(error); });
  }
  if (page === 'recurring' && targetId && state) focusTemplate(next);
  if (page === 'history') loadHistory(next.date ?? historyDate).then(() => {
    if (route === next && targetId) byId('history-task-' + targetId)?.focus();
  }).catch(reportLoadFailure);
  if (showingPlanner()) {
    if (next.date) planner.selectDate(next.date);
    planner.refresh().then(() => {
      if (route === next && targetId) byId('entry-calendar-task-' + targetId)?.focus();
    }).catch(reportLoadFailure);
  }
  if (page === 'ai-dashboard') void aiDashboard.refresh();
  if (page === 'warehouse') {
    renderWarehouseView(next.entryId ? 'resources' : next.tab);
    void refreshWarehouse();
    if (next.entryId) void resources.openDetail(next.entryId);
  }
  if (page === 'library') {
    void library.refresh();
    if (next.entryId) void library.openDetail(next.entryId);
  }
  if (page === 'forge') {
    void refreshForge();
    if (next.entryId && forgeView === 'production') void production.open(next.entryId);
  }
  if (page === 'pending') {
    byId('page-title').focus();
    void pending.enter();
  }
  if (page === 'search') globalSearch.focus();
  if (page === 'schedules') void schedules.enter(targetId);
  const focusTarget = next.action === 'chat' && page === 'reception' ? 'guild-chat-input' : next.action === 'commission' ? (page === 'reception' ? 'guild-chat-input' : 'guild-commission-form')
    : next.action === 'history' ? 'guild-history-title' : null;
  if (Object.hasOwn(guildAreas, page) && focusTarget) {
    const node = byId(focusTarget);
    node.tabIndex = -1;
    node.focus();
  }
}

function focusTemplate(next) {
  const template = state?.recurringTasks.find(task => task.id === next.targetId);
  if (!template) return;
  byId('template-' + template.id)?.focus();
  if (next.action === 'template-edit' && !byId('editor').open) openEditor('recurring.edit', template);
}

function mayChangeRoute() {
  return [...document.querySelectorAll('dialog[open]')].reverse().every(layer => drafts.mayLeave(layer));
}

function openRoute(href, focus = true, { trigger, replace = false, approved = false } = {}) {
  const url = new URL(href, location.href);
  const next = parseRoute(url);
  const changed = url.href !== location.href;
  if (changed && !approved && !mayChangeRoute()) return;
  if (!work.open && next.view) returnFocus = sceneShell.dismiss() ?? trigger ?? document.activeElement;
  else sceneShell.dismiss();
  if (changed) {
    const sceneIndex = next.view ? (route?.view ? history.state?.[overlayState]?.sceneIndex : historyIndex) : null;
    if (!replace) historyIndex++;
    history[replace ? 'replaceState' : 'pushState']({ [overlayState]: { index: historyIndex, sceneIndex } }, '', url);
    routeURL = url.href;
    drafts.discard(work);
  }
  navigate(next, focus, trigger);
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[data-guild-route]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openRoute(link.href, true, { trigger: link });
});
function closeWork() {
  if (!drafts.mayLeave(work)) return;
  drafts.discard(work);
  const sceneIndex = history.state?.[overlayState]?.sceneIndex;
  if (Number.isInteger(sceneIndex) && sceneIndex < historyIndex) history.go(sceneIndex - historyIndex);
  else openRoute(sceneHref(route.from), true, { replace: true, approved: true });
}

byId('guild-work-close').addEventListener('click', closeWork);
work.addEventListener('cancel', event => {
  event.preventDefault();
  closeWork();
});
window.addEventListener('popstate', event => {
  const targetIndex = event.state?.[overlayState]?.index;
  if (restoreIndex === targetIndex && restoreIndex !== undefined) {
    restoreIndex = undefined;
    return;
  }
  if (!mayChangeRoute()) {
    if (Number.isInteger(targetIndex) && targetIndex !== historyIndex) {
      restoreIndex = historyIndex;
      history.go(historyIndex - targetIndex);
    } else {
      history.pushState({ [overlayState]: { index: historyIndex, sceneIndex: null } }, '', routeURL);
    }
    return;
  }
  historyIndex = targetIndex ?? historyIndex;
  routeURL = location.href;
  for (const layer of document.querySelectorAll('dialog[open]')) {
    drafts.discard(layer);
    if (layer !== work) layer.close();
  }
  navigate(parseRoute(location.href));
});
navigate(parseRoute(location.href), false);

byId('refresh').addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  setError();
  try {
    await refresh();
  } catch (error) {
    reportLoadFailure(error);
  } finally {
    busy = false;
  }
});
byId('task-details').addEventListener('click', () => openEditor('task.create'));
byId('add-recurring').addEventListener('click', () => openEditor('recurring.create'));
byId('close-editor').addEventListener('click', () => byId('editor').close());
byId('type').addEventListener('change', toggleQuantity);
let quickCreate;
byId('quick-add').addEventListener('submit', async event => {
  event.preventDefault();
  const name = byId('quick-name');
  if (quickCreate?.name !== name.value || quickCreate?.date !== state?.date) {
    quickCreate = { name: name.value, date: state?.date, id: crypto.randomUUID() };
  }
  if (await change('task.create', { content: { name: name.value }, requestId: quickCreate.id }, { message: '已新增任務' })) {
    quickCreate = undefined;
    name.value = '';
    name.focus();
  }
});
byId('editor-form').addEventListener('submit', async event => {
  event.preventDefault();
  const { action, date, task, taskDate, requestId } = editorContext;
  const content = Object.fromEntries(new FormData(event.currentTarget));
  delete content.includeToday;
  if (content.type === 'quantity') content.target = Number(content.target);
  const details = { content };
  if (task) details.id = task.id;
  if (requestId && ['task.create','task.plan.create','recurring.create'].includes(action)) details.requestId = requestId;
  if (task && ['task.plan.edit','recurring.edit'].includes(action)) details.expected = JSON.stringify(task);
  if (taskDate) details.taskDate = byId('task-date').value;
  if (action === 'recurring.create') details.includeToday = byId('include-input').checked;
  if (action.startsWith('recurring.')) {
    const frequency = byId('recurring-frequency').value;
    details.schedule = frequency === 'weekly' ? { frequency, days: [...byId('recurring-weekdays').querySelectorAll('input:checked')].map(input => Number(input.value)) } :
      frequency === 'monthly' ? { frequency, day: byId('recurring-month-day').valueAsNumber } : { frequency };
  }
  if (await change(action, details, { message: '已儲存任務', target: 'editor-error', date })) {
    byId('editor').close();
    if (action === 'task.create') byId('quick-name').value = '';
    if (taskDate) {
      if (page === 'history') await loadHistory(historyDate ?? taskDate).catch(reportLoadFailure);
      else { planner.selectDate(details.taskDate); await planner.refresh().catch(reportLoadFailure); }
    } else if (task) {
      byId((page === 'bounty' ? 'board-edit-' : action === 'task.edit' ? 'edit-' : 'edit-recurring-') + task.id)?.focus();
    }
  }
});
byId('review-form').addEventListener('submit', event => {
  event.preventDefault();
  void change('review.save', { ratings: reviewDraft }, { message: '已儲存今日評分' });
});
byId('history-form').addEventListener('submit', event => {
  event.preventDefault();
  setError();
  loadHistory(byId('history-date').value).catch(reportLoadFailure);
});
byId('recorded-dates').addEventListener('change', event => {
  setError();
  if (event.target.value) loadHistory(event.target.value).catch(reportLoadFailure);
});
byId('restore-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = byId('restore-file');
  const file = input.files[0];
  if (!file || !window.confirm('以此備份取代目前資料？系統會先保存目前資料。')) return;
  void perform(async () => {
    if (!observedDate) throw new Error('無法確認目前日期，請先重新整理。');
    if (file.size > 5 * 1024 * 1024) throw new Error('備份超過 5 MiB。');
    await request('/api/restore', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard-Date': observedDate }, body: file
    });
    input.value = '';
    historyDate = undefined;
    feedback('已還原資料，原資料已備份');
    await refresh();
  });
});

async function checkDate() {
  if (!page || page === 'search' || page === 'schedules' || (!state && page !== 'pending') || busy || polling || document.hidden) return;
  polling = true;
  try {
    const { date } = await request('/api/day');
    if (!page || page === 'search' || page === 'schedules' || busy || date === (page === 'pending' ? pending.getDate() : state?.date)) return;
    busy = true;
    try {
      setError();
      await refresh();
    } finally {
      busy = false;
    }
  } catch (error) {
    if (!standalonePages.includes(page)) setError(error.message);
  } finally {
    polling = false;
  }
}

window.setInterval(checkDate, 12000);
window.addEventListener('focus', checkDate);
document.addEventListener('visibilitychange', checkDate);
function refreshVisibleSchedules() {
  if (document.hidden) return;
  if (page === 'pending') void pending.refreshSchedules();
  if (page === 'schedules') void schedules.refresh();
}
window.setInterval(refreshVisibleSchedules, 2000);
window.addEventListener('focus', refreshVisibleSchedules);
document.addEventListener('visibilitychange', refreshVisibleSchedules);
window.addEventListener('pageshow', event => {
  if (event.persisted && page === 'pending') void pending.refresh();
  if (event.persisted && page === 'schedules') void schedules.refresh();
});
