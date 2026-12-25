import test from 'node:test';
import assert from 'node:assert/strict';
import { runMeetingValidation } from '../scripts/reception-meeting.mjs';

test('合成會議整理保留當前上下文、跨對話套用已存偏好及限定本機來源', async () => {
  const result = await runMeetingValidation();

  assert.deepEqual(result.followUp, { title: '合成例會：展板', pending: ['負責人尚未指定。'] });
  assert.deepEqual(result.replaced, { title: '合成例會：場地', pending: ['彩排時段尚未確認。'] });
  assert.equal(result.freshFollowUp, null);

  assert.equal(result.unconfigured.sections.at(-1).heading, '本機參考');
  assert.equal(result.organized.sections.at(-1).heading, '待確認事項');
  assert.deepEqual(result.newConversation.sections.at(-1), { heading: '待確認事項', items: ['彩排時段尚未確認。'] });

  assert.equal(result.organized.reference.id, result.approvedId);
  assert.equal(result.organized.reference.title, '展板會議紀錄規範');
  assert.equal(result.organized.reference.excerpt, '負責人未指定時，記為待確認。');
  assert.ok(result.organized.reference.updatedAt);
  assert.equal(result.excluded.reference, null);
  assert.equal(result.newConversation.reference, null);
  assert.match(result.newConversation.sections.find(section => section.heading === '本機參考').items[0], /沒有符合/);
  assert.equal(result.storageUnchanged, true);
});
