import { roles } from './guild-catalog.js';

export function scheduleTime(entry) {
  return entry.date + ' ' + entry.time + '（台北時間）';
}

const taipeiTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3
});

const executionStatus = {
  scheduled: '等待到期', queued: '排隊中', running: '執行中', done: '已完成', failed: '失敗',
  'timed-out': '已逾時', interrupted: '服務中斷', held: '等待手動繼續', cancelled: '已取消'
};
const triggerLabels = { due: '到期自動執行', retry: '手動重試', manual: '手動啟動或續行' };

function setupAgentSchedules({ byId, request, element, button, setError }) {
  const path = '/api/schedules/agent';
  const form = byId('schedule-agent-form');
  const list = byId('schedule-agent-list');
  const status = byId('schedule-agent-status');
  const feedback = byId('schedule-agent-feedback');
  let timer;
  let controller;
  let saving = false;
  let rendered;
  let renderedRoles;
  let readFailed = false;

  function render(data) {
    const rolesKey = JSON.stringify(data.roles ?? []);
    if (rolesKey !== renderedRoles) {
      renderedRoles = rolesKey;
      const role = form.elements.roleId;
      const previous = role.value;
      role.replaceChildren(...(data.roles ?? []).map(id => new Option(roles[id]?.name ?? id, id)));
      if (data.roles?.includes(previous)) role.value = previous;
    }
    form.hidden = !data.enabled || !data.roles?.length;
    status.hidden = Boolean(data.runs?.length);
    status.textContent = data.enabled
      ? (data.roles.length ? '目前沒有 Agent 排程紀錄。' : '目前所有角色皆已停收新任務。')
      : '啟動本機 ADK 候選版即可安排離線 Agent 任務。';
    const signature = JSON.stringify(data.runs ?? []);
    if (signature === rendered) return;
    rendered = signature;
    const focused = list.contains(document.activeElement) ? document.activeElement.id : '';
    list.replaceChildren(...(data.runs ?? []).map(job => {
      const item = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const links = element('div', undefined, 'item-controls');
      const title = job.retryOf ? '重試 · ' : '';
      const name = roles[job.roleId]?.name ?? job.roleId;
      const execution = [executionStatus[job.status], triggerLabels[job.scheduleTrigger]].filter(Boolean).join(' · ');
      body.append(element('h3', title + name, 'item-name'), element('p', execution, job.reason ? 'error' : 'muted'));
      for (const [label, instant] of [['原定', job.dueAt], ['開始', job.startedAt], ['結束', job.finishedAt]]) {
        if (!instant) continue;
        const time = element('time', taipeiTime.format(new Date(instant)).replace(',', '.') + '（台北時間）');
        time.dateTime = instant;
        const line = element('p', label + ' ', 'muted');
        line.append(time);
        body.append(line);
      }
      if (job.reason) body.append(element('p', job.reason));
      if (job.status === 'held') body.append(element('p', '服務重啟時任務已到期或已排隊，等待手動繼續。', 'muted'));
      const detail = element('a', '查看角色任務');
      const query = new URLSearchParams({ view: job.roleId });
      if (job.roleId === 'mine') query.set('tab', 'simulation');
      detail.href = '/?' + query + '#adk-run-' + job.id;
      detail.id = 'schedule-agent-detail-' + job.id;
      detail.dataset.guildRoute = '';
      links.append(detail);
      const actions = [
        [job.canRetry, '重試一次', 'retry'], [job.canResume, '繼續執行', 'resume'], [job.canCancel, '取消任務', 'cancel']
      ];
      for (const [available, label, action] of actions) {
        if (available) links.append(button(label, event => void save({ action, id: job.id }, event.currentTarget),
          'quiet', 'schedule-agent-' + action + '-' + job.id));
      }
      item.append(body, links);
      return item;
    }));
    if (focused) (byId(focused) ?? byId('schedule-agent-title')).focus({ preventScroll: true });
  }

  async function refresh() {
    if (!timer || saving || controller || document.hidden) return;
    const requestController = new AbortController();
    controller = requestController;
    try {
      const data = await request(path, { signal: requestController.signal });
      if (!requestController.signal.aborted) {
        if (readFailed) setError('', 'schedule-agent-error');
        readFailed = false;
        render(data);
      }
    } catch (error) {
      if (!requestController.signal.aborted) {
        readFailed = true;
        setError(error.message, 'schedule-agent-error');
      }
    } finally {
      if (controller === requestController) controller = undefined;
    }
  }

  async function save(input, control) {
    if (saving) return;
    saving = true;
    controller?.abort();
    readFailed = false;
    setError('', 'schedule-agent-error');
    control.disabled = true;
    try {
      const data = await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
      });
      if (input.action === 'create') {
        form.elements.date.value = '';
        form.elements.time.value = '';
      }
      if (timer) {
        render(data);
        feedback.textContent = { create: '已建立 Agent 排程。', retry: '已排入一次重試，原失敗紀錄已保留。',
          resume: '已重新排隊。', cancel: '已取消任務。' }[input.action];
      }
    } catch (error) {
      if (timer) setError(error.message, 'schedule-agent-error');
    } finally {
      control.disabled = false;
      saving = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    void save({ action: 'create', ...Object.fromEntries(new FormData(form)) }, event.submitter);
  });

  return {
    refresh,
    enter() {
      if (!timer) timer = setInterval(() => void refresh(), 1500);
      return refresh();
    },
    leave() {
      clearInterval(timer);
      timer = undefined;
      controller?.abort();
      controller = undefined;
    }
  };
}

