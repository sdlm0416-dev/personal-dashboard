export function versionTransferOptions(outcome) {
  return [
    { key: 'prototypeUrl', label: '素材連結 · 原型網址', type: 'asset', value: outcome?.prototypeUrl },
    { key: 'codeUrl', label: '素材連結 · 程式碼網址', type: 'asset', value: outcome?.codeUrl },
    { key: 'notes', label: '模板 · 成果說明', type: 'template', value: outcome?.notes }
  ].filter(option => option.value?.trim());
}

export function versionTransferDraft(item, version, option) {
  const asset = option.type === 'asset';
  return {
    name: item.name, type: option.type, url: asset ? option.value : '', description: '',
    content: asset ? '' : option.value, category: '', source: '鐵匠鋪｜製作項目 ID ' + item.researchId,
    license: '', sourceVersion: version.name
  };
}
