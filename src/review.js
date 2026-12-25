import { shiftDate } from './config.js';

export function dailySummary(date, tasks, review) {
  const completed = tasks.filter(task => task.completed);
  const firstCompletion = completed.reduce((earliest, task) =>
    earliest && earliest < task.completedAt ? earliest : task.completedAt, null);
  return {
    date,
    total: tasks.length,
    completed: completed.length,
    rate: tasks.length ? completed.length / tasks.length : null,
    firstCompletion,
    xp: completed.reduce((sum, task) => sum + task.earnedXp, 0),
    ratings: review?.ratings ?? {}
  };
}

export function recentReviews(data, today) {
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(today, -index);
    return dailySummary(date, data.tasks.filter(task => task.date === date),
      data.dailyReviews.find(review => review.date === date));
  });
}
