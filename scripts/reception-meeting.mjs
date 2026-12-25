import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGuild } from '../src/guild.js';
import { createLibrary } from '../src/library.js';
import { createStorage } from '../src/storage.js';
import {
  exhibitionMeeting as firstNote, venueMeeting as secondNote, findMeetingReference, organizeMeeting
} from '../src/reception-meeting.js';

function meetingSession(guild, library, allowedId) {
  let currentNote;

  async function findReference(term) {
    const entry = findMeetingReference((await library.list()).filter(item => item.id === allowedId), term);
    if (!entry) return null;
    const { id, title, content, updatedAt } = await library.detail(entry.id);
    return { id, title, excerpt: content, updatedAt };
  }

  return {
    async organize(note, searchTerm) {
      currentNote = note;
      const reference = await findReference(searchTerm);
      return organizeMeeting(note, reference, await guild.meetingPendingLast());
    },
    followUpPending() {
      return currentNote ? { title: currentNote.title, pending: currentNote.pending } : null;
    }
  };
}

export async function runMeetingValidation() {
  const directory = await mkdtemp(join(tmpdir(), 'reception-meeting-'));
  const main = join(directory, 'dashboard.json');
  try {
    const storage = createStorage(directory);
    const guild = createGuild(storage);
    const library = createLibrary(storage);
    const approved = await library.change({
      action: 'create', title: '展板會議紀錄規範', type: 'document',
      content: '負責人未指定時，記為待確認。', source: '合成測試資料'
    });
    await library.change({
      action: 'create', title: '未核准的測試條目', type: 'note', content: '未列入本次檢索範圍。'
    });
    await guild.change({ action: 'meeting.preference', pendingLast: false });
    const unconfigured = await meetingSession(guild, library, approved.id).organize(firstNote, '展板會議紀錄');
    await guild.change({ action: 'meeting.preference', pendingLast: true });
    const before = await readFile(main);
    const first = meetingSession(guild, library, approved.id);
    const organized = await first.organize(firstNote, '展板會議紀錄');
    const followUp = first.followUpPending();
    const excluded = await first.organize(secondNote, '未核准的測試條目');
    const replaced = first.followUpPending();
    const reopened = createStorage(directory);
    const next = meetingSession(createGuild(reopened), createLibrary(reopened), approved.id);
    const freshFollowUp = next.followUpPending();
    const newConversation = await next.organize(secondNote, '沒有符合的標題');
    return { approvedId: approved.id, unconfigured, organized, followUp, replaced, excluded,
      freshFollowUp, newConversation, storageUnchanged: before.equals(await readFile(main)) };
  } finally {
    await rm(main, { force: true });
    await rmdir(directory);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await runMeetingValidation(), null, 2));
}
