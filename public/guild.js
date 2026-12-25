import { chatAgents, isChatAgent } from './chat-agents.js';
import { cast, imageAsset } from './guild-art.js';
import { guildLimits, roles, skills } from './guild-catalog.js';
import { setupReceptionMeeting } from './reception-meeting.js';
import { setupReceptionAdk, setupDesk } from './reception-adk.js';

const statusLabels = {
  queued: '排隊', running: '執行中', done: '完成', failed: '失敗',
  cancelled: '已取消', 'timed-out': '已逾時', interrupted: '服務或還原造成中斷',
  'restore-cancelled': '還原後需重新確認 Gemini 委託'
};
export const commissionStatus = job => statusLabels[job.log.at(-1)?.event] ?? statusLabels[job.status];
const resultLabels = { plan: '計畫範例', summary: '摘要範例', candidate: '候選機制', specification: '設計規格草案' };
const formatTime = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'short', timeStyle: 'medium' });

const avatarForRole = { master: cast.seravia.avatar, clerk: cast.seraphina.avatar, miner: cast.grik.avatar, smith: cast.brandr.avatar };
const guildPath = '/api/guild';
const projectPath = '/api/ai-dashboard';

export function setupGuild({ byId, request, element, button, refreshResearch }) {
  const get = id => byId('guild-' + id);
  const showMeeting = setupReceptionMeeting(get, request, element);
  const mineResearch = byId('mine-research');
  const researchEntry = byId('mine-research-entry');
  const simulationEntry = byId('mine-simulation-entry');
  let showResearch = true;
  const projectForm = get('project-form');
  const roleForm = get('role-form');
  const commissionForm = get('commission-form');
  const commissionSubmit = get('commission-submit');
  const previewDialog = get('commission-preview');
  const previewConfirm = get('preview-confirm');
  const previewClose = get('preview-close');
  const previewError = get('preview-error');
  const inputs = commissionForm.elements;
  const historyRole = get('history-role');
  let area;
  let refreshId = 0;
  let board = { projects: [], tasks: [] };
  let guild = { roles: {}, commissions: [], paused: false };
  let editingProject = '';
  let timer;
  let saving = false;
  let renderedHistory;
  let historyLimit = 20;
  let targetJobId;
  let preview;
  let previewRequest;

  const post = (path, body) => request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const projectName = id => board.projects.find(project => project.id === id)?.name ?? '未指定專案';
  const receptionAccepting = () => guild.roles.reception?.acceptingCommissions !== false;
  // One mounted dialog. Detached instances keep their own draft, upload consent and history.
  const template = get('chat').cloneNode(true);
  const desks = new Map();
  let chatRole = 'reception';
  let chatOnly = false;
  function openDesk(id) {
    if (!desks.has(id)) {
      const root = template.cloneNode(true);
      root.setAttribute('aria-label', chatAgents[id].title + '對話');
      const controls = setupDesk(key => root.querySelector('#guild-' + key), post, id);
      desks.set(id, { root, ...controls });
    }
    const entry = desks.get(id);
    if (get('chat') !== entry.root) get('chat').replaceWith(entry.root);
  }
  const showAdk = setupReceptionAdk(get, request, element, button, data => desks.get(chatRole)?.update(data));

  function options(select, choices, selected = select.value) {
    if (select.options.length === choices.length &&
        choices.every(([value, label], index) => select.options[index].value === value &&
          select.options[index].textContent === label)) {
      if (select.value !== selected) select.value = selected;
      return;
    }
    select.replaceChildren(...choices.map(([value, label]) => {
      const option = element('option', label);
      option.value = value;
      return option;
    }));
    if (choices.some(([value]) => value === selected)) select.value = selected;
  }

  const roleOptions = Object.entries(roles).map(([id, role]) => [id, role.name]);
  options(inputs.roleId, roleOptions);
  options(historyRole, [['', '全部角色'], ...roleOptions]);
  roleForm.elements.guidance.maxLength = guildLimits.guidance;
  for (const key of ['objective', 'constraints', 'deliverables', 'acceptanceCriteria']) {
    inputs[key].maxLength = guildLimits[key];
  }

  function report(message = '') {
    get('error').textContent = message;
    get('error').hidden = !message || !mineResearch.hidden;
  }

  function editProject(project, focus = true) {
    editingProject = project?.id ?? '';
    get('project-label').textContent = project ? '編輯專案名稱' : '新增專案';
    get('project-cancel').hidden = !project;
    projectForm.elements.name.value = project?.name ?? '';
    projectForm.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
    if (focus) projectForm.elements.name.focus();
  }

  function renderBoard() {
    const query = get('project-filter').value.trim().toLocaleLowerCase();
    const counts = new Map();
    for (const task of board.tasks) {
      const count = counts.get(task.project) ?? { all: 0, done: 0 };
      count.all++;
      if (task.status === 'done') count.done++;
      counts.set(task.project, count);
    }
    const projects = board.projects.filter(project => project.name.toLocaleLowerCase().includes(query));
    const rows = projects.map(project => {
      const item = element('li');
      const count = counts.get(project.id);
      const progress = element('div');
      const title = element('strong', project.name, 'poster-title');
      title.title = project.name;
      progress.append(title,
        element('p', count ? '已完成 ' + count.done + ' / ' + count.all : '尚無 AI 待辦（0 / 0）', 'muted'));
      const rename = button('編輯', () => editProject(project));
      rename.setAttribute('aria-label', '編輯專案「' + project.name + '」');
      const remove = button('刪除', () => {
        if (!window.confirm('刪除專案「' + project.name + '」？關聯的 AI 待辦、對話與委託會保留並解除專案歸屬。')) return;
        void save(remove, projectPath, { action: 'project.delete', id: project.id, expectedName: project.name },
          '已刪除專案。', () => { if (editingProject === project.id) editProject(); });
      }, 'quiet danger');
      remove.setAttribute('aria-label', '刪除專案「' + project.name + '」');
      const controls = element('div', undefined, 'poster-actions');
      controls.append(rename, remove);
      item.className = 'notice-poster';
      item.append(progress, controls);
      return item;
    });
    if (!rows.length) rows.push(element('li', query ? '沒有符合篩選的專案。' : '尚無專案。', 'muted'));
    get('projects').replaceChildren(...rows);
  }

  function renderRole(settingsOnly = false) {
    const role = roles[area];
    const config = guild.roles[area] ?? role;
    roleForm.elements.guidance.value = config.guidance;
    get('reception-settings').hidden = area !== 'reception';
    roleForm.elements.acceptingCommissions.checked = receptionAccepting();
    const fieldset = get('skills');
    const labels = Object.entries(skills).map(([id, [name, description]]) => {
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      input.name = 'skill';
      input.value = id;
      input.checked = config.skillIds.includes(id);
      label.append(input, element('span', name + ' · ' + description));
      return label;
    });
    fieldset.replaceChildren(fieldset.querySelector('legend'), ...labels);
    renderEquipped();
    if (settingsOnly) return;
    get('role-name').textContent = role.name;
    get('role-description').textContent = role.description;
    get('role-duties').textContent = role.duties;
    get('default-skills').textContent = '預設 Skills · ' + role.skillIds.map(id => skills[id][0]).join('、');
    imageAsset(get('portrait'), avatarForRole[role.portrait]);
  }

  function setRoleLoading(loading) {
    roleForm.elements.guidance.disabled = loading;
    roleForm.querySelector('button').disabled = loading;
    get('reception-settings').disabled = loading;
    get('skills').disabled = loading;
  }

  function renderEquipped() {
    const names = new FormData(roleForm).getAll('skill').map(id => skills[id][0]);
    get('equipped').textContent = names.length ? '已選 Skills · ' + names.join('、') : '尚未選擇 Skills。';
  }

  function renderHistory() {
    const jobs = guild.commissions;
    const queued = jobs.filter(job => job.status === 'queued').length;
    const running = jobs.find(job => job.status === 'running');
    const queueText = guild.paused ? '模擬佇列暫停 · 待處理 ' + (queued + Number(Boolean(running))) + ' 筆'
      : running ? (running.geminiSource ? 'Gemini 執行中' : '模擬執行中') + ' · ' + roles[running.roleId].name + ' · 排隊 ' + queued + ' 筆'
        : queued ? '模擬排隊 · ' + queued + ' 筆' : '模擬佇列待命';
    if (get('queue-status').textContent !== queueText) get('queue-status').textContent = queueText;
    get('resume').hidden = !guild.paused;
    const matches = jobs.filter(job => !historyRole.value || job.roleId === historyRole.value).reverse();
    const targetIndex = targetJobId ? matches.findIndex(job => job.id === targetJobId) : -1;
    historyLimit = Math.max(historyLimit, targetIndex + 1);
    const visible = matches.slice(0, historyLimit);
    const signature = JSON.stringify([visible, board.projects, matches.length]);
    if (signature === renderedHistory) return;
    renderedHistory = signature;
    const list = get('history-jobs');
    const focusedAction = document.activeElement?.dataset.historyAction;
    const focusedJob = focusedAction ? document.activeElement.closest('details').dataset.id : undefined;
    const openIds = new Set([...list.querySelectorAll('details[open]')].map(node => node.dataset.id));
    list.replaceChildren(...visible.map(job => {
      const item = element('li');
      const details = element('details');
      details.dataset.id = job.id;
      details.open = openIds.has(job.id);
      const reception = job.roleId === 'reception';
      const cloud = Boolean(job.geminiSource);
      const mode = cloud ? 'Gemini' : '模擬';
      const reviewStatus = job.reviewedAt ? '已人工確認' : '待人工確認';
      const status = job.log.at(-1).event === 'interrupted' ? '中斷' : statusLabels[job.status];
      const reviewLabel = reception && job.result ? ' · ' + reviewStatus : '';
      details.append(element('summary', mode + status + ' · ' + job.objective + reviewLabel),
        element('p', roles[job.roleId].name + ' · ' + projectName(job.projectId), 'muted'));
      for (const [key, label] of [['constraints', '限制'], ['deliverables', '預期成果'], ['acceptanceCriteria', '驗收條件']]) {
        if (job[key]) details.append(element('p', label + ' · ' + job[key]));
      }
      if (job.inputRefs.length) {
        const source = jobs.find(entry => entry.id === job.inputRefs[0]);
        details.append(element('p', '引用礦山候選機制 · ' + source.objective));
      }
      if (job.productionInput) details.append(element('p', '來源製作項目 · ' + job.productionInput.name));
      if (cloud) details.append(element('p', '合成文書 · ' + job.geminiSource + ' · ' + job.geminiModel));
      if (job.roleSettings) {
        const names = job.roleSettings.skillIds.map(id => skills[id][0]).join('、');
        details.append(element('p', '送出時的角色設定', 'gold'),
          element('p', job.roleSettings.guidance || '未填角色指引。', 'detail-notes'),
          element('p', names ? 'Skills · ' + names : '未選擇 Skills。', 'muted'));
      }
      if (job.result) {
        const title = cloud ? 'Gemini 成果預覽' : reception ? '模擬成果預覽' :
          job.productionInput ? '模擬規格草案' : '模擬成果 · ' + resultLabels[job.result.kind];
        details.append(element('p', title), element('p', job.result.text, 'gold detail-notes'));
        if (cloud) {
          const { category, actions, modelVersion } = job.geminiResult;
          details.append(element('p', '模型版本 · ' + (modelVersion ?? '未回報')),
            element('p', '分類 · ' + category),
            element('p', '待辦 · ' + (actions.join('、') || '無')));
        }
        if (reception) {
          if (job.reviewedAt) {
            details.append(element('p', '確認時間 · ' + formatTime.format(new Date(job.reviewedAt)), 'muted'));
          } else {
            details.append(element('p', '確認只記錄審查時間。', 'muted'));
            const review = button(cloud ? '確認 Gemini 成果' : '確認模擬成果', () => save(review, guildPath,
              { action: 'commission.review', id: job.id, expectedText: job.result.text,
                expectedDetails: JSON.stringify(job.geminiResult) }, '已確認' + mode + '成果。',
              () => { targetJobId = job.id; }));
            review.dataset.historyAction = 'review';
            details.append(review);
          }
        }
      }
      if (job.error) details.append(element('p', (reception ? '原因 · ' : '') + job.error, 'error'));
      if (reception && job.status === 'timed-out') {
        details.append(element('p', '原因 · ' + (cloud
          ? '本機等待已逾時。若請求已送出，Google 端的處理狀態未知。'
          : '本機模擬執行已達時間上限。'), 'error'));
      }
      const log = element('ol', undefined, 'muted');
      for (const entry of job.log) {
        const time = element('time', formatTime.format(new Date(entry.at)));
        time.dateTime = entry.at;
        const event = element('li');
        event.append(time, ' · ' + statusLabels[entry.event]);
        log.append(event);
      }
      if (reception) details.append(element('p', '執行日誌'));
      details.append(log);
      if (reception && ['queued', 'running'].includes(job.status)) {
        const cancel = button('取消' + mode + '委託', () => save(cancel, guildPath,
          { action: 'commission.cancel', id: job.id }, '已取消櫃檯' + mode + '委託。',
          () => { targetJobId = job.id; }));
        cancel.dataset.historyAction = 'cancel';
        details.append(cancel);
      }
      item.append(details);
      return item;
    }));
    if (focusedJob) {
      const details = [...list.querySelectorAll('details')].find(node => node.dataset.id === focusedJob);
      (details?.querySelector('[data-history-action="' + focusedAction + '"]') ?? details?.querySelector('summary'))?.focus();
    }
    if (!visible.length) list.append(element('li', '尚無模擬委託。', 'muted'));
    if (matches.length > visible.length) {
      const more = element('li');
      more.append(button('顯示更早的紀錄', () => {
        historyLimit += 20;
        renderHistory();
        list.children[visible.length]?.querySelector('summary')?.focus();
      }));
      list.append(more);
    }
  }

  function openTargetJob() {
    if (!targetJobId) return;
    const details = [...get('history-jobs').querySelectorAll('details')].find(node => node.dataset.id === targetJobId);
    targetJobId = undefined;
    if (details) details.open = true;
    (details?.querySelector('summary') ?? get('history-role')).focus();
  }

  function renderCommissionAvailability() {
    const accepting = receptionAccepting();
    const selectingReception = inputs.roleId.value === 'reception';
    const cloud = selectingReception && inputs.mode.value === 'gemini';
    const unavailable = selectingReception && !accepting;
    const message = accepting ? '已儲存狀態：接收新委託。'
      : '已儲存狀態：停止接收新委託。已送出的委託依原順序處理。';
    const label = cloud ? '預覽 Gemini 委託' : selectingReception ? '預覽模擬委託' : '送出模擬委託';
    get('commission-mode').hidden = !selectingReception;
    get('gemini-source').hidden = !cloud;
    inputs.sourceId.required = cloud;
    inputs.sourceId.disabled = !cloud;
    for (const id of ['commission-project', 'commission-extras']) get(id).hidden = cloud;
    get('commission-objective').hidden = cloud;
    inputs.objective.disabled = cloud;
    get('dispatch-title').textContent = selectingReception ? '櫃檯委託' : '模擬委託';
    get('dispatch-description').textContent = cloud
      ? '僅將選定的內建合成文書與固定整理指引送至 Google Gemini。'
      : '在本機依序執行，成果為範例。';
    if (get('reception-state').textContent !== message) get('reception-state').textContent = message;
    get('commission-availability').hidden = !unavailable;
    if (unavailable) get('commission-availability').textContent = '櫃檯已停止接收委託，請從任務紀錄與管理重新開啟。';
    commissionSubmit.disabled = saving || unavailable || (selectingReception && roleForm.elements.guidance.disabled);
    if (commissionSubmit.textContent !== label) commissionSubmit.textContent = label;
  }

  function renderProgress() {
    renderCommissionAvailability();
    const selectingCandidate = inputs.roleId.value === 'forge';
    get('input-ref').hidden = !selectingCandidate;
    options(inputs.candidate, [['', '不引用候選機制'], ...guild.commissions
      .filter(job => job.roleId === 'mine' && job.status === 'done')
      .map(job => [job.id, job.objective + ' · ' + formatTime.format(new Date(job.log[0].at))])]);
    renderHistory();
  }

  async function refresh(full = true) {
    if (chatOnly) return;
    const id = ++refreshId;
    window.clearTimeout(timer);
    try {
      if (area === 'bounty') {
        const data = await request(projectPath);
        if (id !== refreshId) return;
        board = data;
        renderBoard();
      } else if (area) {
        const [current, projects] = await Promise.all([request(guildPath), full ? request(projectPath) : board]);
        if (id !== refreshId) return;
        guild = current;
        board = projects;
        if (full) {
          options(inputs.projectId, [['', '未指定專案'], ...board.projects.map(project => [project.id, project.name])]);
          setRoleLoading(false);
          renderRole(true);
        }
        renderProgress();
        openTargetJob();
      }
    } catch (error) {
      if (id === refreshId) report(error.message);
    } finally {
      if (id === refreshId && area && area !== 'bounty' && !chatOnly) {
        timer = window.setTimeout(() => { void refresh(roleForm.elements.guidance.disabled); }, 600);
      }
    }
  }

  function renderMineEntries() {
    const inMine = area === 'mine';
    byId('mine-entries').hidden = !inMine;
    mineResearch.hidden = !(inMine && showResearch);
    get('room').hidden = chatOnly || !area || area === 'bounty' || !mineResearch.hidden;
    report(get('error').textContent);
    get('feedback').hidden = !mineResearch.hidden;
    researchEntry.setAttribute('aria-pressed', String(showResearch));
    simulationEntry.setAttribute('aria-pressed', String(!showResearch));
    if (!mineResearch.hidden) void refreshResearch();
  }

  function navigate(next, jobId, tab, action) {
    const chat = next === 'reception' && !jobId && action !== 'history' && !location.hash.startsWith('#adk-run-');
    if (next === 'mine') showResearch = !jobId && tab !== 'simulation';
    const selectedAgent = chat && action === 'chat' && isChatAgent(tab) ? tab : 'reception';
    if (next === area && !jobId && chat === chatOnly && selectedAgent === chatRole) {
      if (area === 'mine') renderMineEntries();
      return;
    }
    preview = previewRequest = undefined;
    if (area === 'bounty' && editingProject) editProject(null, false);
    if (previewDialog.open) previewDialog.close();
    area = next;
    if (chatRole !== selectedAgent) desks.get(chatRole)?.update(null);
    chatRole = selectedAgent;
    if (chat) openDesk(chatRole);
    chatOnly = chat;
    get('chat').hidden = !chat;
    commissionForm.closest('.guild-dispatch').hidden = area === 'reception';
    get('desk-engine').textContent = '模型與工具由對話自動套用，語氣與指令可在公會儀器調整。';
    showMeeting(area === 'reception' && !chat);
    showAdk(chat ? chatRole : Object.hasOwn(roles, area) ? area : null, chat);
    targetJobId = jobId;
    get('view').hidden = !area;
    get('board').hidden = area !== 'bounty';
    renderMineEntries();
    get('flow').hidden = area !== 'mine' && area !== 'forge';
    report();
    get('feedback').textContent = '';
    if (chat) {
      refreshId++;
      clearTimeout(timer);
      return;
    }
    if (area && area !== 'bounty') {
      inputs.roleId.value = area;
      historyRole.value = area;
      historyLimit = 20;
      setRoleLoading(false);
      renderRole();
      setRoleLoading(true);
      renderProgress();
    }
    void refresh();
  }

  async function save(control, path, body, message, onSaved, full = false, onError = error => report(error.message)) {
    if (saving) return;
    saving = true;
    control.disabled = true;
    renderCommissionAvailability();
    const currentArea = area;
    report();
    try {
      const result = await post(path, body);
      if (area === currentArea) {
        onSaved?.(result);
        get('feedback').textContent = message;
        await refresh(full);
      }
    } catch (error) {
      if (area === currentArea) onError(error);
    } finally {
      control.disabled = false;
      saving = false;
      renderCommissionAvailability();
    }
  }

  function resetCommission(roleId) {
    commissionForm.reset();
    inputs.roleId.value = roleId;
    historyRole.value = roleId;
    historyLimit = 20;
  }

  async function openReceptionPreview(body) {
    const attempt = {};
    previewRequest = attempt;
    saving = true;
    renderCommissionAvailability();
    report();
    let draft;
    try {
      draft = await post(guildPath, body);
    } catch (error) {
      if (previewRequest === attempt) report(error.message);
    } finally {
      saving = false;
      renderCommissionAvailability();
    }
    if (previewRequest !== attempt) return;
    previewRequest = undefined;
    if (!draft) return;
    preview = draft;
    const rows = draft.gemini ? [
      ['模型', draft.gemini.model],
      ['整理指引版本', draft.gemini.profile.version],
      ['文書技能', draft.gemini.profile.skillIds.map(id => skills[id][0]).join('、')],
      ['來源', draft.geminiSource],
      ['將傳送的合成文書', draft.gemini.document]
    ] : [
      ['角色', roles.reception.name],
      ['專案', draft.projectName || '未指定專案'],
      ['委託目標', draft.form.objective],
      ...[['限制', draft.form.constraints], ['預期成果', draft.form.deliverables], ['驗收條件', draft.form.acceptanceCriteria]]
        .filter(([, value]) => value.trim()),
      ['已儲存的角色指引', draft.roleSettings.guidance],
      ['已儲存的 Skills', draft.roleSettings.skillIds.map(id => skills[id][0]).join('、')]
    ];
    const mode = draft.gemini ? 'Gemini' : '模擬';
    get('commission-preview-title').textContent = '確認櫃檯' + mode + '委託';
    get('preview-scope').textContent = draft.gemini
      ? '確認後會排隊，輪到時將下方文書與固定整理指引送至 Google Gemini。成果需人工審查。'
      : '離線模擬 · 工具及外部資料存取未啟用。';
    previewConfirm.textContent = '確認送出' + mode + '委託';
    get('preview-fields').replaceChildren(...rows.flatMap(([label, value]) =>
      [element('dt', label, 'gold'), element('dd', value || '未填寫', 'detail-notes')]));
    previewError.hidden = true;
    previewError.textContent = '';
    previewConfirm.hidden = false;
    previewDialog.showModal();
    get('commission-preview-title').focus();
  }

  previewClose.addEventListener('click', () => previewDialog.close());
  previewDialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  previewDialog.addEventListener('close', () => {
    if (previewDialog.open || !preview) return;
    preview = undefined;
    (commissionSubmit.disabled ? inputs.roleId : commissionSubmit).focus({ preventScroll: true });
  });
  previewConfirm.addEventListener('click', async () => {
    const selected = preview;
    if (!selected || !previewDialog.open || saving) return;
    previewClose.disabled = true;
    previewError.hidden = true;
    await save(previewConfirm, guildPath, { action: 'commission.confirm', previewId: selected.previewId },
      selected.gemini ? '已排入 Gemini 委託。' : '已送出模擬委託。', ({ id }) => {
        if (preview !== selected || !previewDialog.open) return;
        preview = undefined;
        previewDialog.close();
        resetCommission('reception');
        targetJobId = id;
      }, false, error => {
        if (preview !== selected || !previewDialog.open) return;
        previewError.textContent = error.message;
        previewError.hidden = false;
        previewConfirm.hidden = error.status === 409;
        previewError.focus();
      });
    previewClose.disabled = false;
  });

  get('project-filter').addEventListener('input', renderBoard);
  get('project-cancel').addEventListener('click', () => editProject());
  projectForm.addEventListener('submit', event => {
    event.preventDefault();
    void save(event.submitter, projectPath, { action: 'project.save', id: editingProject,
      name: projectForm.elements.name.value.trim() }, '已儲存專案。', () => editProject());
  });
  roleForm.addEventListener('change', renderEquipped);
  roleForm.addEventListener('submit', event => {
    event.preventDefault();
    const availability = area === 'reception'
      ? { acceptingCommissions: roleForm.elements.acceptingCommissions.checked }
      : {};
    void save(event.submitter, guildPath, {
      action: 'role.save', roleId: area, ...availability,
      settings: { guidance: roleForm.elements.guidance.value, skillIds: new FormData(roleForm).getAll('skill') }
    }, '已儲存角色設定。', () => roleForm.dispatchEvent(new Event('guild-draft-saved', { bubbles: true })));
  });
  inputs.roleId.addEventListener('change', renderProgress);
  inputs.mode.addEventListener('change', async () => {
    renderCommissionAvailability();
    if (inputs.mode.value === 'gemini' && inputs.sourceId.options.length === 1) {
      try {
        const { cases } = await request(guildPath + '/reception-cases');
        options(inputs.sourceId, [['', '請選擇合成文書'], ...cases.map(id => [id, id])]);
      } catch (error) {
        report(error.message);
      }
    }
  });
  historyRole.addEventListener('change', () => {
    historyLimit = 20;
    renderHistory();
  });
  commissionForm.addEventListener('submit', event => {
    event.preventDefault();
    if (commissionSubmit.disabled) return;
    const { candidate, mode, sourceId, ...form } = Object.fromEntries(new FormData(commissionForm));
    const inputRefs = form.roleId === 'forge' && candidate ? [candidate] : [];
    if (form.roleId === 'reception') {
      void openReceptionPreview(mode === 'gemini' ? { action: 'commission.previewGemini', sourceId }
        : { action: 'commission.preview', ...form, inputRefs });
      return;
    }
    void save(event.submitter, guildPath, { action: 'commission.create', ...form, inputRefs },
      '已送出模擬委託。', () => resetCommission(form.roleId));
  });
  get('resume').addEventListener('click', event => {
    void save(event.currentTarget, guildPath, { action: 'resume' }, '已繼續模擬佇列。');
  });
  return { navigate, refresh };
}
