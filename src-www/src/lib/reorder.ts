/** Reordering helper of the settings lists (drag & drop and arrow buttons); tested with node:test. */

/**
 * Moves the entry at `from` to `to` without changing the original list or dropping other entries.
 * Invalid or equal indexes return the original list (same reference, so callers can skip updates).
 */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= items.length || to >= items.length || from === to)
    return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
