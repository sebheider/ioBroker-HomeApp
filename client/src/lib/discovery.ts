/**
 * Merging a discovery proposal (POST /api/discovery) into the settings draft.
 *
 * Entries with the same id replace each other. Devices are additionally matched by their datapoints: a
 * discovered device that uses a datapoint of a device set up before is left out, so the existing device keeps
 * the user's edits (name, room, icon) and a new discovery never duplicates it – also when the discovery names
 * the device differently than an older version did (e.g. after changes to the detection order).
 */
import type { Device } from './types';

/** Merges two lists by id; entries of `add` win over existing ones with the same id. */
export function mergeById<T extends { id: string }>(old: T[], add: T[]): T[] {
  const merged = new Map(old.map((x) => [x.id, x]));
  for (const x of add) merged.set(x.id, x);
  return [...merged.values()];
}

/**
 * Adds discovered devices to the existing ones.
 * @returns the merged list and the number of discovered devices left out because an existing device already
 *   uses one of their datapoints
 */
export function mergeDevices(old: Device[], found: Device[]): { devices: Device[]; skipped: number } {
  const merged = new Map(old.map((d) => [d.id, d]));
  const used = new Set(old.flatMap((d) => Object.values(d.states)).filter(Boolean));
  let skipped = 0;
  for (const d of found) {
    if (!merged.has(d.id) && Object.values(d.states).some((id) => used.has(id))) {
      skipped++;
      continue;
    }
    merged.set(d.id, d);
  }
  return { devices: [...merged.values()], skipped };
}
