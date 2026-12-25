import { setupGameDnaPicker } from './game-dna-picker.js';
import { setupProductionRecord } from './production-record.js';
import { setupProductionVerification } from './production-verification.js';
import { setupProductionVersions } from './production-versions.js';
import { setupProductionCommissions } from './production-commissions.js';

const endpoint = '/api/forge/production';

export function setupProduction({ byId, request, element, button, setError, showList, openSource, openResearch, openVersionTransfer }) {
  const find = name => byId('production-' + name);
  const list = byId('forge-production-list');
  const dialog = find('dialog');
  const heading = find('title');
  const close = find('close');
  const form = find('form');
  const name = find('input-name');
  const description = find('input-description');
  const state = find('input-status');
  const stateLabels = new Map(Array.from(state.options, option => [option.value, option.textContent]));
  const source = find('source');
  const specification = find('specification');
  const outcome = find('outcome');
  const verification = find('verification');
  const versions = find('versions');
  const commission = find('commission');
  const commissionHistory = find('commission-history');
  const openReference = find('open-reference');
  const chooseReference = find('choose-reference');
  const removeReference = find('remove-reference');
  const save = find('save');
  const status = find('status');
  const detail = find('detail');
  const report = message => setError(message, 'production-error');
  const rowButton = id => list.querySelector('[data-production-id="' + id + '"]');
  let selected;
  let draftReference;
  let triggerId;
  let fromHandoff;
  let saving = false;
  let lookup = 0;
  let listRequest = 0;

  function showDetail(record, focus = true) {
    selected = record;
    heading.textContent = '製作項目詳情';
    close.textContent = '返回清單';
    find('name').textContent = record.name;
    find('description').textContent = record.description || '未填寫';
    find('state').textContent = stateLabels.get(record.status);
    find('reference-name').textContent = record.gameDna?.name ?? '尚未選擇參考';
    openReference.hidden = !record.gameDna;
    find('specification-name').textContent = record.specification?.name ?? '尚未建立規格';
    specification.textContent = record.specification ? '查看規格' : '建立規格';
    find('outcome-state').textContent = record.outcome ? '' : '尚未登錄成果';
    find('outcome-state').hidden = Boolean(record.outcome);
    outcome.textContent = record.outcome ? '查看成果' : '新增成果';
    const count = record.verificationRecords?.length ?? 0;
    find('verification-count').textContent = count ? '共 ' + count + ' 筆紀錄' : '目前沒有紀錄';
    const versionCount = record.versions?.length ?? 0;
    find('versions-count').textContent = versionCount ? '共 ' + versionCount + ' 個版本' : '目前沒有版本';
    form.hidden = true;
    detail.hidden = false;
    status.textContent = '';
    report('');
    if (focus) heading.focus();
  }

  function setReference(reference) {
    if (reference && reference.researchId === selected?.gameDna?.researchId) reference = selected.gameDna;
    draftReference = reference;
    find('reference-draft').textContent = reference?.name ?? '尚未選擇參考';
    chooseReference.textContent = reference ? '更換參考' : '選擇 Game DNA 參考';
    removeReference.hidden = !reference;
  }

  function showForm(record, editing) {
    heading.textContent = editing ? '編輯製作項目' : '建立製作項目';
    close.textContent = '取消';
    name.value = record.name;
    name.removeAttribute('aria-invalid');
    description.value = editing ? record.description : record.summary;
    state.value = editing ? record.status : 'pending';
    find('state-field').hidden = !editing;
    find('reference-field').hidden = !editing;
    setReference(record.gameDna);
    detail.hidden = true;
    form.hidden = false;
    status.textContent = '';
    report('');
    name.focus();
  }

  function openSaved(record) {
    if (fromHandoff) {
      const closeHandoff = fromHandoff.close;
      fromHandoff = undefined;
      showList();
      closeHandoff();
    } else {
      void refresh();
    }
    showDetail(record);
  }

  async function open(researchId, handoff) {
    const generation = ++lookup;
    triggerId = researchId;
    selected = undefined;
    fromHandoff = handoff;
    setSourceLoading(false);
    heading.textContent = '製作項目';
    close.textContent = handoff ? '取消' : '返回清單';
    form.hidden = detail.hidden = true;
    status.textContent = '讀取製作項目中…';
    report('');
    dialog.showModal();
    heading.focus();
    try {
      const record = await request(endpoint + '?researchId=' + encodeURIComponent(researchId));
      if (!dialog.open || generation !== lookup) return;
      if (record && handoff) openSaved(record);
      else if (record) showDetail(record);
      else if (handoff) showForm(handoff.record, false);
      else throw new Error('找不到此製作項目，請返回清單。');
    } catch (error) {
      if (!dialog.open || generation !== lookup) return;
      status.textContent = '';
      report(error.message);
      find('error').focus();
    }
  }

  async function refresh() {
    const generation = ++listRequest;
    setError('', 'forge-production-error');
    try {
      const items = await request(endpoint);
      if (generation !== listRequest) return;
      const focused = document.activeElement?.dataset.productionId;
      list.replaceChildren(...items.map(item => {
        const row = element('li', undefined, 'item');
        const body = element('div', undefined, 'item-body');
        const title = button(item.name, () => open(item.researchId), 'quiet library-title');
        title.dataset.productionId = item.researchId;
        body.append(title, element('p', stateLabels.get(item.status), 'muted item-note'));
        row.append(body);
        return row;
      }));
      byId('forge-production-status').textContent = items.length ? '共 ' + items.length + ' 筆製作項目。'
        : '目前沒有製作項目。可從研究交接建立。';
      if (focused) (rowButton(focused) ?? byId('forge-production-title')).focus();
    } catch (error) {
      if (generation !== listRequest) return;
      byId('forge-production-status').textContent = '';
      setError(error.message, 'forge-production-error');
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || form.hidden) return;
    if (!name.value.trim()) {
      report('請填寫製作項目名稱。');
      name.setAttribute('aria-invalid', 'true');
      name.focus();
      return;
    }
    name.removeAttribute('aria-invalid');
    const content = { researchId: triggerId, name: name.value, description: description.value };
    const body = selected ? {
      ...content, action: 'update', status: state.value, expectedRevision: selected.revision,
      gameDnaResearchId: draftReference?.researchId ?? null
    } : { ...content, action: 'create' };
    saving = save.disabled = close.disabled = true;
    chooseReference.disabled = removeReference.disabled = true;
    name.readOnly = description.readOnly = state.disabled = true;
    status.textContent = '儲存製作項目中…';
    report('');
    try {
      openSaved(await request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      }));
    } catch (error) {
      status.textContent = '';
      report(error.message);
      find('error').focus();
    } finally {
      saving = save.disabled = close.disabled = false;
      chooseReference.disabled = removeReference.disabled = false;
      name.readOnly = description.readOnly = state.disabled = false;
    }
  });
  name.addEventListener('input', () => name.removeAttribute('aria-invalid'));
  find('edit').addEventListener('click', () => showForm(selected, true));
  setupGameDnaPicker({ byId, request, element, button, setError, trigger: chooseReference, select: setReference });
  const recordDialog = {
    byId, request, setError,
    currentItem: () => selected, onSaved: record => showDetail(record, false)
  };
  const specificationDialog = setupProductionRecord({
    ...recordDialog, key: 'specification', trigger: specification,
    titles: { detail: '機制設計規格', create: '建立規格', edit: '編輯規格' },
    initial: item => ({ name: item.name })
  });
  setupProductionRecord({
    ...recordDialog, key: 'outcome', trigger: outcome,
    titles: { detail: '原型與程式成果', create: '新增成果', edit: '編輯成果' },
    requireOne: '請至少填寫一項成果。'
  });
  setupProductionVerification({ ...recordDialog, element, trigger: verification });
  setupProductionVersions({ ...recordDialog, element, button, trigger: versions, openVersionTransfer });
  setupProductionCommissions({
    ...recordDialog, element, button, trigger: commission, historyTrigger: commissionHistory,
    openSpecification: specificationDialog.open
  });
  removeReference.addEventListener('click', () => {
    setReference(undefined);
    chooseReference.focus();
  });
  openReference.addEventListener('click', () => {
    openResearch(selected.gameDna.researchId, openReference, '返回製作項目');
  });
  function setSourceLoading(loading) {
    for (const control of [source, openReference, specification, outcome, verification, versions, commission, commissionHistory, find('edit')]) {
      control.disabled = loading;
    }
  }

  source.addEventListener('click', async () => {
    const generation = lookup;
    setSourceLoading(true);
    status.textContent = '讀取來源交接中…';
    report('');
    try {
      const record = await request('/api/forge/research-handoffs?researchId=' + encodeURIComponent(selected.researchId));
      if (!dialog.open || generation !== lookup) return;
      if (!record) throw new Error('找不到這筆研究交接。');
      dialog.close();
      openSource(record);
    } catch (error) {
      if (!dialog.open || generation !== lookup) return;
      report('目前無法讀取來源交接。' + error.message);
      find('error').focus();
    } finally {
      if (generation === lookup) {
        status.textContent = '';
        setSourceLoading(false);
      }
    }
  });

  function dismiss() {
    if (selected && !form.hidden) {
      showDetail(selected);
      find('edit').focus();
    } else {
      dialog.close();
    }
  }

  close.addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!saving) dismiss();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    setSourceLoading(false);
    if (fromHandoff) fromHandoff.trigger.focus();
    else if (!byId('forge-production').hidden) (rowButton(triggerId) ?? byId('forge-production-title')).focus();
  });

  return { refresh, open, start: (record, trigger, closeHandoff) => open(record.researchId, { record, trigger, close: closeHandoff }) };
}
