const searchText = value => value.normalize('NFKC').toLowerCase();

export function setupGameDnaPicker({ byId, request, element, button, setError, trigger, select }) {
  const dialog = byId('game-dna-picker');
  const query = byId('game-dna-picker-query');
  const status = byId('game-dna-picker-status');
  const list = byId('game-dna-picker-list');
  let candidates;
  let lookup = 0;

  function closePicker() {
    dialog.close();
    trigger.focus();
  }

  function render() {
    if (!candidates) return;
    const search = searchText(query.value.trim());
    const matches = candidates.filter(entry => searchText(entry.name).includes(search));
    list.replaceChildren(...matches.map(entry => {
      const row = element('li', undefined, 'item');
      const body = element('div', undefined, 'item-body');
      const use = button('選用此研究', () => {
        select({ researchId: entry.id, name: entry.name });
        closePicker();
      }, 'quiet');
      use.dataset.researchId = entry.id;
      use.setAttribute('aria-label', '選用「' + entry.name + '」，研究識別碼 ' + entry.id);
      body.append(
        element('h3', entry.name),
        element('p', '研究識別碼 ' + entry.id, 'muted item-note'),
        element('p', entry.summary, 'detail-notes')
      );
      if (entry.source) body.append(element('p', '來源說明 ' + entry.source, 'item-note'));
      if (entry.url) body.append(element('p', '來源網址 ' + entry.url, 'item-note'));
      body.append(use);
      row.append(body);
      return row;
    }));
    if (!candidates.length) status.textContent = '目前沒有已整理的 Game DNA 研究。';
    else status.textContent = matches.length ? '共 ' + matches.length + ' 筆研究。' : '找不到符合名稱的研究。';
  }

  trigger.addEventListener('click', async () => {
    const generation = ++lookup;
    candidates = undefined;
    query.value = '';
    list.replaceChildren();
    status.textContent = '讀取 Game DNA 研究中…';
    setError('', 'game-dna-picker-error');
    dialog.showModal();
    query.focus();
    try {
      const records = await request('/api/forge/production/game-dna');
      if (!dialog.open || generation !== lookup) return;
      candidates = records;
      render();
    } catch (error) {
      if (!dialog.open || generation !== lookup) return;
      status.textContent = '';
      setError(error.message, 'game-dna-picker-error');
      byId('game-dna-picker-error').focus();
    }
  });
  query.addEventListener('input', render);
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closePicker();
  });
  byId('game-dna-picker-close').addEventListener('click', closePicker);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closePicker();
  });
}
