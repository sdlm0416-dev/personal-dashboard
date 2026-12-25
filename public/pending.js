import { scheduleTime, setupScheduleCheck } from './schedules.js';
import { taskAction, taskStatus } from './task-actions.js';
import { roles } from './guild-catalog.js';

export function setupPending({ byId, request, element, button, change, applyToday, getStateRevision, showDate, setError }) {
  let refreshId = 0;
  let date;
  let active = false;
  let scheduleRows;

  function row(name, status, view, id, extra = {}, hash = '') {
    const item = element('li', undefined, 'item');
    const body = element('div', undefined, 'item-body');
    const link = element('a', name, 'item-name');
    link.href = '/?' + new URLSearchParams({ view, 'pending-item': id, 'return-view': 'pending', ...extra }) + hash;
    link.dataset.guildRoute = '';
    body.append(link, element('p', status, 'muted'));
    item.append(body);
    return item;
  }
  function tomorrow(value) {
    const day = new Date(value + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0,10);
  }
  function taskRow(task) {
    const isToday = task.date === date;
    const item = row(task.name, task.date + ' · ' + (task.type === 'quantity' ? task.current + ' / ' + task.target + ' ' + task.unit : '未完成'),
      isToday ? 'today' : 'calendar', task.id, isToday ? {} : { date: task.date });
    const actions = element('div', undefined, 'item-controls pending-actions');
    const run = (action, details, hide = false) => void taskAction(item, async () => {
      const result = await change(action, { id: task.id, taskDate: task.date,
        ...(action === 'task.plan.move' ? {} : { expectedStatus: taskStatus(task) }), ...details }, { message: '已更新待處理任務', target: 'pending-tasks-error' });
      if (result && active) await refresh();
      return result;
    }, { hide });
    if (!isToday) actions.append(button('移至今日', () => run('task.plan.move', { newDate: date }), 'quiet'));
    if (task.date !== tomorrow(date)) actions.append(button(task.date > tomorrow(date) ? '改至明天' : '延後明天',
      () => run('task.plan.move', { newDate: tomorrow(date) }), 'quiet'));
    for (const control of actions.querySelectorAll('button')) {
      control.disabled = !task.canMove;
      if (control.disabled) control.title = '固定／延續關聯任務保留原日期。';
    }
    actions.append(button(task.type === 'quantity' ? '達標完成' : '完成', () => run(
      task.type === 'quantity' ? 'task.plan.progress' : 'task.plan.check',
      task.type === 'quantity' ? { current: task.target } : { completed: true }, true)));
    actions.append(button('刪除', () => {
      if (window.confirm('刪除「' + task.name + '」？既有延續副本會保留。')) run('task.plan.delete', { confirmCompleted: false }, true);
    }, 'quiet danger'));
    if (task.templateId ?? task.recurringId) {
      const link = element('a', '值勤簿', 'button quiet');
      link.href = '/?' + new URLSearchParams({ view: 'recurring', 'pending-item': task.templateId ?? task.recurringId, action: 'template-edit', 'return-view': 'pending' });
      link.dataset.guildRoute = '';
      actions.append(link);
    }
    item.append(actions);
    return item;
  }

  const statusLabels = { queued: '排隊中', running: '執行中', scheduled: '等待到期', held: '等待手動繼續',
    failed: '失敗', 'timed-out': '逾時', interrupted: '中斷' };
  async function agentRows(isCurrent) {
    const [guild, adk] = await Promise.all([request('/api/guild'), request('/api/schedules/agent')]);
    if (!isCurrent()) return [];
    const rows = guild.commissions.filter(job => Object.hasOwn(statusLabels, job.status)).map(job => {
      const item = row(job.objective, (roles[job.roleId]?.name ?? job.roleId) + ' · ' + (job.geminiSource ? 'Gemini' : '離線模擬') +
        ' · ' + (guild.paused && job.status === 'queued' ? '佇列已暫停' : statusLabels[job.status]), job.roleId, job.id, { action: 'history' });
      if (job.status === 'failed' && !job.retryOf && !job.geminiSource && !job.productionInput && job.roleId !== 'reception' &&
        !guild.commissions.some(other => other.retryOf === job.id || (other.geminiSource && ['queued', 'running'].includes(other.status)))) {
        item.append(button('重試一次', () => void taskAction(item, async () => {
          if (!window.confirm('重新建立一次本機模擬委託？')) return false;
          try {
            await request('/api/guild', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'commission.retry', id: job.id }) });
            if (active) await refresh();
            return true;
          } catch (error) { setError(error.message, 'pending-commissions-error'); return false; }
        })));
      }
      if (guild.paused && job.status === 'queued' && !job.geminiSource &&
        !guild.commissions.some(other => other.geminiSource && ['queued','running'].includes(other.status))) {
        item.append(button('繼續模擬佇列', () => void taskAction(item, async () => {
          if (!window.confirm('繼續公會模擬佇列？')) return false;
          try {
            await request('/api/guild', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resume', localOnly: true }) });
            if (active) await refresh();
            return true;
          } catch (error) { setError(error.message, 'pending-commissions-error'); return false; }
        })));
      }
      return item;
    });
    for (const job of adk.runs ?? []) {
      if (!Object.hasOwn(statusLabels, job.status)) continue;
      const item = row(roles[job.roleId]?.name ?? job.roleId, 'Agent 排程 · ' + statusLabels[job.status],
        job.roleId, job.id, { action: 'history', ...(job.roleId === 'mine' ? { tab: 'simulation' } : {}) }, '#adk-run-' + job.id);
      const action = job.canRetry ? 'retry' : job.canResume ? 'resume' : null;
      if (action) item.append(button(action === 'retry' ? '重試一次' : '繼續執行', () => void taskAction(item, async () => {
        try {
          await request('/api/schedules/agent', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, id: job.id }) });
          if (active) await refresh();
          return true;
        } catch (error) { setError(error.message, 'pending-commissions-error'); return false; }
      })));
      rows.push(item);
    }
    return rows;
  }

  async function load(source, path, label, empty, rows, isCurrent) {
    const status = byId('pending-' + source + '-status');
    const error = byId('pending-' + source + '-error');
    let items;
    try {
      const data = typeof path === 'function' ? await path(isCurrent) : await request(path);
      if (!isCurrent()) return;
      items = rows(data);
      error.hidden = true;
    } catch {
      if (!isCurrent()) return;
      items = [];
      error.textContent = '無法讀取' + label + '。請重新整理。';
      error.hidden = false;
    }
    status.textContent = empty;
    status.hidden = !error.hidden || items.length > 0;
    renderRows(source, items);
  }

  function renderRows(source, items) {
    const list = byId('pending-' + source + '-list');
    if (source === 'schedules') {
      const signature = JSON.stringify(items.map(item => {
        const link = item.querySelector('a');
        return [link.href, item.textContent];
      }));
      if (signature === scheduleRows) return;
      scheduleRows = signature;
    }
    const focused = list.contains(document.activeElement) ? document.activeElement.href : null;
    list.replaceChildren(...items);
    if (focused) {
      const link = [...list.querySelectorAll('a')].find(node => node.href === focused);
      (link ?? byId('pending-' + source + '-title')).focus({ preventScroll: true });
    }
  }

  const check = setupScheduleCheck({
    byId, request, setError, prefix: 'pending-schedules', canRefresh: () => active,
    render(state) {
      const items = (state?.schedules ?? []).filter(entry => entry.enabled && entry.due).map(entry =>
        row(entry.name, scheduleTime(entry) + (entry.recorded ? ' · 已記錄' : ''), 'schedules', entry.id));
      const status = byId('pending-schedules-status');
      status.textContent = '目前沒有已到期的排程提醒。';
      status.hidden = !state || items.length > 0;
      renderRows('schedules', items);
    }
  });

  function refresh(retrying = false) {
    const current = ++refreshId;
    const revision = getStateRevision();
    const isCurrent = () => current === refreshId;
    return Promise.all([
      load('tasks', '/api/pending/tasks', '未完成任務', '目前沒有未完成任務。', data => {
        date = data.today.date;
        applyToday(data.today);
        showDate(date);
        return data.entries.map(taskRow);
      }, () => isCurrent() && revision === getStateRevision()),
      load('commissions', agentRows, '公會委託', '目前沒有待處理的委託或 Agent 排程。', data => data, isCurrent),
      check.refresh(retrying)
    ]);
  }

  return {
    refresh,
    enter() {
      active = true;
      return refresh(true);
    },
    refreshSchedules: () => check.refresh(),
    getDate: () => date,
    leave() {
      active = false;
      refreshId++;
      check.invalidate();
    }
  };
}
