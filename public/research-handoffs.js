const endpoint = '/api/forge/research-handoffs';
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei'
});

export function setupResearchHandoffs({ byId, request, element, button, setError, showForge, openSource, startProduction }) {
  const find = name => byId('handoff-' + name);
  const panel = byId('forge-handoffs');
  const list = byId('forge-handoffs-list');
  const dialog = find('dialog');
  const heading = find('title');
  const close = find('close');
  const confirm = find('confirm');
  const source = find('source');
  const production = find('production');
  const time = find('time');
  const status = find('status');
  const details = find('details');
  const rowButton = id => list.querySelector('[data-handoff-id="' + id + '"]');
  const report = message => setError(message, 'handoff-error');
  let selected;
  let displayed;
  let savedId;
  let saving = false;
  let lookup = 0;
  let listRequest = 0;

  function showRecord(record) {
    displayed = record;
    savedId = record.handedOffAt ? record.researchId : undefined;
    heading.textContent = savedId ? '研究交接詳情' : '確認交接至鐵匠鋪';
    close.textContent = savedId ? '關閉' : '取消';
    find('name').textContent = record.name;
    find('summary').textContent = record.summary;
    find('time-label').hidden = time.parentElement.hidden = !savedId;
    time.dateTime = record.handedOffAt ?? '';
    time.textContent = savedId ? timeFormat.format(new Date(record.handedOffAt)) : '';
    confirm.hidden = Boolean(savedId);
    source.hidden = !savedId;
    production.hidden = !savedId;
    details.hidden = false;
    status.textContent = '';
    report('');
    if (!dialog.open) dialog.showModal();
    heading.focus();
  }

  async function refresh() {
    const generation = ++listRequest;
    setError('', 'forge-handoffs-error');
    try {
      const records = await request(endpoint);
      if (generation !== listRequest) return;
      const focusedId = document.activeElement?.dataset.handoffId;
      list.replaceChildren(...records.map(record => {
        const row = element('li', undefined, 'item');
        const body = element('div', undefined, 'item-body');
        const title = button(record.name, () => showRecord(record), 'quiet library-title');
        title.dataset.handoffId = record.researchId;
        body.append(title, element('p', timeFormat.format(new Date(record.handedOffAt)), 'muted item-note'));
        row.append(body);
        return row;
      }));
      byId('forge-handoffs-status').textContent = records.length
        ? '共 ' + records.length + ' 筆研究交接。' : '目前沒有研究交接。可從礦山交接已整理的研究。';
      if (focusedId) (rowButton(focusedId) ?? byId('forge-handoffs-title')).focus();
    } catch (error) {
      if (generation !== listRequest) return;
      byId('forge-handoffs-status').textContent = '';
      setError(error.message, 'forge-handoffs-error');
    }
  }

  function openAtForge(record) {
    byId('research-dialog').close();
    showForge();
    showRecord(record);
  }

  async function start(entry) {
    const generation = ++lookup;
    selected = entry;
    savedId = undefined;
    heading.textContent = '交接至鐵匠鋪';
    close.textContent = '取消';
    details.hidden = true;
    status.textContent = '讀取研究交接中…';
    report('');
    dialog.showModal();
    heading.focus();
    try {
      const existing = await request(endpoint + '?researchId=' + encodeURIComponent(entry.id));
      if (!dialog.open || generation !== lookup) return;
      if (existing) openAtForge(existing);
      else showRecord(entry);
    } catch (error) {
      if (!dialog.open || generation !== lookup) return;
      status.textContent = '';
      report(error.message);
      find('error').focus();
    }
  }

  confirm.addEventListener('click', async () => {
    if (saving || confirm.hidden || details.hidden) return;
    saving = confirm.disabled = close.disabled = true;
    status.textContent = '儲存研究交接中…';
    report('');
    try {
      const record = await request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ researchId: selected.id, expectedRevision: selected.revision })
      });
      openAtForge(record);
    } catch (error) {
      status.textContent = '';
      report(error.message);
      find('error').focus();
    } finally {
      saving = confirm.disabled = close.disabled = false;
    }
  });
  production.addEventListener('click', () => startProduction(displayed, production, () => dialog.close()));
  source.addEventListener('click', () => openSource(savedId, source));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open && savedId && !panel.hidden) (rowButton(savedId) ?? byId('forge-handoffs-title')).focus();
  });
  return { start, refresh, showRecord };
}
