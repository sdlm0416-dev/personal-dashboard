import { randomUUID } from 'node:crypto';
import { deskDigest } from './reception-desk.js';
import { requireValid, isRecordId } from './validation.js';

// Completed turns are immutable. Resolve file handles locally, never accept a filesystem path.
export function deskArtifacts(db, desks, files, clock) {
  const tickets = new Map();
  const find = db.prepare(`SELECT result,source FROM runs WHERE id=? AND roleId=? AND status='done'
    AND json_extract(source,'$.kind')='desk' AND json_extract(source,'$.thread')=?
    AND json_extract(source,'$.owner')=?`);
  const registered = db.prepare('SELECT 1 FROM desk_threads WHERE id=?');
  const readImage = db.prepare('SELECT mimeType,data FROM desk_images WHERE id=?');
  function checkSource({ roleId, thread, access }) {
    requireValid(registered.get(thread), '來源對話無效。');
    desks.get(roleId).verify({ thread, access });
  }
  function resolve(role, desk, reference) {
    const { roleId, thread, access, task_id } = reference;
    requireValid(role !== roleId && desks.has(roleId) && isRecordId(task_id) && isRecordId(thread) && isRecordId(access),
      '無法識別其他角色的成果。');
    checkSource(reference);
    const row = find.get(task_id, roleId, thread, deskDigest([thread, access]));
    requireValid(row, '無法引用這筆成果。');
    const source = JSON.parse(row.source);
    const file = source.artifacts?.[0];
    const image = source.imageType && readImage.get(task_id);
    requireValid(!source.imageType || (image && desk.model.startsWith('gemini-') && desk.provider === 'gemini'),
      '請選擇 Gemini 文字模型並確認圖片有效。');
    const preview = file ? files.download(file.id, thread, access, true, roleId).data : '';
    const text = [row.result, preview].filter(Boolean).join('\n\n').slice(0, 8000);
    const digest = deskDigest([text, image?.mimeType, image && deskDigest(Buffer.from(image.data).toString('base64'))]);
    return { text, image, file, digest };
  }
  function prepare(role, desk, input, settings) {
    const { reference, referenceConsent, skillConsentId, ...request } = input;
    if (!reference) {
      requireValid(reference === undefined && referenceConsent === undefined, '缺少引用成果。');
      return;
    }
    requireValid(isRecordId(input.requestId) && !input.attachmentIds && ['text','document'].includes(desk.tool),
      '引用成果請單獨使用文字或文書模型，勿搭配搜尋、網址、附件或生圖。');
    requireValid(typeof reference === 'object' && Object.keys(reference).length === 4, '成果欄位不符。');
    const { roleId, thread, access, task_id } = reference;
    const { text, image, file, digest } = resolve(role, desk, reference);
    const key = deskDigest([role, request, reference, desk, settings, digest]);
    const now = clock().getTime();
    for (const [id, item] of tickets) if (item.until <= now) tickets.delete(id);
    if (referenceConsent === undefined) {
      if (tickets.size >= 64) tickets.delete(tickets.keys().next().value);
      const ticket = randomUUID();
      tickets.set(ticket, { key, until: now + 300000 });
      return { needsReferenceConsent: true, referenceConsent: ticket, text, model: desk.model, provider: desk.provider,
        fileName: file?.name, imageType: image?.mimeType };
    }
    requireValid(isRecordId(referenceConsent) && tickets.get(referenceConsent)?.key === key, '成果確認已過期或內容有變，請重新確認。');
    desk.reference = { task_id, roleId, digest, ...(file && { fileId: file.id }), imageType: image?.mimeType };
    delete desk.rewritePrevious;
    return { roleId, thread, access, task_id };
  }
  return { prepare, resolve, checkSource, consume: ticket => tickets.delete(ticket) };
}
