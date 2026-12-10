#!/usr/bin/env node
/**
 * Runs the unit tests of the kiosk agent (kiosk-agent/tests) with the first Python 3 interpreter found:
 * "python3" on Linux and macOS, the "py" launcher or "python" on Windows, where "python3" is often
 * missing or only the Microsoft Store placeholder. Part of `npm run test:unit`, which the CI runs on
 * Linux, Windows and macOS.
 */
import { spawnSync } from 'node:child_process';

const TEST_ARGS = ['-m', 'unittest', 'discover', '-s', 'kiosk-agent/tests'];
const CANDIDATES = process.platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']];

for (const [command, ...prefix] of CANDIDATES) {
  // a placeholder or a Python 2 interpreter fails this probe and is skipped
  const probe = spawnSync(command, [...prefix, '-c', 'import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)'], {
    stdio: 'ignore',
  });
  if (probe.status !== 0) {
    continue;
  }
  const run = spawnSync(command, [...prefix, ...TEST_ARGS], { stdio: 'inherit' });
  process.exit(run.status ?? 1);
}

console.error('No Python 3 interpreter found (python3, python or py) – the kiosk agent tests need one.');
process.exit(1);
