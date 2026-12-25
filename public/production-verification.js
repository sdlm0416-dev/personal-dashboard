const endpoint = '/api/forge/production';
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei'
});
export const recordedTime = value => timeFormat.format(new Date(value));
export const newestFirst = records => records.slice().reverse().sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
export const verificationInfo = entry => [
  { technical: '技術測試', acceptance: '人工驗收' }[entry.kind],
  entry.subject,
  { passed: '通過', failed: '未通過', blocked: '受阻' }[entry.result]
].join(' · ');

export function setupProductionVerification({ byId, element, request, setError, trigger, currentItem, onSaved }) {
  const find = name => byId('verification-' + name);
  const dialog = find('dialog');
  const form = find('form');
  const fieldset = find('fields');
  const controls = Array.from(fieldset.elements).filter(control => control.name);
  const add = find('add');
  const close = find('close');
  const refresh = find('refresh');
  const list = find('list');
  const status = find('status');
  const kind = find('kind');
  const result = find('result');
  const notes = find('notes');
  const report = message => setError(message, 'verification-error');
  let item;
  let busy = false;

  function renderRecords() {
    const entries = newestFirst(item.verificationRecords ?? []);
    list.replaceChildren(...entries.map(entry => {
      const row = element('li', undefined, 'item');
      const detail = element('details', undefined, 'item-body');
      const summary = element('summary', undefined, 'library-title');
      const time = element('time', recordedTime(entry.recordedAt));
      time.dateTime = entry.recordedAt;
      summary.dataset.verificationId = entry.id;
      summary.append(
        element('strong', entry.title),
        element('br'),
        element('span', verificationInfo(entry), 'item-note'),
        element('br'),
        time
      );
      detail.append(summary, element('p', '結果說明'), element('p', entry.notes || '未填寫', 'detail-notes'));
      row.append(detail);
      return row;
    }));
    find('empty').hidden = entries.length > 0;
  }

  function announce(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function setBusy(loading) {
    busy = fieldset.disabled = close.disabled = refresh.disabled = loading;
  }

  function syncNotesRequirement() {
    notes.required = result.value === 'failed' || result.value === 'blocked';
    find('notes-label').textContent = notes.required ? '結果說明（必填）' : '結果說明（選填）';
  }

  function showList() {
    form.reset();
    syncNotesRequirement();
    for (const control of controls) control.removeAttribute('aria-invalid');
    form.hidden = refresh.hidden = true;
    add.hidden = false;
    report('');
    announce('');
  }

  function updateItem(record) {
    item = record;
    onSaved(record);
    renderRecords();
  }

  trigger.addEventListener('click', () => {
    item = currentItem();
    showList();
    renderRecords();
    dialog.showModal();
    find('title').focus();
  });
  add.addEventListener('click', () => {
    add.hidden = true;
    form.hidden = false;
    kind.focus();
  });

  function cancelForm() {
    showList();
    add.focus();
  }

  function dismiss() {
    if (busy) return;
    dialog.close();
    trigger.focus();
  }

  find('cancel').addEventListener('click', cancelForm);
  close.addEventListener('click', dismiss);
  function cancelFromKeyboard(event) {
    event.preventDefault();
    if (busy) return;
    if (form.hidden) dismiss();
    else cancelForm();
  }
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelFromKeyboard(event);
  });
  dialog.addEventListener('cancel', cancelFromKeyboard);

  result.addEventListener('change', syncNotesRequirement);
  for (const control of controls) control.addEventListener('input', () => {
    if (control.hasAttribute('aria-invalid')) report('');
    control.removeAttribute('aria-invalid');
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || form.hidden) return;
    syncNotesRequirement();
    for (const control of controls) control.removeAttribute('aria-invalid');
    for (const control of controls) {
      const label = control.labels[0].textContent.split('（')[0];
      const missing = control.required && !control.value.trim();
      const tooLong = control.maxLength > 0 && control.value.length > control.maxLength;
      if (!missing && !tooLong) continue;
      report(missing ? (control.tagName === 'SELECT' ? '請選擇' : '請填寫') + label + '。'
        : label + '最多 ' + control.maxLength.toLocaleString('zh-TW') + ' 字元。');
      control.setAttribute('aria-invalid', 'true');
      control.focus();
      return;
    }

    const body = { researchId: item.researchId, expectedRevision: item.revision, ...Object.fromEntries(new FormData(form)) };
    setBusy(true);
    report('');
    announce('儲存紀錄中…');
    try {
      const record = await request(endpoint + '/verification', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      updateItem(record);
      showList();
      announce('已新增紀錄。');
      const added = record.verificationRecords.at(-1);
      list.querySelector('[data-verification-id="' + added.id + '"]').focus();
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
    setBusy(true);
    report('');
    announce('重新載入項目中…');
    try {
      const record = await request(endpoint + '?researchId=' + encodeURIComponent(item.researchId));
      if (!record) throw new Error('找不到此製作項目，草稿仍在表單中。');
      updateItem(record);
      refresh.hidden = true;
      announce('已重新載入項目並保留草稿。請核對下方紀錄後再儲存。');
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
