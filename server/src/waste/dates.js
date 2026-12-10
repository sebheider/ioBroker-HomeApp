/**
 * Calendar days as 'YYYY-MM-DD' strings in the local time of the server (the time zone of the ioBroker
 * host). Pickups are whole days, so the waste module compares and shifts these keys instead of times.
 */

const pad = (n) => String(n).padStart(2, '0');

/**
 * Local calendar day of a date.
 *
 * @param {Date} date
 * @returns {string} 'YYYY-MM-DD'
 */
export const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * Local midnight of a calendar day.
 *
 * @param {string} key 'YYYY-MM-DD'
 * @returns {Date}
 */
export const dayStart = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/**
 * The day `n` days after `key` (before it for a negative `n`); daylight saving changes do not matter.
 *
 * @param {string} key 'YYYY-MM-DD'
 * @param {number} n
 * @returns {string} 'YYYY-MM-DD'
 */
export const addDays = (key, n) => {
  const d = dayStart(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
};
