import { newestFirst, recordedTime, verificationInfo } from './production-verification.js';
import { versionTransferDraft, versionTransferOptions } from './version-transfer.js';

const endpoint = '/api/forge/production';

export function setupProductionVersions({ byId, element, button, request, setError, trigger, currentItem, onSaved, openVersionTransfer }) {
  const find = name => byId('versions-' + name);
  const dialog = find('dialog');
  const heading = find('title');
  const close = find('close');
  const refresh = find('refresh');
  const form = find('form');
  const history = find('history');
  const detail = find('detail');
  const outcome = find('outcome');
  const verification = find('verification');
  const transfer = find('transfer');
  const transferButton = find('transfer-open');
  const transferChoices = find('transfer-choices');
  const list = find('list');
  const name = find('input-name');
  const notes = find('input-notes');
  const relation = find('input-verification');
  const status = find('status');
  const report = message => setError(message, 'versions-error');
  let item;
  let selectedId;
  let busy = false;

  function announce(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function setBusy(loading) {
    busy = find('fields').disabled = close.disabled = refresh.disabled = loading;
  }

  function renderOutcome(snapshot, preview) {
    outcome.hidden = false;
    find('outcome-title').textContent = preview ? '成果預覽' : '登錄時的成果';
    find('no-outcome').hidden = Boolean(snapshot);
    find('outcome-values').hidden = !snapshot;
    for (const key of ['prototypeUrl', 'codeUrl']) {
      const value = snapshot?.[key];
      find(key).textContent = value || '未填寫';
      const link = find('open-' + key);
      link.hidden = preview || !value;
      if (!link.hidden) link.href = value;
      else link.removeAttribute('href');
    }
    find('outcome-notes').textContent = snapshot?.notes || '未填寫';
  }

  function renderChoices(previous = '') {
    const records = newestFirst(item.verificationRecords ?? []);
    const choices = records.map(entry => {
      const option = element('option', entry.title + ' · ' + verificationInfo(entry) + ' · ' + recordedTime(entry.recordedAt));
      option.value = entry.id;
      return option;
    });
    const none = element('option', '不關聯紀錄');
    none.value = '';
    relation.replaceChildren(none, ...choices);
    if (records.some(entry => entry.id === previous)) relation.value = previous;
  }

  function toggleTransfers(open) {
    transferChoices.hidden = !open;
    transferButton.setAttribute('aria-expanded', String(open));
  }

  function renderTransfers(version) {
    const options = versionTransferOptions(version.outcome);
    transfer.hidden = false;
    find('transfer-empty').hidden = options.length > 0;
    transferButton.hidden = options.length === 0;
    toggleTransfers(false);
    transferChoices.replaceChildren(...options.map(option => {
      const entry = button(option.label, () => {
        openVersionTransfer(versionTransferDraft(item, version, option), item, version, option.key, entry);
      }, 'quiet');
      entry.dataset.transferChoice = option.key;
      return entry;
    }));
  }

  transferButton.addEventListener('click', () => {
    const open = transferChoices.hidden;
    toggleTransfers(open);
    if (open) transferChoices.querySelector('button')?.focus();
  });

  function showDetail(version) {
    selectedId = version.id;
    heading.textContent = version.name;
    close.textContent = '返回版本清單';
    const time = find('time');
    time.dateTime = version.recordedAt;
    time.textContent = recordedTime(version.recordedAt);
    find('notes').textContent = version.notes;
    renderOutcome(version.outcome, false);
    renderTransfers(version);
    const entry = item.verificationRecords?.find(record => record.id === version.verificationId);
    find('verification-info').textContent = entry ? entry.title + ' · ' + verificationInfo(entry) : '未關聯紀錄';
    find('verification-notes').textContent = entry?.notes || '未填寫';
    const disclosure = find('verification-detail');
    disclosure.open = false;
    disclosure.hidden = !entry;
    form.hidden = history.hidden = true;
    detail.hidden = verification.hidden = false;
    heading.focus();
  }

  function showHistory() {
    heading.textContent = '作品版本與改良紀錄';
    close.textContent = '返回製作項目';
    form.hidden = detail.hidden = outcome.hidden = verification.hidden = refresh.hidden = transfer.hidden = true;
    history.hidden = false;
    report('');
    announce('');
    const versions = newestFirst(item.versions ?? []);
    list.replaceChildren(...versions.map(version => {
      const row = element('li', undefined, 'item');
      const content = element('div', undefined, 'item-body');
      const title = button(version.name, () => showDetail(version), 'quiet library-title');
      title.dataset.versionId = version.id;
      const time = element('time', recordedTime(version.recordedAt), 'muted');
      time.dateTime = version.recordedAt;
      const timestamp = element('p', undefined, 'item-note');
      timestamp.append(time);
      content.append(title, timestamp);
      row.append(content);
      return row;
    }));
    find('empty').hidden = versions.length > 0;
  }

  trigger.addEventListener('click', () => {
    item = currentItem();
    selectedId = undefined;
    showHistory();
    dialog.showModal();
    heading.focus();
  });

  find('add').addEventListener('click', () => {
    form.reset();
    for (const field of [name, notes]) field.removeAttribute('aria-invalid');
    renderChoices();
    renderOutcome(item.outcome, true);
    heading.textContent = '登錄版本';
    close.textContent = '取消';
    history.hidden = true;
    form.hidden = false;
    name.focus();
  });

  function dismiss() {
    if (busy) return;
    if (history.hidden) {
      const wasDetail = !detail.hidden;
      showHistory();
      const row = wasDetail && list.querySelector('[data-version-id="' + selectedId + '"]');
      (row || find('add')).focus();
    } else {
      dialog.close();
      trigger.focus();
    }
  }

  close.addEventListener('click', dismiss);
  function cancelFromKeyboard(event) {
    event.preventDefault();
    if (!transfer.hidden && !transferChoices.hidden) {
      toggleTransfers(false);
      transferButton.focus();
      return;
    }
    dismiss();
  }
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelFromKeyboard(event);
  });
  dialog.addEventListener('cancel', cancelFromKeyboard);

  for (const field of [name, notes]) field.addEventListener('input', () => {
    if (field.hasAttribute('aria-invalid')) report('');
    field.removeAttribute('aria-invalid');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || form.hidden) return;
    for (const field of [name, notes]) field.removeAttribute('aria-invalid');
    for (const field of [name, notes]) {
      if (field.value.trim() && field.value.length <= field.maxLength) continue;
      const label = field === name ? '版本名稱' : '改良說明';
      report(field.value.trim() ? label + '最多 ' + field.maxLength.toLocaleString('zh-TW') + ' 字元。' : '請填寫' + label + '。');
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    const body = { researchId: item.researchId, expectedRevision: item.revision, name: name.value, notes: notes.value };
    if (relation.value) body.verificationId = relation.value;
    setBusy(true);
    report('');
    announce('登錄版本中…');
    try {
      item = await request(endpoint + '/versions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      onSaved(item);
      refresh.hidden = true;
      announce('已登錄版本。');
      showDetail(item.versions.at(-1));
    } catch (error) {
      announce('');
      report(error.message);
      if (error.status === 409) refresh.hidden = false;
      find('error').focus();
    } finally {
      setBusy(false);
    }
  });

  refresh.addEventListener('click', async () => {
    const previous = relation.value;
    setBusy(true);
    report('');
    announce('重新載入項目中…');
    try {
      const record = await request(endpoint + '?researchId=' + encodeURIComponent(item.researchId));
      if (!record) throw new Error('找不到此製作項目，草稿仍在表單中。');
      item = record;
      onSaved(record);
      renderOutcome(item.outcome, true);
      renderChoices(previous);
      refresh.hidden = true;
      announce(previous && !relation.value ? '草稿已保留。原先選擇的紀錄已無法關聯，請核對成果並重新選擇。'
        : '草稿已保留。請核對更新後的成果預覽及關聯紀錄，再確認登錄。');
      status.focus();
    } catch (error) {
      announce('');
      report(error.message);
      find('error').focus();
    } finally {
      setBusy(false);
    }
  });
}
