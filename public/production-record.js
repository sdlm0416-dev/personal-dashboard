import { researchUrlError, validResearchUrl } from './research-fields.js';

export function setupProductionRecord({
  byId, request, setError, trigger, currentItem, onSaved, key, titles, initial = () => ({}), requireOne = ''
}) {
  const find = name => byId(key + '-' + name);
  const dialog = find('dialog');
  const heading = find('title');
  const close = find('close');
  const form = find('form');
  const detail = find('detail');
  const fieldset = find('fields');
  const status = find('status');
  const edit = find('edit');
  const fields = Array.from(fieldset.elements).filter(field => field.name);
  const report = message => setError(message, key + '-error');
  let item;
  let saving = false;

  function showDetail() {
    heading.textContent = titles.detail;
    close.textContent = '返回製作項目';
    for (const field of fields) {
      const value = item[key][field.name];
      find(field.name).textContent = value || '未填寫';
      if (field.type === 'url') {
        const link = find('open-' + field.name);
        link.hidden = !value;
        if (value) link.href = value;
        else link.removeAttribute('href');
      }
    }
    report('');
    form.hidden = true;
    detail.hidden = false;
    heading.focus();
  }

  function showForm(prefill) {
    heading.textContent = item[key] ? titles.edit : titles.create;
    close.textContent = '取消';
    const draft = item[key] ?? prefill ?? initial(item);
    for (const field of fields) {
      field.value = draft[field.name] ?? '';
      field.removeAttribute('aria-invalid');
    }
    report('');
    detail.hidden = true;
    form.hidden = false;
    fields[0].focus();
  }

  function open(prefill) {
    item = currentItem();
    form.hidden = detail.hidden = true;
    dialog.showModal();
    if (item[key]) showDetail();
    else showForm(prefill);
  }

  trigger.addEventListener('click', () => open());
  edit.addEventListener('click', () => showForm());

  function dismiss() {
    if (saving) return;
    if (!form.hidden && item[key]) {
      showDetail();
      edit.focus();
    } else {
      dialog.close();
      trigger.focus();
    }
  }

  close.addEventListener('click', dismiss);
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });

  function fieldError(field, message) {
    report(message);
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || form.hidden) return;
    for (const field of fields) field.removeAttribute('aria-invalid');
    if (requireOne && fields.every(field => !field.value.trim())) return fieldError(fields[0], requireOne);
    for (const field of fields) {
      const label = field.labels[0].textContent.split('（')[0];
      if (field.required && !field.value.trim()) return fieldError(field, '請填寫' + label + '。');
      if (field.value.length > field.maxLength) {
        return fieldError(field, label + '最多 ' + field.maxLength.toLocaleString('zh-TW') + ' 字元。');
      }
      if (field.type === 'url' && !validResearchUrl(field.value.trim())) return fieldError(field, label + '：' + researchUrlError);
    }

    const body = { researchId: item.researchId, expectedRevision: item.revision, ...Object.fromEntries(new FormData(form)) };
    saving = fieldset.disabled = close.disabled = true;
    status.textContent = '儲存中…';
    status.hidden = false;
    report('');
    try {
      item = await request('/api/forge/production/' + key, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      onSaved(item);
      showDetail();
    } catch (error) {
      report(error.message);
      find('error').focus();
    } finally {
      saving = fieldset.disabled = close.disabled = false;
      status.hidden = true;
    }
  });
  for (const field of fields) field.addEventListener('input', () => {
    if (field.hasAttribute('aria-invalid')) report('');
    field.removeAttribute('aria-invalid');
  });
  return { open };
}
