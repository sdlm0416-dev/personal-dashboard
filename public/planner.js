import { taskAction, taskStatus } from './task-actions.js';

const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('zh-TW', { weekday: 'long', timeZone: 'UTC' });
const dayDate = value => new Date(value + 'T12:00:00Z');
const twoDigits = value => String(value).padStart(2, '0');
const labelOf = entry => entry.kind === 'event' ? '活動' : '任務';
const timingOf = entry => entry.kind === 'event'
  ? entry.start + '–' + entry.end
  : entry.completed ? '已完成' : '未完成';

function shiftMonth(month, step) {
  const date = dayDate(month + '-01');
  date.setUTCMonth(date.getUTCMonth() + step);
  const year = date.getUTCFullYear();
  return year >= 0 && year <= 9999 ? String(year).padStart(4, '0') + '-' + twoDigits(date.getUTCMonth() + 1) : null;
}

export function setupPlanner({ byId, element, button, request, change, perform, setError, openEditor, getToday, linkTo, onChanged = async () => {} }) {
  let month;
  let selected;
  let entries = [];
  let loadSequence = 0;
  let loadedMonth;
  let eventContext;
  const calendarDays = byId('calendar-days');
  const detail = byId('planner-detail');
  const eventEditor = byId('event-editor');
  const board = byId('memo-entries');

  function selectDate(date) {
    const targetMonth = date.slice(0, 7);
    if (month !== targetMonth) entries = [];
    selected = date;
    month = targetMonth;
  }

  async function refresh() {
    if (!getToday()) return;
    if (!month) selectDate(getToday());
    const sequence = ++loadSequence;
    if (loadedMonth !== month) render();
    const result = await request('/api/planner?month=' + month);
    if (sequence !== loadSequence || result.month !== month) return;
    entries = result.entries;
    loadedMonth = result.month;
    render();
  }

  function reload() {
    setError();
    return refresh().catch(error => setError(error.message));
  }

  function chooseDay(date, focus = false) {
    selected = date;
    renderCalendar();
    if (focus) byId('day-' + date)?.focus({ preventScroll: true });
  }

  function renderCalendar() {
    const first = dayDate(month + '-01');
    const focused = document.activeElement?.id;
    const days = new Map();
    for (const entry of entries) {
      if (!days.has(entry.date)) days.set(entry.date, []);
      days.get(entry.date).push(entry);
    }
    const cells = [];
    function adjacent(day) {
      const cell = element('span', undefined, 'calendar-gap');
      cell.setAttribute('aria-hidden', 'true');
      cell.append(element('span', day.getUTCDate(), 'calendar-number'));
      return cell;
    }
    for (let offset = first.getUTCDay(); offset > 0; offset--) {
      const day = new Date(first);
      day.setUTCDate(1 - offset);
      cells.push(adjacent(day));
    }
    for (const day = new Date(first); day.getUTCMonth() === first.getUTCMonth(); day.setUTCDate(day.getUTCDate() + 1)) {
      const date = day.toISOString().slice(0, 10);
      const items = days.get(date) ?? [];
      const cell = button(undefined, event => {
        chooseDay(date, true);
        const agenda = byId('day-items-heading');
        if (event.detail && agenda.getBoundingClientRect().top > calendarDays.getBoundingClientRect().bottom) {
          agenda.scrollIntoView({ block: 'nearest' });
        }
      }, 'calendar-cell', 'day-' + date);
      const today = date === getToday();
      cell.dataset.date = date;
      cell.tabIndex = date === selected ? 0 : -1;
      cell.setAttribute('aria-pressed', String(date === selected));
      cell.setAttribute('aria-label', dateFormat.format(day) + '，' + items.length + ' 個項目');
      if (today) cell.setAttribute('aria-current', 'date');
      cell.append(element('span', day.getUTCDate(), 'calendar-number'));
      if (items.length) {
        for (const [index, item] of items.slice(0, 2).entries()) {
          const preview = element('span', item.name, 'calendar-preview ' + item.kind + (index ? ' calendar-preview-extra' : '') +
            (item.completed ? ' calendar-preview-completed' : ''));
          preview.title = labelOf(item) + ' · ' + item.name + ' · ' + timingOf(item);
          cell.append(preview);
        }
        if (items.length > 2) cell.append(element('span', '+' + (items.length - 2) + ' 項', 'calendar-more calendar-more-regular'));
        if (items.length > 1) cell.append(element('span', '+' + (items.length - 1) + ' 項', 'calendar-more calendar-more-compact'));
      }
      cells.push(cell);
    }
    const next = new Date(first);
    next.setUTCMonth(next.getUTCMonth() + 1);
    while (cells.length < 42) {
      cells.push(adjacent(next));
      next.setUTCDate(next.getUTCDate() + 1);
    }
    calendarDays.replaceChildren(...cells);
    const items = days.get(selected) ?? [];
    const date = dayDate(selected);
    byId('day-items-heading').textContent = shortDate.format(date) + ' ' + weekday.format(date);
    const groups = [
      ['全天任務', items.filter(entry => entry.kind === 'task')],
      ['指定時間的活動', items.filter(entry => entry.kind === 'event')
        .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))]
    ];
    byId('day-entries').replaceChildren(...groups.filter(([, group]) => group.length).map(([title, group]) => {
      const section = element('section', undefined, 'agenda-group');
      const list = element('ul', undefined, 'agenda-list');
      list.append(...group.map(agendaRow));
      section.append(element('h3', title, 'agenda-group-title'), list);
      return section;
    }));
    byId('day-empty').hidden = items.length > 0;
    if (focused && document.activeElement === document.body) byId(focused)?.focus({ preventScroll: true });
  }

  async function updateTask(entry, action, details, control) {
    const changed = await taskAction(control.closest('.agenda-row, .memo-row'), () =>
      change(action, { id: entry.id, taskDate: entry.date, expectedStatus: taskStatus(entry), ...details }, { message: '已更新任務' }), {
      completed: details.completed ?? (details.current !== undefined ? details.current >= entry.target : undefined)
    });
    if (changed) await reload();
    else if (control.isConnected) {
      control.disabled = false;
      if (control.type === 'checkbox') control.checked = entry.completed;
      else if (control.type === 'number') control.value = entry.current;
    }
  }

  function agendaRow(entry) {
    const task = entry.kind === 'task';
    const row = element('li', undefined, 'agenda-row ' + entry.kind + (entry.completed ? ' agenda-completed' : ''));
    if (task && entry.type === 'check') {
      const check = element('input');
      Object.assign(check, { type: 'checkbox', checked: entry.completed, id: 'calendar-check-' + entry.id });
      check.setAttribute('aria-label', (entry.completed ? '取消完成' : '完成') + '「' + entry.name + '」');
      check.addEventListener('change', () => void updateTask(entry, 'task.plan.check', { completed: check.checked }, check));
      row.append(check);
    }
    const open = button(undefined, () => editEntry(entry), 'agenda-entry quiet', 'entry-calendar-' + entry.kind + '-' + entry.id);
    open.setAttribute('aria-label', '編輯' + labelOf(entry) + '「' + entry.name + '」');
    if (!task) open.append(element('span', entry.start + ' - ' + entry.end, 'agenda-time numeric'));
    open.append(element('strong', entry.name, 'agenda-title'));
    if (task && entry.type === 'quantity') open.append(element('span', entry.current + ' / ' + entry.target + ' ' + entry.unit, 'agenda-time numeric'));
    row.append(open);
    const actions = element('div', undefined, 'agenda-actions');
    actions.append(...taskLinks(entry));
    appendDelete(actions, entry, row);
    row.append(actions);
    if (task && entry.type === 'quantity') {
      const form = element('form', undefined, 'agenda-progress');
      const input = element('input');
      Object.assign(input, { id: 'calendar-progress-' + entry.id, type: 'number', min: '0', max: '1000000', step: 'any', required: true, value: entry.current });
      input.setAttribute('aria-label', '「' + entry.name + '」目前數量');
      const save = element('button', '更新', 'button quiet');
      save.type = 'submit';
      form.append(input, element('span', '/ ' + entry.target + ' ' + entry.unit, 'numeric'), save);
      form.addEventListener('submit', event => {
        event.preventDefault();
        void updateTask(entry, 'task.plan.progress', { current: input.valueAsNumber }, save);
      });
      row.append(form);
    }
    return row;
  }

  async function editEntry(entry) {
    let item;
    if (!await perform(async () => { item = await readItem(entry); })) return;
    if (entry.kind === 'task') openEditor('task.plan.edit', item, item.date);
    else openEvent(item.date, item);
  }

  function renderMemo() {
    const filter = byId('memo-filter').value;
    const groups = new Map();
    for (const entry of entries) {
      if (filter === 'incomplete' && (entry.kind !== 'task' || entry.completed)) continue;
      if (['event','task'].includes(filter) && entry.kind !== filter) continue;
      if (!groups.has(entry.date)) groups.set(entry.date, []);
      groups.get(entry.date).push(entry);
    }
    board.replaceChildren(...[...groups].map(([date, items]) => {
      const section = element('section', undefined, 'memo-date-group');
      const header = element('h3', shortDate.format(dayDate(date)) + ' ' + weekday.format(dayDate(date)));
      const list = element('ul', undefined, 'memo-date-list');
      for (const entry of items) {
        const row = element('li', undefined, 'memo-row ' + entry.kind + (entry.completed ? ' agenda-completed' : ''));
        const card = button(undefined, () => openDetail(entry), 'memo-entry quiet', 'entry-memo-' + entry.kind + '-' + entry.id);
        card.append(element('span', labelOf(entry), 'memo-kind'), element('strong', entry.name, 'agenda-title'),
          element('span', timingOf(entry), 'memo-time numeric'));
        const actions = element('div', undefined, 'memo-actions');
        actions.append(button('編輯', () => editEntry(entry)));
        actions.append(...taskLinks(entry));
        appendDelete(actions, entry, row);
        row.append(card, actions);
        list.append(row);
      }
      section.append(header, list);
      return section;
    }));
    byId('memo-empty').hidden = groups.size > 0;
  }

  function taskLinks(entry, close) {
    if (entry.kind !== 'task' || !linkTo) return [];
    const links = [];
    if (entry.date === getToday()) links.push(linkTo('today', entry.id, '今日任務', close));
    if (entry.date < getToday() && byId('history').hidden) links.push(linkTo('history', entry.id, '歷史紀錄', close, entry.date));
    if (entry.date > getToday() && byId('calendar').hidden) links.push(linkTo('calendar', entry.id, '行事曆', close, entry.date));
    if (entry.templateId ?? entry.recurringId) links.push(linkTo('recurring', entry.templateId ?? entry.recurringId, '值勤簿', close));
    return links;
  }

  function render() {
    const focused = document.activeElement?.id;
    const [year, monthNumber] = month.split('-').map(Number);
    document.querySelectorAll('[data-month-label]').forEach(label => { label.textContent = String(year).padStart(4, '0') + ' 年 ' + twoDigits(monthNumber) + ' 月'; });
    document.querySelectorAll('[data-month-step]').forEach(control => {
      control.disabled = shiftMonth(month, Number(control.dataset.monthStep)) === null;
    });
    renderCalendar();
    renderMemo();
    if (focused && document.activeElement === document.body) byId(focused)?.focus({ preventScroll: true });
  }

  function addDetailRow(label, value) {
    byId('planner-detail-meta').append(element('dt', label), element('dd', value));
  }

  const readItem = entry => request('/api/planner/item?' + new URLSearchParams({ kind: entry.kind, id: entry.id }));

  async function removeEntry(entry, item, fromDetail = false, row) {
    const task = entry.kind === 'task';
    const consequence = task && item.completed ? ' 這會撤回 ' + item.earnedXp + ' XP。' : '';
    if (!window.confirm('刪除 ' + item.date + ' 的' + labelOf(entry) + '「' + item.name + '」？' + consequence +
      (task ? ' 既有延續副本會保留。' : ''))) return;
    const details = task ? { id: item.id, taskDate: item.date, confirmCompleted: item.completed, expected: JSON.stringify(item) } :
      { id: item.id, expected: JSON.stringify(item) };
    const target = fromDetail ? 'planner-detail-error' : 'error';
    const operation = () => change(task ? 'task.plan.delete' : 'event.delete', details, { message: '已刪除' + labelOf(entry), target });
    if (await (row ? taskAction(row, operation, { hide: true }) : operation())) {
      if (fromDetail) detail.close();
      await reload();
      await onChanged();
      if (!byId('calendar').hidden) byId('day-' + selected)?.focus({ preventScroll: true });
      else byId('page-title').focus({ preventScroll: true });
    }
  }

  function appendDelete(row, entry, owner = row) {
    const remove = button('刪除', async () => {
      let item;
      if (await perform(async () => { item = await readItem(entry); }) && remove.isConnected) {
        await removeEntry(entry, item, false, owner);
      }
    }, 'quiet danger planner-delete');
    remove.setAttribute('aria-label', '刪除' + labelOf(entry) + '「' + entry.name + '」');
    row.append(remove);
  }

  function openDetail(entry) {
    void perform(async () => {
      const item = await readItem(entry);
      const isTask = entry.kind === 'task';
      byId('planner-detail-title').textContent = item.name;
      byId('planner-detail-meta').replaceChildren();
      addDetailRow('類別', isTask ? (item.type === 'quantity' ? '每日任務 · 數量型' : '每日任務 · 一般勾選') : item.category);
      addDetailRow('時間', dateFormat.format(dayDate(item.date)) + (isTask ? '' : ' · ' + item.start + '–' + item.end));
      if (isTask) {
        addDetailRow('狀態', item.completed ? '已完成 · +' + item.earnedXp + ' XP' : '未完成');
        if (item.type === 'quantity') addDetailRow('進度', item.current + ' / ' + item.target + ' ' + item.unit);
      }
      byId('planner-detail-notes').textContent = item.notes || '未填寫。';
      const actions = byId('planner-detail-actions');
      actions.replaceChildren();
      actions.append(button('編輯', () => {
          detail.close();
          if (isTask) openEditor('task.plan.edit', item, item.date);
          else openEvent(item.date, item);
        }), button('刪除', () => removeEntry(entry, item, true), 'quiet danger'));
      if (isTask) {
        actions.append(...taskLinks({ ...entry, ...item }, () => detail.close()));
        if (item.type === 'check') actions.append(button(item.completed ? '撤回完成' : '完成', async event => {
          if (await taskAction(actions, () => change('task.plan.check', {
            id: item.id, taskDate: item.date, completed: !item.completed, expected: JSON.stringify(item)
          }, { target: 'planner-detail-error', message: '已更新任務' }))) {
            detail.close();
            await reload();
            await onChanged();
          }
        }));
        if (item.type === 'quantity') {
          const form = element('form', undefined, 'agenda-progress');
          const current = element('input');
          Object.assign(current, { type: 'number', min: '0', max: '1000000', step: 'any', required: true, value: item.current });
          current.setAttribute('aria-label', '目前數量');
          const save = element('button', '更新進度', 'button quiet');
          save.type = 'submit';
          form.append(current, element('span', '/ ' + item.target + ' ' + item.unit), save);
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (await taskAction(actions, () => change('task.plan.progress',
              { id: item.id, taskDate: item.date, current: current.valueAsNumber, expected: JSON.stringify(item) }, { target: 'planner-detail-error' }))) {
              detail.close();
              await reload();
              await onChanged();
            } else current.value = item.current;
          });
          actions.append(form);
        }
      }
      setError('', 'planner-detail-error');
      detail.showModal();
    });
  }

  function setTime(prefix, value) {
    const [hours, minutes] = value.split(':');
    byId(prefix + '-hour').value = hours;
    byId(prefix + '-minute').value = minutes;
  }

  function getTime(prefix) {
    return byId(prefix + '-hour').value + ':' + byId(prefix + '-minute').value;
  }

  function openEvent(date, item) {
    if (!getToday() || eventEditor.open) return;
    eventContext = { id: item?.id, date: getToday(), expected: item ? JSON.stringify(item) : undefined,
      requestId: item ? undefined : crypto.randomUUID() };
    byId('event-editor-title').textContent = item ? '編輯活動' : '新增活動';
    byId('event-name').value = item?.name ?? '';
    byId('event-date').value = date;
    byId('event-category').value = item?.category ?? '一般';
    byId('event-notes').value = item?.notes ?? '';
    setTime('start', item?.start ?? '09:00');
    setTime('end', item?.end ?? '10:00');
    setError('', 'event-editor-error');
    eventEditor.showModal();
    byId('event-name').focus();
  }

  for (const prefix of ['start', 'end']) {
    byId(prefix + '-hour').append(...Array.from({ length: 24 }, (_, hour) => new Option(twoDigits(hour), twoDigits(hour))));
    byId(prefix + '-minute').append(...Array.from({ length: 12 }, (_, step) => new Option(twoDigits(step * 5), twoDigits(step * 5))));
  }
  byId('event-form').addEventListener('submit', async event => {
    event.preventDefault();
    const { id, date, expected, requestId } = eventContext;
    const content = Object.fromEntries(new FormData(event.currentTarget));
    content.start = getTime('start');
    content.end = getTime('end');
    const action = id ? 'event.edit' : 'event.create';
    if (await change(action, { ...(id ? { id, expected } : { requestId }), content }, { date, message: '已儲存活動', target: 'event-editor-error' })) {
      eventEditor.close();
      selectDate(content.date);
      reload();
    }
  });
  calendarDays.addEventListener('keydown', event => {
    const offsets = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 };
    if (!Object.hasOwn(offsets, event.key) || !event.target.dataset.date) return;
    const day = dayDate(event.target.dataset.date);
    day.setUTCDate(day.getUTCDate() + offsets[event.key]);
    const date = day.toISOString().slice(0, 10);
    if (date.slice(0, 7) === month) chooseDay(date, true);
    event.preventDefault();
  });
  byId('memo-filter').addEventListener('change', renderMemo);
  document.querySelectorAll('[data-close-dialog]').forEach(control =>
    control.addEventListener('click', () => byId(control.dataset.closeDialog).close()));
  document.querySelectorAll('[data-month-step]').forEach(control => control.addEventListener('click', () => {
    const today = getToday();
    if (!month || !today) return;
    const next = shiftMonth(month, Number(control.dataset.monthStep));
    if (!next) return;
    selectDate(next === today.slice(0, 7) ? today : next + '-01');
    reload();
  }));
  document.querySelectorAll('[data-planner-today]').forEach(control => control.addEventListener('click', () => {
    if (!getToday()) return;
    selectDate(getToday());
    reload();
  }));
  document.querySelectorAll('[data-event-add]').forEach(control =>
    control.addEventListener('click', () => openEvent(selected ?? getToday())));
  document.querySelectorAll('[data-planned-task-add]').forEach(control => control.addEventListener('click', () => {
    const date = selected ?? getToday();
    if (date) openEditor('task.plan.create', undefined, date);
  }));

  return {
    refresh,
    selectDate,
    getSelected: () => selected,
    openDetail,
    closeDialogs: () => {
      if (detail.open) detail.close();
      if (eventEditor.open) eventEditor.close();
    }
  };
}
