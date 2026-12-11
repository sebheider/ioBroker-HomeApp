/**
 * Merging a discovery proposal (POST /api/discovery) into the settings draft.
 *
 * Entries with the same id replace each other. Devices are additionally matched by their datapoints: a
 * discovered device that uses a datapoint of a device set up before is left out, so the existing device keeps
 * the user's edits (name, room, icon) and a new discovery never duplicates it – also when the discovery names
 * the device differently than an older version did (e.g. after changes to the detection order).
 */
import type { AppConfig, Device, Scene } from './types';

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

/**
 * Adds discovered scenes to the existing ones. A scene that exists already keeps the user's edits and only
 * gets the actions of datapoints it does not switch yet – so "all lights off" grows with every partial
 * discovery (rooms, folders) instead of being replaced by the lights of the last part.
 */
export function mergeScenes(old: Scene[], found: Scene[]): Scene[] {
  const merged = new Map(old.map((s) => [s.id, s]));
  for (const s of found) {
    const existing = merged.get(s.id);
    if (!existing) {
      merged.set(s.id, s);
      continue;
    }
    const known = new Set(existing.actions.map((a) => a.state));
    merged.set(s.id, { ...existing, actions: [...existing.actions, ...s.actions.filter((a) => !known.has(a.state))] });
  }
  return [...merged.values()];
}

/** True if the datapoint `id` is the object `prefix` or lies below it. */
export const isBelow = (id: string, prefix: string) => id === prefix || id.startsWith(`${prefix}.`);

/** Number of devices with a datapoint below the object folder `prefix` (e.g. `hue.0`). */
export const devicesBelow = (devices: Device[], prefix: string) =>
  devices.filter((d) => Object.values(d.states).some((id) => id && isBelow(id, prefix))).length;

/**
 * Removes everything the discovery sets up: rooms, devices, scenes and the datapoints of the PV system and the
 * weather station (the weather location stays). Only the draft changes – nothing is lost before saving.
 */
export const resetInventory = (draft: AppConfig): AppConfig => ({
  ...draft,
  rooms: [],
  devices: [],
  scenes: [],
  energy: { ...draft.energy, enabled: false, states: {} },
  weather: { ...draft.weather, states: {} },
});
