const path = '/api/expedition';
const minute = 60_000;
const historyBatch = 10;
const modeOf = entry => entry?.mode ?? (entry?.goalName === '休息' || entry?.name === '休息' ? 'rest' : 'expedition');
const phaseLabels = {
  ready: '出發前', running: '遠征中', paused: '已暫停',
  confirmRunning: '放棄確認', confirmPaused: '放棄確認', completed: '已完成'
};

function countdown(ms) {
  const seconds = Math.ceil(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
}

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
}

export function setupExpedition({ byId, request, element, button, setError, onRecordsChanged = () => {} }) {
  const find = name => byId('expedition-' + name);
  const goal = find('goal');
  const name = find('name');
  const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'medium', hour12: false });
  const actions = ['pause', 'continue', 'abandon', 'return', 'save', 'discard'];
  let state;
  let visible = false;
  let reading;
  let saving = false;
  let receivedAt;
  let tickTimer;
  let nextCheck = 0;
  let historyLimit = historyBatch;
  let battle;
  let loadingBattle = false;
  let restAssetsLoaded = false;

  const completion = () => state?.completed ? state.records.at(-1) : null;
  const restMode = () => Boolean(state?.active ?? completion()) && modeOf(state.active ?? completion()) === 'rest';
  const goalInUse = entry => Boolean(state?.active && (state.active.goalId === entry.id ||
    (!state.active.goalId && state.active.goalName === entry.name)));

  async function loadRestAssets() {
    if (restAssetsLoaded) return;
    restAssetsLoaded = true;
    try {
      const { rest } = await request('/expedition/rest-assets.json');
      for (const [slot, id, path] of [['scene', 'rest-background', '/expedition/rest-scene.webp'],
        ['character', 'rest-character', '/expedition/rest-character.png']]) {
        const image = find(id);
        if (rest?.[slot] !== path) continue;
        image.addEventListener('load', () => { image.hidden = false; }, { once: true });
        image.addEventListener('error', () => { image.hidden = true; }, { once: true });
        image.src = path;
      }
    } catch { /* The built-in camp remains available. */ }
  }

  function clock(now) {
    const active = state.active;
    const entry = active ?? completion();
    const running = active?.status === 'running';
    const sinceFetch = running ? Math.max(0, now - receivedAt) : 0;
    const focused = entry ? Math.min(entry.plannedMs, entry.focusedMs + sinceFetch) : 0;
    return { id: entry?.id, started: Boolean(entry), running, elapsedSec: focused / 1000,
      totalSec: (entry?.plannedMs ?? 0) / 1000, focused, remaining: entry ? entry.plannedMs - focused : 0 };
  }

  async function loadBattle() {
    if (battle || loadingBattle) return;
    loadingBattle = true;
    try {
      const { mountBattle } = await import('./expedition/battle.js');
      find('track').hidden = false;
      battle = mountBattle(find('track').closest('.expedition-map'), now => visible && state && !restMode() ? clock(now) : null);
    } catch {
      // A server that has not been restarted can still display the native progress bar.
      find('track').hidden = !restMode();
    } finally {
      loadingBattle = false;
    }
  }

  function tick() {
    const now = performance.now();
    const { focused, remaining, running, elapsedSec, totalSec } = clock(now);
    find('countdown').textContent = countdown(remaining);
    const rest = restMode();
    find('focused').textContent = (rest ? '已休息 ' : '已專注 ') + duration(focused);
    if (!battle || rest) find('progress').value = totalSec ? elapsedSec / totalSec : 0;
    if (rest) {
      const percent = totalSec ? Math.min(100, Math.floor(elapsedSec / totalSec * 100)) : 0;
      const status = find('track').closest('.expedition-map').querySelector('.route-status');
      status.textContent = (completion() ? '休整完成' : '營地休整') + ' · ' + percent + '%';
      find('progress').setAttribute('aria-valuetext', status.textContent);
    }
    if (running && remaining === 0 && now >= nextCheck) {
      nextCheck = now + 1500;
      void refresh();
    }
  }

  function renderStage() {
    const active = state.active;
    const entry = active ?? completion();
    const phase = active?.status ?? (entry ? 'completed' : 'ready');
    const rest = restMode();
    const confirming = phase === 'confirmRunning' || phase === 'confirmPaused';
    const heading = find('state');
    heading.textContent = rest && phase === 'running' ? '營地休整' : phaseLabels[phase];
    heading.dataset.state = phase === 'ready' ? 'ready' : phase === 'completed' ? 'complete' : 'started';
    find('start-form').hidden = Boolean(entry);
    find('timer').hidden = !entry;
    find('controls').hidden = !active || confirming;
    find('confirm').hidden = !confirming;
    find('pause').hidden = phase !== 'running';
    find('continue').hidden = phase !== 'paused';
    find('next').hidden = phase !== 'completed';
    find('rest').hidden = phase !== 'completed' || rest;
    find('reward').hidden = phase !== 'completed';
    find('reward').textContent = phase === 'completed' ? (rest ? '營地休整完成 · 0 XP' :
      (entry.earnedXp ?? 0) + ' XP · 魔王擊敗' + (entry.earnedXp === undefined ? '（舊紀錄）' : '')) : '';
    const map = find('track').closest('.expedition-map');
    map.dataset.mode = rest ? 'rest' : 'expedition';
    find('rest-scene').hidden = !rest;
    find('rest-caption').textContent = phase === 'completed' ? '◆ 休整完成 ◆' : '營地休整';
    find('track').hidden = !rest && !battle && !loadingBattle;
    if (rest) {
      find('track').style.transform = '';
      map.querySelector('.boss-hud').hidden = true;
      void loadRestAssets();
    }
    find('details').textContent = entry ? entry.goalName + ' · 原訂 ' + entry.plannedMs / minute + ' 分鐘' : '';
    clearInterval(tickTimer);
    if (phase === 'running') tickTimer = setInterval(tick, 250);
    tick();
    battle?.();
  }

  function renderRecords() {
    find('empty').hidden = state.records.length > 0;
    find('more').hidden = state.records.length <= historyLimit;
    find('records').replaceChildren(...state.records.slice(-historyLimit).reverse().map(record => {
      const item = element('li', undefined, 'item expedition-record');
      const started = element('time', dateFormat.format(new Date(record.startedAt)));
      started.dateTime = record.startedAt;
      const result = record.result === 'completed' ? (modeOf(record) === 'rest' ? '休整完成' : '完成') : '未完成';
      const details = element('div', undefined, 'expedition-record-details muted');
      details.append(started, element('span', '原訂 ' + record.plannedMs / minute + ' 分鐘'),
        element('span', '實際 ' + duration(record.focusedMs)));
      const remove = button('刪除', () => {
        if (saving) return;
        const reward = record.earnedXp ?? 0;
        if (window.confirm('刪除「' + record.goalName + '」於 ' + started.textContent + ' 的遠征紀錄？' + (reward ? ' 將同步撤回 ' + reward + ' XP。' : ''))) {
          void change({ action: 'record.delete', id: record.id });
        }
      }, 'quiet danger');
      remove.setAttribute('aria-label', '刪除「' + record.goalName + '」' + started.textContent + ' 的遠征紀錄');
      if (record.earnedXp !== undefined) details.append(element('span', record.earnedXp + ' XP'));
      item.append(element('strong', record.goalName, 'item-name'),
        element('span', result, record.result === 'completed' ? 'green' : 'gold'), remove, details);
      return item;
    }));
  }

  function updateControls() {
    find('start').disabled = saving || !state?.goals.length || Boolean(state.active);
    goal.disabled = saving || !state?.goals.length;
    find('add').disabled = saving || !state;
    for (const control of find('goals').querySelectorAll('button')) {
      const entry = state?.goals.find(goal => goal.id === control.dataset.goalId);
      const locked = entry && goalInUse(entry);
      control.disabled = saving || Boolean(locked);
      control.title = locked ? '此目標正在使用，請先完成或放棄計時。' : '';
      control.textContent = locked ? '使用中' : '刪除';
    }
    for (const control of find('records').querySelectorAll('button')) control.disabled = saving;
    for (const action of actions) find(action).disabled = saving;
    find('next').disabled = saving;
    find('rest').disabled = saving;
    find('start').textContent = goal.selectedOptions[0]?.textContent === '休息' ? '開始休息' : '開始遠征';
  }

  function apply(next, selected = goal.value) {
    const focusedControl = actions.find(action => find(action) === document.activeElement);
    const sameGoals = state && JSON.stringify(state.goals) === JSON.stringify(next.goals);
    const recordsChanged = state ? JSON.stringify(state.records) !== JSON.stringify(next.records) : next.completed;
    state = next;
    receivedAt = performance.now();
    if (!sameGoals) {
      goal.replaceChildren(...state.goals.map(entry => new Option(entry.name, entry.id)));
      find('goals').replaceChildren(...state.goals.map(entry => {
        const item = element('li', undefined, 'item');
        const remove = button('刪除', async () => {
          if (goalInUse(entry) || saving) return;
          if (await change({ action: 'goal.delete', id: entry.id }) && visible) name.focus();
        }, 'quiet danger');
        remove.dataset.goalId = entry.id;
        remove.setAttribute('aria-label', '刪除目標「' + entry.name + '」');
        item.append(element('span', entry.name, 'item-body item-name'), remove);
        return item;
      }));
    }
    if (state.goals.some(entry => entry.id === selected)) goal.value = selected;
    find('no-goals').hidden = state.goals.length > 0;
    find('content').hidden = false;
    renderStage();
    renderRecords();
    updateControls();
    if (recordsChanged) void onRecordsChanged();
    if (visible && focusedControl && !find(focusedControl).getClientRects().length) focusStage();
  }

  function refresh() {
    if (saving) return Promise.resolve();
    if (reading) return reading;
    reading = (async () => {
      try {
        apply(await request(path));
        setError('', 'expedition-error');
        find('retry').hidden = true;
      } catch (error) {
        setError(error.message, 'expedition-error');
        find('retry').hidden = false;
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }

  async function change(input) {
    if (saving) return false;
    saving = true;
    updateControls();
    setError('', 'expedition-error');
    let failure;
    try {
      await reading;
      const next = await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
      });
      const selected = input.action === 'goal.create' ? next.goals.at(-1).id : goal.value;
      apply(next, selected);
      find('retry').hidden = true;
      return true;
    } catch (error) {
      failure = error;
    } finally {
      saving = false;
      updateControls();
    }
    if (failure.status === 409) await refresh();
    else find('retry').hidden = false;
    setError(failure.message, 'expedition-error');
    return false;
  }

  function focusStage() {
    if (!visible) return;
    const status = state.active?.status;
    const targets = { running: 'pause', paused: 'continue', confirmRunning: 'return', confirmPaused: 'return' };
    const target = status ? targets[status] : completion() ? 'next' : state.goals.length ? 'start' : 'name';
    find(target).focus();
  }

  find('start-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (await change({ action: 'start', goalId: goal.value, minutes: find('minutes').valueAsNumber })) focusStage();
  });
  goal.addEventListener('change', updateControls);
  find('goal-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (await change({ action: 'goal.create', name: name.value })) {
      name.value = '';
      if (visible) name.focus();
    }
  });
  for (const action of actions) {
    find(action).addEventListener('click', async () => {
      const { id, revision } = state.active;
      if (await change({ action, id, revision })) focusStage();
    });
  }
  find('next').addEventListener('click', async () => {
    const rest = restMode();
    if (await change({ action: 'plan', id: completion().id })) {
      if (rest) {
        const nextGoal = state.goals.find(entry => modeOf(entry) === 'expedition');
        if (nextGoal) goal.value = nextGoal.id;
        updateControls();
        goal.focus();
      } else focusStage();
    }
  });
  find('rest').addEventListener('click', async () => {
    if (await change({ action: 'rest', id: completion().id, minutes: 5 })) focusStage();
  });
  find('more').addEventListener('click', () => {
    const previousLimit = historyLimit;
    historyLimit += historyBatch;
    renderRecords();
    const firstAdded = find('records').children[previousLimit];
    firstAdded.tabIndex = -1;
    firstAdded.focus();
  });
  find('retry').addEventListener('click', () => void refresh());
  document.addEventListener('visibilitychange', () => {
    if (visible && !document.hidden) void refresh();
  });
  window.addEventListener('focus', () => {
    if (visible) void refresh();
  });
  return {
    refresh,
    navigate: (showing, focusGoal = false) => {
      visible = showing;
      battle?.();
      if (!showing) return;
      void loadBattle();
      void refresh().then(() => {
        if (visible && focusGoal && document.activeElement === byId('page-title') && name.getClientRects().length) {
          name.focus({ preventScroll: true });
        }
      });
    }
  };
}
