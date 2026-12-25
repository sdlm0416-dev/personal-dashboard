import { requireValid } from './validation.js';

export const meetingPreference = '一律把待確認事項列在最後';
export const exhibitionMeeting = {
  title: '合成例會：展板',
  decisions: ['保留原展板尺寸。'],
  actions: ['12 月 12 日核對展板。'],
  pending: ['負責人尚未指定。']
};
export const venueMeeting = {
  title: '合成例會：場地',
  decisions: ['沿用原場地。'],
  actions: [],
  pending: ['彩排時段尚未確認。']
};

const meetings = {
  exhibition: { note: exhibitionMeeting, searchTerm: '展板會議紀錄' },
  venue: { note: venueMeeting, searchTerm: '場地會議紀錄' }
};
const syntheticReferences = [{
  id: 'meeting-example-01', title: '展板會議紀錄規範',
  excerpt: '負責人未指定時，記為待確認。'
}];

export const meetingChoices = Object.entries(meetings).map(([id, { note }]) => [id, note.title]);

export function findMeetingReference(entries, term) {
  return term.trim() ? entries.find(entry => entry.title.includes(term.trim())) : undefined;
}

export function organizeMeeting(note, reference, pendingLast) {
  const sections = [
    { heading: '決議', items: note.decisions },
    { heading: '待辦', items: note.actions }
  ];
  const pending = { heading: '待確認事項', items: note.pending };
  if (!pendingLast) sections.push(pending);
  sections.push({ heading: '本機參考',
    items: [reference ? reference.title + '｜' + reference.excerpt : '核准的本機來源沒有符合的條目。'] });
  if (pendingLast) sections.push(pending);
  return { title: note.title, sections, reference };
}

export function meetingExample(id, pendingLast) {
  requireValid(Object.hasOwn(meetings, id), '找不到內建合成會議紀錄。');
  const { note, searchTerm } = meetings[id];
  return organizeMeeting(note, findMeetingReference(syntheticReferences, searchTerm) ?? null, pendingLast);
}
