import { XP, XP_PER_LEVEL } from './config.js';

export function updateCompletion(task, completed, now) {
  if (task.completed === completed) return;
  task.completed = completed;
  task.completedAt = completed ? new Date(Math.max(now.getTime(), Date.parse(task.createdAt))).toISOString() : null;
  task.earnedXp = completed ? XP[task.importance] : 0;
}

export function growth(tasks, expeditionRecords = []) {
  const totalXp = tasks.reduce((sum, task) => sum + task.earnedXp, 0) + expeditionRecords.reduce((sum, record) => sum + (record.earnedXp ?? 0), 0);
  return { totalXp, level: 1 + Math.floor(totalXp / XP_PER_LEVEL), levelXp: totalXp % XP_PER_LEVEL, levelGoal: XP_PER_LEVEL };
}

export function orderTasks(tasks) {
  return [...tasks].sort((a, b) => Number(a.completed) - Number(b.completed)
    || XP[b.importance] - XP[a.importance]);
}
