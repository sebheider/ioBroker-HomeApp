/**
 * File helpers.
 *
 * Used for every file the server persists itself (config.json, history.json, alerts.json …): those
 * files must never be left half-written by a crash or a power cut, otherwise the next start would
 * lose the whole configuration.
 */
import fs from 'node:fs';

/** Error codes of a rename while another process (virus scanner, indexer) briefly holds the file on Windows. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** First pause before a busy rename is tried again; it grows with every attempt. */
const RETRY_DELAY_MS = 25;

/**
 * Blocks the thread for `ms` milliseconds – only for very short waits.
 *
 * @param {number} ms pause in milliseconds
 */
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Writes `data` to `file` and flushes it to the disk, so the following rename never publishes a file
 * whose content is still only in the page cache (a power cut could otherwise leave an empty file).
 *
 * @param {string} file path of the file
 * @param {string|Buffer} data content to write
 */
function writeDurable(file, data) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, data);
    try {
      fs.fsyncSync(fd);
    } catch {
      /* some file systems (e.g. certain network shares) do not support fsync – the rename still applies */
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Writes a file atomically: the data goes to `<file>.tmp` first, which then replaces the file, so a crash
 * never leaves a half-written file behind. With `retries` a rename that fails because the target is busy
 * (EPERM / EBUSY / EACCES) is repeated after a short, growing pause; other errors are thrown right away.
 * If the file cannot be replaced, the temporary file is removed again and the old file stays untouched.
 *
 * @param {string} file
 * @param {string|Buffer} data
 * @param {{retries?: number}} [opts]
 * @throws {Error} the error of the write or of the last rename attempt
 */
export function writeFileAtomic(file, data, { retries = 0 } = {}) {
  const tmp = `${file}.tmp`;
  try {
    writeDurable(tmp, data);
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        if (attempt >= retries || !BUSY.has(err.code)) {
          throw err;
        }
        sleepSync(RETRY_DELAY_MS * (attempt + 1));
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* the original error is the one worth reporting */
    }
    throw err;
  }
}
