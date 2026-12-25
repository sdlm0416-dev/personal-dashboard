import { validResearchUrl } from './research-fields.js';

export function researchTransferDraft(entry, destination) {
  if (entry.status !== 'organized') return null;
  const reference = '礦山｜研究紀錄 ID ' + entry.id;
  const source = entry.source ? reference + '｜原來源說明：' + entry.source : reference;
  if (destination === 'library') {
    const sections = [
      ['成果摘要', entry.summary], ['研究問題', entry.question], ['觀察', entry.observations]
    ];
    return {
      type: 'note', title: entry.name, category: entry.category, tags: entry.tags, source, url: entry.url,
      content: sections.filter(([, text]) => text.trim()).map(([label, text]) => label + '\n' + text).join('\n\n')
    };
  }
  if (destination === 'warehouse' && entry.url && validResearchUrl(entry.url)) {
    return {
      type: 'asset', name: entry.name, url: entry.url, description: entry.summary, source,
      category: '', license: '', sourceVersion: '', content: ''
    };
  }
  return null;
}

export function checkDraftLengths(form, errorNode, setError) {
  const limited = Array.from(form.querySelectorAll('[maxlength]')).filter(field => !field.disabled);
  const invalid = limited.filter(field => field.value.length > field.maxLength);
  for (const field of limited) {
    if (invalid.includes(field)) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-errormessage', errorNode.id);
    } else if (field.getAttribute('aria-errormessage') === errorNode.id) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
    }
  }
  if (!invalid.length) return true;
  const descriptions = invalid.map(field =>
    field.labels[0].textContent.replace('（選填）', '') + '最多 ' + field.maxLength.toLocaleString('zh-TW') + ' 字元');
  setError('請縮短草稿欄位。' + descriptions.join('，') + '。', errorNode.id);
  invalid[0].focus();
  return false;
}
