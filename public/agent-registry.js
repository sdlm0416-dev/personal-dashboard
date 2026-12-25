import { adkStatusLabels, skillReviewLabels, skillSnapshotDetails } from './reception-adk.js';

const taskPath = '/api/guild/reception-adk';
const registryPath = taskPath + '/registry';
export const customStatusLabels = { active: '已啟用', disabled: '已停用', archived: '已封存' };

export function setupAgentRegistry(get, request, element, selectedRole, applyChanges) {
  const create = get('[data-agent-create]');
  const edit = get('[data-agent-edit]');
  const skillForm = get('[data-skill-create]');
  const skillEdit = get('[data-skill-edit]');
  const archive = get('[data-agent-archive]');
  const lifecycle = get('[data-agent-lifecycle]');
  const arrange = get('[data-agent-arrange]');
  const message = get('[data-agent-management-status]');
  const skillMessage = get('[data-skill-status]');
  const runs = get('[data-agent-runs]');
  const newer = get('[data-agent-newer]');
  const older = get('[data-agent-older]');
  let agent;
  let editingKey;
  let listedSkills;
  let listedRuns;
  let editingSkill;
  let historyPage = 0;
  let historyRole;
  let actionsPending = false;
  let refreshVersion = 0;

  function post(path, body, role = selectedRole()) {
    return request(path + '?role=' + encodeURIComponent(role), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
  }

  async function update(action, body, submit, status = message) {
    if (actionsPending) return false;
    actionsPending = true;
    submit.disabled = true;
    try {
      const data = await post(registryPath, { action, ...body });
      submit.form?.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
      applyChanges(data);
      status.textContent = '已儲存變更。';
      return true;
    } catch (error) {
      status.textContent = error.message;
      return false;
    } finally {
      actionsPending = false;
      submit.disabled = false;
      renderLifecycle();
    }
  }

  function renderLifecycle() {
    const archived = agent?.status === 'archived';
    edit.hidden = archived;
    lifecycle.hidden = archived;
    archive.hidden = archived;
    arrange.hidden = archived;
    if (!agent || archived) return;
    lifecycle.textContent = agent.status === 'active' ? '停用 Agent' : '啟用 Agent';
    archive.disabled = agent.status !== 'disabled';
    arrange.disabled = agent.status !== 'active';
  }

  const formBody = form => Object.fromEntries(new FormData(form));
  const versioned = () => ({ id: agent.id, version: agent.version });
  create.addEventListener('submit', async event => {
    event.preventDefault();
    if (await update('agent.add', formBody(create), event.submitter)) {
      create.reset();
      edit.closest('details').open = true;
    }
  });
  edit.addEventListener('submit', event => {
    event.preventDefault();
    void update('agent.edit', { ...versioned(), ...formBody(edit) }, event.submitter);
  });
  lifecycle.addEventListener('click', () => void update(agent.status === 'active' ? 'agent.disable' : 'agent.enable', versioned(), lifecycle));
  archive.addEventListener('click', () => void update('agent.archive', versioned(), archive));
  skillForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (await update('skill.add', formBody(skillForm), event.submitter, skillMessage)) skillForm.reset();
  });
  function closeSkillEditor() {
    skillEdit.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
    editingSkill = undefined;
    skillEdit.hidden = true;
  }
  get('[data-skill-cancel]').addEventListener('click', closeSkillEditor);
  skillEdit.addEventListener('submit', async event => {
    event.preventDefault();
    const { id, version } = editingSkill;
    if (await update('skill.edit', { id, version, ...formBody(skillEdit) }, event.submitter, skillMessage)) closeSkillEditor();
  });

  function actionButton(label, perform) {
    const button = element('button', label, 'button quiet');
    button.type = 'button';
    button.addEventListener('click', () => void perform(button));
    return button;
  }

  async function changeTask(body, button) {
    const role = selectedRole();
    button.disabled = true;
    try {
      const data = await post(taskPath, body, role);
      if (selectedRole() === role) {
        refreshVersion++;
        message.textContent = '已更新任務。';
        if (body.action === 'schedule') historyPage = 0;
        if (historyPage === 0) renderRuns(data);
        else void refreshRuns(role);
      }
    } catch (error) {
      if (selectedRole() === role) message.textContent = error.message;
    } finally {
      button.disabled = false;
      renderLifecycle();
    }
  }
  arrange.addEventListener('click', () => void changeTask({ action: 'schedule', mode: 'offline', dueAt: null }, arrange));

  function renderRuns(data) {
    newer.disabled = data.historyPage === 0;
    older.disabled = !data.hasOlderRuns;
    const signature = JSON.stringify([data.historyPage, data.controls, data.runs]);
    if (listedRuns === signature) return;
    listedRuns = signature;
    runs.replaceChildren(...(data.runs.length ? data.runs.map(job => {
      const card = element('article', undefined, 'forge-paper');
      const config = job.agentSettings;
      card.append(element('p', adkStatusLabels[job.status] + ' · ' + new Date(job.createdAt).toLocaleString('zh-TW') +
        (job.reviewedAt ? ' · 已審查' : job.status === 'done' ? ' · 待人工審查' : '')));
      if (config) {
        card.append(element('p', config.identity?.name + ' · 設定版本 ' + config.version,
          'ai-muted'));
        const names = config.skillIds.map(id => config.skillDefinitions?.[id]?.[0] ?? id);
        if (names.length) card.append(element('p', 'Skills · ' + names.join('、'), 'ai-muted'));
        card.append(...skillSnapshotDetails(element, config));
      }
      if (job.result) card.append(element('pre', job.result, 'detail-notes'));
      if (agent?.status !== 'archived') {
        const buttons = element('div', undefined, 'ai-actions');
        if (data.controls.accepting && ['ready', 'held'].includes(job.status)) {
          buttons.append(actionButton('開始執行', button => changeTask({ action: 'start', id: job.id }, button)));
        }
        if (['ready', 'queued', 'held', 'running'].includes(job.status)) {
          buttons.append(actionButton('取消任務', button => changeTask({ action: 'cancel', id: job.id }, button)));
        }
        if (job.reviewDigest) {
          buttons.append(actionButton('確認審查', button =>
            changeTask({ action: 'review', id: job.id, expectedDigest: job.reviewDigest }, button)));
        }
        card.append(buttons);
      }
      return card;
    }) : [element('p', '尚無任務紀錄。')]));
  }

  async function refreshRuns(role) {
    const version = ++refreshVersion;
    try {
      const data = await request(taskPath + '?' + new URLSearchParams({ role, page: historyPage }));
      if (version === refreshVersion && selectedRole() === role) renderRuns(data);
    } catch (error) {
      if (version === refreshVersion && selectedRole() === role) message.textContent = error.message;
    }
  }
  for (const [button, amount] of [[newer, -1], [older, 1]]) {
    button.addEventListener('click', () => {
      button.disabled = true;
      historyPage += amount;
      void refreshRuns(selectedRole());
    });
  }

  return (data, role) => {
    get('[data-agent-management]').hidden = !data.enabled;
    get('[data-skill-management]').hidden = !data.enabled;
    agent = data.roles?.find(item => item.id === role && item.custom);
    get('[data-agent-custom]').hidden = !agent;
    if (!data.enabled) return;
    if (!create.elements.templateId.options.length) {
      for (const select of [create.elements.templateId, edit.elements.templateId]) {
        select.replaceChildren(...Object.entries(data.templates).map(([id, name]) => new Option(name, id)));
      }
    }
    const key = agent ? agent.id + ':' + agent.version : '';
    if (historyRole !== agent?.id) {
      historyRole = agent?.id;
      historyPage = 0;
    }
    if (key !== editingKey) {
      editingKey = key;
      listedRuns = undefined;
      runs.replaceChildren();
      if (agent) {
        get('[data-agent-custom-title]').textContent = agent.name + ' · ' + customStatusLabels[agent.status];
        edit.elements.name.value = agent.name;
        edit.elements.duties.value = agent.duties;
        edit.elements.templateId.value = agent.templateId;
      }
    }
    renderLifecycle();
    if (agent) void refreshRuns(role);
    const signature = JSON.stringify(data.skills);
    if (signature === listedSkills) return;
    listedSkills = signature;
    get('[data-skill-list]').replaceChildren(...data.skills.map(skill => {
      const item = element('li', undefined, 'forge-paper');
      item.append(element('strong', skill.name + ' · ' + (skill.enabled ? '已啟用' : '已停用')),
        element('p', skill.description));
      if (!skill.builtIn) item.append(element('p', '版本 ' + skill.version + ' · ' + skillReviewLabels[skill.reviewStatus] +
        '｜來源 · ' + (skill.source || '未填寫'), 'ai-muted'));
      if (skill.usedBy.length) item.append(element('p', '已裝備角色 · ' + skill.usedBy.join('、'), 'ai-muted'));
      const toggle = skill.enabled ? 'disable' : 'enable';
      const actions = element('div', undefined, 'ai-actions');
      actions.append(actionButton((skill.enabled ? '停用 ' : '啟用 ') + skill.name, button =>
        update('skill.' + toggle, { id: skill.id }, button, skillMessage)));
      if (!skill.builtIn) {
        actions.append(actionButton('編輯 ' + skill.name, () => {
          editingSkill = skill;
          for (const key of ['name', 'description', 'source']) skillEdit.elements[key].value = skill[key];
          skillEdit.hidden = false;
          skillEdit.elements.name.focus();
        }));
        const approved = skill.reviewStatus === 'approved';
        actions.append(actionButton((approved ? '標記待審查 ' : '確認審查 ') + skill.name, button =>
          update('skill.review', { id: skill.id, version: skill.version, status: approved ? 'pending' : 'approved' }, button, skillMessage)));
        actions.append(actionButton('移除 ' + skill.name, button =>
          update('skill.remove', { id: skill.id }, button, skillMessage)));
      }
      item.append(actions);
      return item;
    }));
  };
}
