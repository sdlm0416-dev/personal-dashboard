import { tools, states } from './ai-catalog.js';
import { setupConversationIndex } from './conversation-index.js';

const formatNumber = new Intl.NumberFormat('zh-TW');
const formatTime = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
const showTime = value => value ? formatTime.format(new Date(value)) : '無資料';
const signalNames = { running: '正在執行', approval: '等待核准', completed: '回合已完成', failed: '失敗／中斷' };
const issues = {
  signedOut: '本機 Codex 尚未登入', authType: '此登入方式無法識別 ChatGPT 帳戶',
  accountUnknown: '無法識別帳戶', accountChanged: '帳戶已切換，等待重新查詢',
  unavailable: '找不到本機 Codex', connection: 'Codex 連線失敗', timeout: 'Codex 查詢逾時',
  request: 'Codex 查詢失敗', unsupported: '本機 Codex 版本或來源未支援這項查詢',
  access: '沒有存取權', missing: '查無對話或沒有存取權', missingTurn: '查無指定回合',
  threadUnavailable: 'Codex 回報對話未載入，目前無法查閱',
  notLoaded: '對話未載入，即時狀態無法確認', noSignal: '目前沒有可確認的狀態',
  historyLimit: '指定回合超出本次查詢範圍'
};

function dateKey(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function windowName(row) {
  const { minutes, bucket, slot } = row;
  let label = slot === 'primary' ? '主要額度' : '次要額度';
  if (minutes > 0) {
    if (minutes % 1440 === 0) label = minutes / 1440 + ' 天額度';
    else if (minutes % 60 === 0) label = minutes / 60 + ' 小時額度';
    else label = minutes + ' 分鐘額度';
  }
  return bucket === 'codex' ? label : bucket + ' · ' + label;
}

export function setupAiDashboard({ request, element }) {
  const root = document.getElementById('pd-ai-forge');
  const get = selector => root.querySelector(selector);
  const form = kind => get('#ai-' + kind + '-form');
  const taskFields = form('task').elements;
  const picker = get('#forge-tool-picker');
  const slotFields = picker.elements;
  const tray = get('[data-forge-slots]');
  const toggle = get('[data-forge-toggle]');
  const syncToggle = get('[data-sync-toggle]');
  const visible = () => !root.parentElement.hidden && !document.hidden;
  const post = (path, body) => request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const path = '/api/ai-dashboard';
  const lanes = [['todo'], ['working', 'review'], ['done']];
  let dashboard = { projects: [], tasks: [], slots: [], syncEnabled: false };
  let scope = 'all';
  let projectToEdit;
  let taskToEdit;
  let activeSlot = null;
  let editing = false;
  let saving = false;
  let loading;
  let polling;
  let sync;
  let syncError = '';
  let pollAgain = false;
  let pollTimer;
  let lastDemoReturn = null;
  const demoReturn = () => new URLSearchParams(location.search).get('handoff');

  function control(text, action, className, label) {
    const item = element('button', text, className);
    item.type = 'button';
    if (label) item.setAttribute('aria-label', label);
    item.addEventListener('click', action);
    return item;
  }

  function external(text, url) {
    const link = element('a', text);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function report(message = '') {
    const alert = get('[data-forge-error]');
    alert.textContent = message;
    alert.hidden = !message;
  }

  async function save(body, onSaved, endpoint = path, onError = report) {
    if (saving || loading) return false;
    saving = true;
    report();
    try {
      const result = await post(endpoint, body);
      dashboard = result.dashboard;
      onSaved(result);
      return true;
    } catch (error) {
      onError(error.message);
      return false;
    } finally {
      saving = false;
    }
  }

  const conversationIndex = setupConversationIndex({
    root: get('#ai-conversation-index'), element, external,
    save: (body, onSaved, onError) => save(body, result => {
      onSaved(result);
      conversationIndex.render(dashboard);
    }, body.action === 'conversation.import' ? path + '/conversations/import' : path, onError)
  });

  const nameOf = id => dashboard.projects.find(project => project.id === id)?.name ?? '未歸類';

  function renderProjects() {
    const entries = [{ id: 'all', name: '全部專案' }, ...dashboard.projects, { id: '', name: '未歸類' }];
    const counts = new Map([['all', 0]]);
    for (const task of dashboard.tasks) {
      if (task.status === 'done') continue;
      counts.set('all', counts.get('all') + 1);
      counts.set(task.project, (counts.get(task.project) ?? 0) + 1);
    }
    get('[data-projects]').replaceChildren(...entries.map(project => {
      const button = control(project.name, () => {
        scope = project.id;
        showForm('project', false);
        showForm('task', false);
        renderProjects();
        renderTasks();
        get('[data-projects] [aria-pressed=true]').focus();
      });
      const count = counts.get(project.id) ?? 0;
      const badge = element('span', count, 'ai-muted');
      badge.setAttribute('aria-label', count + ' 項未完成');
      button.replaceChildren(element('span', project.name), badge);
      button.setAttribute('aria-pressed', String(scope === project.id));
      return button;
    }));
    get('[data-edit-project]').hidden = scope === 'all' || scope === '';
  }

  function renderSignals() {
    for (const label of root.querySelectorAll('[data-signal]')) {
      const signal = sync?.signals?.[label.dataset.signal];
      const chunks = [
        signalNames[signal?.status],
        issues[signal?.issue] ?? syncError,
        signal?.at ? '上次成功 ' + showTime(signal.at) : '上次成功 無資料'
      ].filter(Boolean);
      if (!dashboard.syncEnabled) chunks.splice(0, chunks.length, '尚未啟用同步');
      else if (!signal && !syncError) chunks.unshift('等待查詢');
      label.textContent = ['Codex', ...chunks].join(' · ');
    }
  }

  function taskHandoff(task) {
    const tool = tools[task.tool];
    const actions = element('div', undefined, 'forge-handoff');
    const launch = external('開啟工具', tool.url);
    launch.setAttribute('aria-label', '開啟工具 ' + tool.name + '（另開分頁）');

    const status = element('small');
    status.setAttribute('role', 'status');
    const manual = element('input');
    manual.type = 'text';
    manual.readOnly = true;
    manual.hidden = true;
    manual.value = task.name;
    manual.setAttribute('aria-label', '手動複製待辦名稱');
    manual.addEventListener('focus', () => manual.select());

    let copying = false;
    const copy = control('複製待辦名稱', async () => {
      if (copying) return;
      copying = true;
      status.textContent = '';
      try {
        await navigator.clipboard.writeText(task.name);
        manual.hidden = true;
        status.textContent = '已複製待辦名稱';
      } catch {
        status.textContent = '無法寫入剪貼簿，請手動複製下方名稱。';
        manual.hidden = false;
        if (document.activeElement === copy) manual.focus();
      } finally {
        copying = false;
      }
    }, undefined, '複製待辦名稱 ' + task.name);
    actions.append(launch, copy, status, manual);
    return actions;
  }

  function offlineHandoff(task) {
    const actions = element('div', undefined, 'forge-handoff');
    const label = { ready: '等待交接', failed: '離線工具未回應，可重新開啟並重試。',
      done: '已完成離線交接，可查閱合成結果。' }[task.offlineHandoff];
    const status = element('small', label);
    status.setAttribute('role', 'status');
    const url = '/offline-ai-tool?' + new URLSearchParams({ task: task.id });
    const link = external(task.offlineHandoff === 'done' ? '查看離線工具結果' : '開啟離線工具', url);
    actions.append(status, link);
    return actions;
  }

  function renderTasks(focusId) {
    const shown = dashboard.tasks.filter(task => scope === 'all' || task.project === scope);
    get('[data-task-scope]').textContent = (scope === 'all' ? '全部專案' : nameOf(scope)) + ' · ' + shown.length + ' 項';
    get('[data-tasks]').replaceChildren(...lanes.map(lane => {
      const matching = shown.filter(task => lane.includes(task.status));
      const section = element('section', undefined, 'forge-lane');
      const heading = element('h3', states[lane[0]]);
      heading.append(element('span', matching.length));
      section.append(heading);
      if (!matching.length) {
        section.append(element('p', '無待辦', 'forge-empty'));
        return section;
      }
      const list = element('ul');
      list.append(...matching.map(task => {
        const row = element('li', undefined, 'forge-paper forge-task');
        const demo = Object.hasOwn(task, 'offlineHandoff');
        if (demo) {
          row.id = 'offline-handoff-' + task.id;
          row.tabIndex = -1;
        }
        const select = element('select');
        select.id = 'forge-status-' + task.id;
        select.dataset.state = task.status;
        select.setAttribute('aria-label', task.name + '的待辦狀態');
        for (const [status, name] of Object.entries(states)) select.add(new Option(name, status));
        select.value = task.status;
        select.addEventListener('change', () => {
          const status = select.value;
          select.value = task.status;
          void save({ action: 'task.status', id: task.id, status }, () => {
            renderProjects();
            renderTasks(task.id);
          });
        });
        row.append(element('strong', task.name), element('small',
          (demo ? '離線驗證' : nameOf(task.project)) + ' · ' + tools[task.tool].name));
        if (demo) row.append(offlineHandoff(task));
        else {
          if (task.link) row.append(external('開啟來源對話', task.link));
          if (task.tool === 'chatgpt' || task.tool === 'claude') row.append(taskHandoff(task));
        }
        if (task.threadId) {
          const signal = element('small', undefined, 'forge-signal');
          signal.dataset.signal = task.id;
          row.append(signal);
        }
        row.append(select);
        if (!demo) row.append(control('編輯', () => {
          taskToEdit = task;
          showForm('task', true);
        }, 'forge-edit-task', '編輯 ' + task.name));
        return row;
      }));
      section.append(list);
      return section;
    }));
    renderSignals();
    if (focusId) document.getElementById('forge-status-' + focusId)?.focus();
  }

  for (const button of root.querySelectorAll('[data-offline-tool]')) {
    button.addEventListener('click', () => {
      void save({ action: 'handoff.demo.create', tool: button.dataset.offlineTool }, ({ taskId }) => {
        scope = 'all';
        renderProjects();
        renderTasks();
        document.getElementById('offline-handoff-' + taskId)?.focus();
      });
    });
  }

  function codexFields() {
    const selected = taskFields.tool.value === 'codex';
    get('[data-codex-link]').hidden = !selected;
    taskFields.threadId.disabled = taskFields.turnId.disabled = !selected;
  }

  function showForm(kind, open, restoreFocus = false) {
    const current = form(kind);
    const trigger = get('[data-panel-toggle="' + kind + '"]');
    current.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (!open) {
      if (restoreFocus) trigger.focus();
      return;
    }
    current.reset();
    if (kind === 'project') {
      current.elements.name.value = projectToEdit?.name ?? '';
    } else {
      taskFields.project.replaceChildren(new Option('未歸類', ''), ...dashboard.projects.map(project => new Option(project.name, project.id)));
      taskFields.project.value = taskToEdit?.project ?? (scope === 'all' ? '' : scope);
      taskFields.tool.value = taskToEdit?.tool ?? 'codex';
      for (const key of ['name', 'link', 'threadId', 'turnId']) taskFields[key].value = taskToEdit?.[key] ?? '';
      current.querySelector('[type=submit]').textContent = taskToEdit ? '儲存待辦' : '加入待辦';
      codexFields();
    }
    current.elements.name.focus();
  }

  get('[data-edit-project]').addEventListener('click', () => {
    projectToEdit = dashboard.projects.find(entry => entry.id === scope);
    showForm('project', true);
  });
  for (const kind of ['task', 'project']) {
    get('[data-panel-toggle="' + kind + '"]').addEventListener('click', () => {
      if (kind === 'task') taskToEdit = null;
      else projectToEdit = null;
      showForm(kind, form(kind).hidden);
    });
    get('[data-panel-cancel="' + kind + '"]').addEventListener('click', () => showForm(kind, false, true));
  }

  taskFields.tool.replaceChildren(...Object.entries(tools).map(([id, tool]) => new Option(tool.name, id)));
  taskFields.tool.addEventListener('change', codexFields);
  form('task').addEventListener('submit', event => {
    event.preventDefault();
    const details = Object.fromEntries([...new FormData(event.currentTarget)].map(([name, value]) => [name, value.trim()]));
    details.threadId ??= '';
    details.turnId ??= '';
    if (details.tool === 'codex' && !details.threadId) {
      details.threadId = /^codex:\/\/threads\/([0-9a-f-]{36})\/?$/i.exec(details.link)?.[1] ?? '';
    }
    void save({ action: 'task.save', id: taskToEdit?.id ?? '', ...details }, () => {
      if (scope !== 'all') scope = details.project;
      if (taskToEdit && sync?.signals) delete sync.signals[taskToEdit.id];
      showForm('task', false, true);
      renderProjects();
      renderTasks();
      void poll(true);
    });
  });
  form('project').addEventListener('submit', event => {
    event.preventDefault();
    void save({ action: 'project.save', id: projectToEdit?.id ?? '', name: event.currentTarget.elements.name.value.trim() },
      ({ projectId }) => {
        scope = projectId;
        showForm('project', false, true);
        renderProjects();
        renderTasks();
        conversationIndex.render(dashboard);
      });
  });

  const entry = slot => typeof slot === 'string' ? { id: slot, ...tools[slot] } : slot && { ...slot, id: 'custom', icon: '↗' };
  const itemAt = index => tray.querySelector('[data-slot-index="' + index + '"]');

  function renderSlots() {
    toggle.textContent = editing ? '✓' : '＋';
    toggle.title = editing ? '完成快捷欄編輯' : '編輯快捷欄';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-pressed', String(editing));
    tray.replaceChildren(...dashboard.slots.map((slot, index) => {
      const app = entry(slot);
      const wrap = element('div', undefined, 'forge-slot');
      if (app) wrap.dataset.art = app.id;
      const item = app && !editing ? external('', app.url) : control('', () => showPicker(index));
      item.className = 'forge-item';
      item.dataset.slotIndex = index;
      item.setAttribute('aria-label', app ? (editing ? '更換 ' : '開啟 ') + app.name : (editing ? '新增工具至第 ' : '空白格 ') + (index + 1));
      if (!app && !editing) item.disabled = true;
      if (editing) {
        item.setAttribute('aria-expanded', String(activeSlot === index));
        item.setAttribute('aria-controls', 'forge-tool-picker');
      }
      const glyph = element('span', app?.icon ?? (editing ? '＋' : '·'), 'forge-glyph');
      glyph.setAttribute('aria-hidden', 'true');
      item.append(glyph, element('span', app?.name ?? (editing ? '' : '空白'), 'forge-item-name'));
      wrap.append(item);
      if (editing && app) {
        wrap.append(control('×', () => storeSlot(index, null), 'forge-remove', '移除 ' + app.name));
      }
      return wrap;
    }));
  }

  function closePicker() {
    activeSlot = null;
    picker.hidden = true;
    renderSlots();
  }

  function updatePicker() {
    const custom = slotFields.tool.value === 'custom';
    get('[data-custom]').hidden = !custom;
    for (const input of [slotFields.customName, slotFields.customUrl]) {
      input.disabled = !custom;
      input.required = custom;
    }
  }

  function showPicker(index) {
    activeSlot = index;
    const current = entry(dashboard.slots[index]);
    get('[data-picker-heading]').textContent = (current ? '更換第 ' : '新增工具至第 ') + (index + 1) + ' 格';
    const placeholder = new Option('選擇工具', '');
    placeholder.disabled = true;
    const choices = Object.entries(tools).map(([id, tool]) => {
      const other = dashboard.slots.indexOf(id);
      const suffix = other < 0 || other === index ? '' : current ? '（與第 ' + (other + 1) + ' 格互換）' : '（從第 ' + (other + 1) + ' 格移入）';
      return new Option(tool.name + suffix, id);
    });
    slotFields.tool.replaceChildren(placeholder, ...choices, new Option('自訂網頁連結', 'custom'));
    slotFields.tool.value = current?.id ?? '';
    slotFields.customName.value = current?.id === 'custom' ? current.name : '';
    slotFields.customUrl.value = current?.id === 'custom' ? current.url : '';
    picker.hidden = false;
    updatePicker();
    renderSlots();
    slotFields.tool.focus();
  }

  function storeSlot(index, slot) {
    void save({ action: 'shortcut.save', index, slot }, () => {
      const announcement = get('.forge-announcement');
      announcement.textContent = slot ? '已設定 ' + entry(slot).name : '已移除格位工具';
      closePicker();
      itemAt(index)?.focus();
    });
  }

  toggle.addEventListener('click', () => {
    editing = !editing;
    closePicker();
  });
  slotFields.tool.addEventListener('change', updatePicker);
  get('[data-picker-cancel]').addEventListener('click', () => {
    const index = activeSlot;
    closePicker();
    itemAt(index)?.focus();
  });
  picker.addEventListener('submit', event => {
    event.preventDefault();
    if (activeSlot === null) return;
    const slot = slotFields.tool.value === 'custom'
      ? { name: slotFields.customName.value.trim(), url: slotFields.customUrl.value.trim() }
      : slotFields.tool.value;
    storeSlot(activeSlot, slot);
  });

  function renderAccount() {
    const enabled = dashboard.syncEnabled;
    syncToggle.textContent = enabled ? '停用 Codex 同步' : '啟用 Codex 同步';
    const status = enabled ? issues[sync?.accountIssue] ?? (syncError || (sync ? '同步已啟用' : '等待查詢')) : '尚未啟用同步';
    const cacheWarning = sync?.cacheIssue ? ' · 同步快取無法讀寫' : '';
    const note = 'ChatGPT 帳戶層級 · ' + status + cacheWarning;
    if (get('[data-sync-note]').textContent !== note) get('[data-sync-note]').textContent = note;

    const daily = sync?.usage?.rows ?? [];
    const end = new Date();
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    const recent = sync?.usage?.available ? daily.filter(row => row.date >= dateKey(start) && row.date <= dateKey(end) && row.tokens !== null) : [];
    const total = recent.reduce((sum, row) => sum + BigInt(row.tokens), 0n);
    get('[data-token-total]').textContent = recent.length ? formatNumber.format(total) + ' Tokens' : '無資料';
    get('[data-token-range]').textContent = '近 7 天 · 已取得 ' + recent.length + ' 天';
    get('[data-token-time]').textContent = '上次成功 ' + showTime(sync?.lastUsageAt) + describeIssue(sync?.usageIssue);
    const dailyTable = daily.length ? daily.map(row => {
      const tr = element('tr');
      tr.append(element('td', row.date), element('td', row.tokens === null ? '無資料' : formatNumber.format(row.tokens)));
      return tr;
    }) : [element('tr')];
    if (!daily.length) {
      const cell = element('td', '無資料');
      cell.colSpan = 2;
      dailyTable[0].append(cell);
    }
    get('[data-token-history]').replaceChildren(...dailyTable);
    const windows = enabled ? (sync?.rates?.[0]?.rows ?? []) : [];
    get('[data-rate-windows]').replaceChildren(...(windows.length ? windows.map(row => {
      const section = element('div');
      const heading = element('div', undefined, 'ai-quota-row');
      const remaining = row.percent === null ? '剩餘無資料' : '剩餘 ' +
        new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format(100 - row.percent) + '%';
      heading.append(element('span', windowName(row)), element('strong', remaining));
      section.append(heading);
      if (row.percent !== null) {
        const progress = element('progress');
        progress.value = row.percent;
        progress.max = 100;
        progress.setAttribute('aria-label', windowName(row) + '已用百分比');
        section.append(progress);
      }
      const cached = syncError || sync?.ratesIssue || row.resetsAt !== null && row.resetsAt * 1000 <= Date.now();
      section.append(element('p', percent(row) + ' · 重設 ' + showTime(row.resetsAt === null ? null : row.resetsAt * 1000) +
        (cached ? ' · 上次成功資料' : ''), 'ai-muted'));
      return section;
    }) : ['無資料']));
    get('[data-rate-time]').textContent = '上次成功 ' + showTime(sync?.lastRatesAt) + describeIssue(sync?.ratesIssue);
    const snapshots = sync?.rates ?? [];
    get('[data-rate-history]').replaceChildren(...(snapshots.length ? snapshots.map(snapshot => {
      const item = element('li');
      item.append(element('strong', showTime(snapshot.at)));
      const values = snapshot.rows.map(row => windowName(row) + ' ' + percent(row) + ' · 重設 ' + showTime(row.resetsAt === null ? null : row.resetsAt * 1000));
      for (const text of (values.length ? values : ['無資料'])) item.append(element('div', text));
      return item;
    }) : [element('li', '無資料')]));
  }

  const describeIssue = reason => issues[reason] ? ' · ' + issues[reason] : '';
  const percent = row => row.percent === null ? '無資料' : '已用 ' + row.percent + '%';

  function poll(recheck = false) {
    if (!visible() || !dashboard.syncEnabled || demoReturn()) return;
    if (polling) {
      pollAgain ||= recheck;
      return polling;
    }
    window.clearTimeout(pollTimer);
    polling = post(path + '/sync', {}).then(value => {
      if (dashboard.syncEnabled) sync = value;
      syncError = '';
    }).catch(error => {
      syncError = error.message;
    }).finally(() => {
      polling = null;
      if (visible()) {
        renderAccount();
        renderSignals();
      }
      if (pollAgain) {
        pollAgain = false;
        void poll();
      } else if (visible() && dashboard.syncEnabled) {
        pollTimer = window.setTimeout(poll, 60_000);
      }
    });
    return polling;
  }

  syncToggle.addEventListener('click', () => {
    void save({ action: 'sync.enable', enabled: !dashboard.syncEnabled }, () => {
      sync = undefined;
      syncError = '';
      renderAccount();
      renderSignals();
      void poll(true);
    });
  });

  async function refresh() {
    if (loading || saving) return loading;
    loading = request(path).then(value => {
      dashboard = value;
      if (!dashboard.projects.some(project => project.id === scope) && scope !== '') scope = 'all';
      if (!dashboard.syncEnabled) sync = undefined;
      renderProjects();
      renderTasks();
      const returned = demoReturn();
      if (returned && returned !== lastDemoReturn) {
        const card = document.getElementById('offline-handoff-' + returned);
        if (card) card.focus();
        else report('找不到原離線合成待辦。');
      }
      lastDemoReturn = returned;
      renderSlots();
      renderAccount();
      conversationIndex.render(dashboard);
      void poll();
    }).catch(error => report(error.message)).finally(() => { loading = null; });
    return loading;
  }

  document.addEventListener('visibilitychange', () => { void poll(); });
  return { refresh };
}
