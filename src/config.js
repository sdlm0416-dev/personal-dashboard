export const HOST = '127.0.0.1';
export const PORT = 4317;
export const CHURCH_PORT = 4318;
export const APP_ID = 'personal-dashboard';
export const DATA_VERSION = 1;
export const MAX_DATA_BYTES = 5 * 1024 * 1024;
export const XP = Object.freeze({ low: 5, normal: 10, high: 20 });
export const XP_PER_LEVEL = 100;
export const REVIEW_KEYS = ['start', 'motivation', 'effort'];

export function localDate(date = new Date()) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return [year, month, day].join('-');
}

export function shiftDate(date, days) {
  const calendar = new Date(date + 'T12:00:00.000Z');
  calendar.setUTCDate(calendar.getUTCDate() + days);
  return calendar.toISOString().slice(0, 10);
}
