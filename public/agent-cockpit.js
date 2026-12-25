import { roles } from './guild-catalog.js';
import { chatAgents } from './chat-agents.js';
import { customStatusLabels, setupAgentRegistry } from './agent-registry.js';

const path = '/api/guild/reception-adk/cockpit';

export function setupAgentCockpit(request, element, viewHref) {
  const root = document.getElementById('agent-cockpit');
  const get = selector => root.querySelector(selector);
  const status = get('[data-agent-status]');
  const saveStatus = get('[data-agent-save-status]');
  const roleSelector = get('[data-agent-role]');
  roleSelector.replaceChildren(...Object.entries(roles).map(([id, role]) => new Option(role.name, id)));
  roleSelector.value = 'reception';
  roleSelector.disabled = true;
  const form = get('[data-agent-settings]');
  const { mode, model, tone, prompt } = form.elements;
  const cards = Object.entries(roles).map(([id, role]) => {
    const link = element('a', role.name + '任務');
    link.href = viewHref(id, { tab: id === 'mine' ? 'simulation' : undefined });
    link.dataset.guildRoute = '';
    const state = element('p');
    const card = element('article', undefined, 'forge-paper agent-card');
    card.append(element('h3', role.name), state, link);
    get('[data-agent-cards]').append(card);
    return { id, state };
  });
  let version;
  let timer;
  let operation = 0;
  let loading = false;
  let registryRoles;
  let usageData;
  const usagePeriod = get('[data-agent-days]');
  const number = new Intl.NumberFormat('zh-TW');
  const budgetForm = get('[data-agent-budget-form]');
  const budgetSummary = get('[data-agent-budget-summary]');
  const budgetMessage = get('[data-agent-budget-message]');
  let loadedBudget = false;

  function renderBudget(budget, loadFields = false) {
    budgetForm.hidden = !budget;
    if (!budget) {
      budgetSummary.textContent = '啟用本機 ADK 服務後可設定。';
      return;
    }
    if (loadFields || !loadedBudget) {
      budgetForm.elements.metric.value = budget.metric;
      budgetForm.elements.limit.value = budget.limit ?? '';
      loadedBudget = true;
    }
    if (budget.status === 'unset') {
      budgetSummary.textContent = '尚未設定每月上限。';
      return;
    }
    const unit = budget.metric === 'requests' ? ' 次請求嘗試' : ' Token';
    const labels = { within: '未超限', reached: '已達上限', exceeded: '已超限', incomplete: '用量紀錄不完整' };
    const remaining = budget.remaining === null ? '無資料' : number.format(budget.remaining) + unit;
    budgetSummary.textContent = labels[budget.status] + '｜' + budget.from + ' 至 ' + budget.through +
      '｜上限 ' + number.format(budget.limit) + unit + '｜已用 ' + (budget.missing ? '至少 ' : '') +
      number.format(budget.used) + unit + '｜剩餘 ' + remaining +
      (budget.missing ? '｜' + number.format(budget.missing) + ' 筆用量未記錄' : '');
  }

  budgetForm.addEventListener('submit', async event => {
    event.preventDefault();
    const { metric, limit } = budgetForm.elements;
    const body = { metric: metric.value, limit: limit.value === '' ? null : limit.valueAsNumber };
    const button = event.submitter;
    button.disabled = metric.disabled = limit.disabled = true;
    try {
      const budget = await request('/api/guild/reception-adk/budget', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      operation++;
      renderBudget(budget, true);
      budgetForm.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
      budgetMessage.textContent = '已儲存自訂預算。';
    } catch (error) {
      budgetMessage.textContent = error.message;
    } finally {
      button.disabled = metric.disabled = limit.disabled = false;
    }
  });

  function renderUsage() {
    const data = usageData;
    const period = data?.usage?.find(item => item.days === Number(usagePeriod.value));
    get('[data-gemini-quota]').textContent = data?.geminiQuotaStatus === 'unavailable'
      ? 'Gemini 剩餘額度：無資料。請在 Google AI Studio 查看所選專案的用量與限制。'
      : 'Gemini 剩餘額度：無資料。本機 ADK 未啟用或未設定 Gemini API 金鑰。';
    usagePeriod.disabled = !period;
    get('[data-agent-usage-period]').textContent = period
      ? period.from + ' 至 ' + period.through + '（台北時間）。只統計此工作台的 ADK Gemini 紀錄。'
      : '啟用本機 ADK 服務後可查看任務用量。';
    const metric = (value, missing) => value === null ? '無資料'
      : number.format(value) + (missing ? '（另有 ' + number.format(missing) + ' 筆未記錄）' : '');
    const rows = period?.rows.map(item => {
      const row = element('tr');
      const name = data.roles.find(role => role.id === item.roleId)?.name ?? chatAgents[item.roleId]?.title ?? item.roleId;
      row.append(element('td', name), element('td', item.model),
        element('td', metric(item.requests, item.unknownRequests)), element('td', metric(item.tokens, item.unknownTokens)));
      return row;
    }) ?? [];
    if (!rows.length) {
      const row = element('tr');
      const cell = element('td', period ? '此期間尚無 Gemini 執行紀錄。' : '無資料');
      cell.colSpan = 4;
      row.append(cell);
      rows.push(row);
    }
    get('[data-agent-usage-rows]').replaceChildren(...rows);
  }
  usagePeriod.addEventListener('change', renderUsage);
  const renderRegistry = setupAgentRegistry(get, request, element, () => roleSelector.value, data => {
    operation++;
    render(data, true, data.roleId);
  });

  function render(data, loadForm, selected = roleSelector.value) {
    usageData = data;
    renderUsage();
    renderBudget(data.budget);
    status.textContent = data.enabled ? '' : '本機 Agent 服務尚未啟用。啟動 ADK 候選服務後可查看即時任務並編輯角色設定。';
    const entries = data.roles ?? [];
    const choices = [
      ...Object.entries(roles).map(([id, { name }]) => ({ id, name, disabled: !entries.some(role => role.id === id) })),
      ...entries.filter(role => role.custom).map(role => ({ id: role.id, name: role.name + ' · ' + customStatusLabels[role.status] }))
    ];
    const optionKey = JSON.stringify(choices);
    if (optionKey !== registryRoles) {
      registryRoles = optionKey;
      roleSelector.replaceChildren(...choices.map(({ id, name, disabled }) => {
        const option = new Option(name, id);
        option.disabled = Boolean(disabled);
        return option;
      }));
    }
    roleSelector.value = selected;
    const role = entries.find(entry => entry.id === selected);
    form.hidden = !data.enabled || role?.status === 'archived';
    roleSelector.disabled = !data.enabled || loading;
    for (const { id, state } of cards) {
      const role = data.roles?.find(entry => entry.id === id);
      state.textContent = role ? [
        role.accepting ? '接收任務' : '停收新任務',
        role.paused ? '佇列暫停' : '佇列開放',
        '執行 ' + role.running + ' · 排隊 ' + role.queued + ' · 待審查 ' + role.pendingReview
      ].join('｜') : '執行狀態未提供';
    }
    renderRegistry(data, selected);
    if (!data.enabled) return;
    get('[data-agent-gemini]').textContent = data.options.offlineOnly ? '自訂 Agent 使用離線合成模板。' : data.geminiAvailable
      ? 'Gemini 金鑰已設定，連線結果以每次執行為準。外送前需逐筆確認。' : 'Gemini 憑證未設定，目前可使用離線替身。';
    if (!loadForm && version !== undefined) return;
    const { settings, options } = data;
    version = settings.version;
    mode.value = settings.mode;
    mode.querySelector('[value=gemini]').disabled = options.offlineOnly;
    model.replaceChildren(...options.models.map(name => new Option(name, name)));
    model.value = settings.model;
    model.closest('label').hidden = options.offlineOnly;
    tone.replaceChildren(...Object.entries(options.tones).map(([id, text]) => new Option(text, id)));
    tone.value = settings.tone;
    prompt.value = settings.prompt;
    get('[data-agent-skills]').replaceChildren(...Object.entries(options.skills).map(([id, [name, description]]) => {
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      input.name = 'skill';
      input.value = id;
      input.checked = settings.skillIds.includes(id);
      label.append(input, ' ' + name + ' · ' + description);
      return label;
    }));
  }

  async function refresh(loadForm = false) {
    if (loading) return;
    const revision = operation;
    try {
      const data = await request(path + '?role=' + encodeURIComponent(roleSelector.value));
      if (revision === operation && !loading) render(data, loadForm);
    } catch (error) {
      if (revision === operation) status.textContent = error.message;
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (loading) return;
    const body = { version, mode: mode.value, model: model.value, tone: tone.value, prompt: prompt.value,
      skillIds: new FormData(form).getAll('skill') };
    operation++;
    loading = true;
    roleSelector.disabled = true;
    const fields = [...form.elements].filter(field => field.matches('input, select, textarea, button'));
    for (const field of fields) field.disabled = true;
    try {
      const data = await request(path + '?role=' + encodeURIComponent(roleSelector.value), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      render(data, true);
      form.dispatchEvent(new Event('guild-draft-saved', { bubbles: true }));
      saveStatus.textContent = '已儲存版本 ' + version + '。';
    } catch (error) {
      saveStatus.textContent = error.message;
    } finally {
      for (const field of fields) field.disabled = false;
      roleSelector.disabled = false;
      loading = false;
    }
  });
  roleSelector.addEventListener('change', () => {
    operation++;
    version = undefined;
    saveStatus.textContent = '';
    form.hidden = true;
    get('[data-agent-custom]').hidden = true;
    status.textContent = '正在載入角色設定。';
    void refresh(true);
  });
  get('[data-agent-reload]').addEventListener('click', () => {
    saveStatus.textContent = '';
    void refresh(true);
  });

  return entered => {
    clearInterval(timer);
    if (!entered) return;
    void refresh();
    timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
  };
}