export function setupScheduleCheck({ byId, request, setError, prefix, canRefresh, render }) {
  const retry = byId(prefix + '-retry');
  let pending;
  let failed = false;
  let observed = new Map();

  function showError(message, label) {
    setError(message, prefix + '-error');
    failed = Boolean(message);
    if (!failed && document.activeElement === retry) byId(prefix + '-title').focus();
    retry.textContent = label ?? '重新讀取排程';
    retry.hidden = !failed;
  }

  function refresh(retrying = false) {
    if (!canRefresh()) return;
    if (pending) return pending;
    if (failed && !retrying) return;
    const path = '/api/schedules/check';
    const read = (async () => {
      let state;
      try {
        state = await request(path);
      } catch (error) {
        if (read !== pending) return;
        render(null);
        showError('無法讀取排程提醒。' + (error.status ? error.message : '請重新讀取。'));
        return;
      }
      if (read !== pending) return;
      render(state);
      const next = new Map();
      for (const { id, name, scheduledAt, enabled, due, recorded } of state.schedules) {
        if (!enabled || !due || recorded) continue;
        const key = id + '/' + scheduledAt;
        const previous = observed.get(key);
        next.set(key, previous?.detectedAt <= state.checkedAt ? previous : { id, name, scheduledAt, detectedAt: state.checkedAt });
      }
      observed = next;
      if (next.size) {
        try {
          const result = await request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ occurrences: [...next.values()] })
          });
          if (read !== pending) return;
          render(result);
          observed.clear();
        } catch (error) {
          if (read !== pending) return;
          showError('紀錄尚未儲存。' + (error.status ? error.message : '請重試。'), '重試儲存紀錄');
          return;
        }
      }
      showError('');
    })().finally(() => {
      if (read === pending) pending = undefined;
    });
    pending = read;
    return read;
  }

  retry.addEventListener('click', () => void refresh(true));
  return { refresh, invalidate: () => { pending = undefined; } };
}

export function setupSchedules({ byId, request, element, button, setError }) {
  const agent = setupAgentSchedules({ byId, request, element, button, setError });
  const form = byId('schedule-form');
  const list = byId('schedule-list');
  const name = byId('schedule-name');
  const date = byId('schedule-date');
  const time = byId('schedule-time');
  const cancel = byId('schedule-cancel');
  const feedback = byId('schedule-feedback');
  let editor;
  let saving = false;
  let active = false;
  let rendered;
  let renderedHistory;

  function beginEdit(entry, enable = false) {
    if (saving) return;
    editor = { id: entry.id, action: enable ? 'enable' : 'edit' };
    name.value = entry.name;
    date.value = entry.date;
    time.value = entry.time;
    byId('schedule-form-title').textContent = enable ? '改期並重新啟用' : '編輯提醒';
    byId('schedule-save').textContent = enable ? '儲存並啟用' : '儲存變更';
    cancel.hidden = false;
    feedback.textContent = '';
    setError(enable ? '此提醒已過期，請填寫未來的日期及時間。' : '', 'schedule-error');
    (enable ? date : name).focus();
  }

  function resetForm() {
    editor = undefined;
    form.reset();
    byId('schedule-form-title').textContent = '新增一次性提醒';
    byId('schedule-save').textContent = '建立提醒';
    cancel.hidden = true;
    setError('', 'schedule-error');
  }

  function render(entries) {
    const status = byId('schedule-list-status');
    status.textContent = '目前沒有排程提醒。';
    status.hidden = entries.length > 0;
    const signature = JSON.stringify(entries);
    if (signature === rendered) return;
    rendered = signature;
    const focusId = list.contains(document.activeElement) ? document.activeElement.id : '';
    list.replaceChildren(...entries.map(entry => {
      const item = element('li', undefined, 'item');
      item.id = 'schedule-' + entry.id;
      item.tabIndex = -1;
      const body = element('div', undefined, 'item-body');
      const status = !entry.enabled ? '已停用' : entry.due ? '已到期' : '未到期';
      body.append(element('h3', entry.name, 'item-name'), element('p', scheduleTime(entry), 'muted'),
        element('p', entry.recorded ? status + ' · 已記錄' : status, entry.enabled && entry.due ? 'gold' : 'muted'));
      const controls = element('div', undefined, 'item-controls');
      controls.append(button('編輯', () => beginEdit(entry), 'quiet', 'schedule-edit-' + entry.id),
        button(entry.enabled ? '停用' : '重新啟用', () => {
          if (!entry.enabled && entry.due) return beginEdit(entry, true);
          void save({ action: entry.enabled ? 'disable' : 'enable', id: entry.id }, false);
        }, 'quiet', 'schedule-toggle-' + entry.id));
      item.append(body, controls);
      return item;
    }));
    if (focusId) (byId(focusId) ?? byId('schedule-list-title')).focus({ preventScroll: true });
  }

  const check = setupScheduleCheck({
    byId, request, setError, prefix: 'schedule-list', canRefresh: () => active && !saving,
    render(state) {
      render(state?.schedules ?? []);
      if (!state) byId('schedule-list-status').hidden = true;
      byId('schedule-history').hidden = !state;
      const history = state?.history ?? [];
      byId('schedule-history-empty').hidden = history.length > 0;
      const signature = JSON.stringify(history);
      if (signature === renderedHistory) return;
      renderedHistory = signature;
      byId('schedule-history-list').replaceChildren(...history.map(record => {
        const item = element('li', undefined, 'item');
        const body = element('div', undefined, 'item-body');
        body.append(element('h3', record.name, 'item-name'));
        for (const [label, instant] of [['原定時間', record.scheduledAt], ['偵測時間', record.detectedAt]]) {
          const line = element('p', label + ' ', 'muted');
          const timestamp = element('time', taipeiTime.format(new Date(instant)).replace(',', '.') + '（台北時間）');
          timestamp.dateTime = instant;
          line.append(timestamp);
          body.append(line);
        }
        item.append(body);
        return item;
      }));
    }
  });

  async function save(payload, fromForm) {
    if (saving) return;
    saving = true;
    check.invalidate();
    byId('schedule-fields').disabled = true;
    feedback.textContent = '';
    setError('', 'schedule-error');
    setError('', 'schedule-action-error');
    const trigger = document.activeElement;
    let result;
    try {
      result = await request('/api/schedules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      if (fromForm) resetForm();
      feedback.textContent = {
        create: '已建立提醒。', edit: '已儲存變更。', disable: '已停用提醒。', enable: '已重新啟用提醒。'
      }[payload.action];
    } catch (error) {
      const target = fromForm ? 'schedule-error' : 'schedule-action-error';
      setError(error.message, target);
      if (active && fromForm && (document.activeElement === trigger || document.activeElement === document.body)) {
        byId(target).focus();
      }
    } finally {
      byId('schedule-fields').disabled = false;
      saving = false;
    }
    if (result && active) {
      await check.refresh(true);
      if (active && (document.activeElement === trigger || document.activeElement === document.body)) {
        byId('schedule-' + result.id)?.focus();
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    void save({ ...(editor ?? { action: 'create' }), ...Object.fromEntries(new FormData(form)) }, true);
  });
  cancel.addEventListener('click', () => {
    const id = editor.id;
    resetForm();
    byId('schedule-' + id)?.focus();
  });

  return {
    refresh: () => Promise.all([check.refresh(), agent.refresh()]),
    async enter(id) {
      active = true;
      byId('page-title').focus();
      void agent.enter();
      await check.refresh(true);
      if (id && active && document.activeElement === byId('page-title')) {
        const item = byId('schedule-' + id);
        if (item) item.focus();
        else if (byId('schedule-list-error').hidden) setError('找不到這筆排程提醒。', 'schedule-action-error');
      }
    },
    leave() {
      active = false;
      check.invalidate();
      agent.leave();
    }
  };
}
