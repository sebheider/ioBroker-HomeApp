/**
 * Building blocks shared by the settings tabs: form layout components, small buttons,
 * webhook URL helpers and pure helpers for editing the configuration draft.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { appPath } from '../../lib/api';
import type { AppConfig, Device, PopupSize, Room } from '../../lib/types';
import type { SettingsArea } from '../../lib/setupGuide';
import { Toggle } from '../../components/ui';
import { useStore } from '../../lib/store';
import { useMounted, useTimeouts } from '../hooks';
import { t } from '../../lib/i18n';

/** Props every settings tab receives. */
export interface TabProps {
  draft: AppConfig;
  setDraft: (c: AppConfig) => void;
  webhookToken: string;
  /** Secret of the kiosk agents' report address (POST /api/kiosk/report). */
  kioskToken?: string;
  /** Opens another settings area (links of the explanations; missing outside the settings page). */
  openTab?: (area: SettingsArea) => void;
}

/* ------------------------------------------------------------ draft helpers */

/** Config sections that are plain objects (as opposed to lists). */
type ObjectSection = 'app' | 'surveillance' | 'frigate' | 'energy' | 'weather' | 'octoprint' | 'bambu' | 'spotify';

/** Returns a setter that merges a partial update into one section of the draft. */
export const sectionSetter =
  <K extends ObjectSection>(draft: AppConfig, setDraft: (c: AppConfig) => void, key: K) =>
  (p: Partial<AppConfig[K]>) =>
    setDraft({ ...draft, [key]: { ...draft[key], ...p } });

/** Merges `p` into the list entry with the given id. */
export const patchById = <T extends { id: string }>(list: T[], id: string, p: Partial<T>) =>
  list.map((x) => (x.id === id ? { ...x, ...p } : x));

/** Adds `v` to the list or removes it if it is already contained. */
export const toggleItem = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Sizes of the camera and printer pop-ups to choose from (labels are catalog keys). */
export const POPUP_SIZES: { value: PopupSize; label: string }[] = [
  { value: 'medium', label: 'common.medium' },
  { value: 'large', label: 'common.large' },
  { value: 'full', label: 'common.almostFullScreen' },
];

/** Creates a readable id from a name ("Küche" -> "kueche") that is not in `taken` yet (adds _2, _3, ...). */
export const uid = (base: string, taken: string[]) => {
  const slug =
    base
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'neu';
  let id = slug;
  for (let i = 2; taken.includes(id); i++) id = `${slug}_${i}`;
  return id;
};

/** Class names that grey out and lock a block whose feature is switched off. */
export const dimUnless = (enabled: boolean) => (enabled ? '' : 'opacity-50 pointer-events-none');

/** Stable empty lists for selectors (a fresh `[]` per call would make zustand re-render endlessly). */
const NO_DEVICES: Device[] = [];
const NO_ROOMS: Room[] = [];

/**
 * Devices and rooms the tab should offer. In demo mode the draft is empty and the sample installation only
 * lives in the loaded config, so that one is used as long as the user has not added anything of their own.
 * Only the two lists are selected, so the tab does not re-render on other config changes.
 */
export function useInventory(draft: AppConfig) {
  const demo = useStore((s) => Boolean(s.status?.demo));
  const liveDevices = useStore((s) => s.config?.devices) ?? NO_DEVICES;
  const liveRooms = useStore((s) => s.config?.rooms) ?? NO_ROOMS;
  return {
    demo,
    devices: demo && !draft.devices.length ? liveDevices : draft.devices,
    rooms: demo && !draft.rooms.length ? liveRooms : draft.rooms,
  };
}

/* ------------------------------------------------------------ list rows */

/**
 * Stable React keys for the rows of a list whose entries have no id (scene actions, time windows).
 * Index keys would hand the inner state of a row (open pickers, focus) to its neighbour when a row is
 * deleted; here every row keeps its key until it is removed with `removeAt`. `scope` separates several
 * lists that share one hook (e.g. the actions of each scene).
 */
export function useRowKeys() {
  const lists = useRef(new Map<string, number[]>());
  const next = useRef(0);
  const keysOf = (scope: string) => {
    let keys = lists.current.get(scope);
    if (!keys) lists.current.set(scope, (keys = []));
    return keys;
  };
  return {
    /** Key of row `i` (rows appended by any means get a fresh key on first use). */
    keyAt: (i: number, scope = '') => {
      const keys = keysOf(scope);
      while (keys.length <= i) keys.push(next.current++);
      return keys[i];
    },
    /** Call together with deleting row `i`, so the rows below keep their keys. */
    removeAt: (i: number, scope = '') => {
      keysOf(scope).splice(i, 1);
    },
  };
}

/* ------------------------------------------------------------ async actions */

/** Runs one async action of a tab; see `useBusyAction`. */
export type BusyRunner = (task: () => Promise<void>, onError?: () => void) => Promise<void>;

/**
 * Busy flag plus runner for the "Testen" / "Suchen" / "Aktualisieren" buttons of the tabs: `run(task)` sets
 * the flag, shows a failing task's message as an error toast (after calling `onError`) and clears the flag
 * again – unless the tab was closed in the meantime. A second click while the task runs is ignored.
 */
export function useBusyAction(): [busy: boolean, run: BusyRunner] {
  const toast = useStore((s) => s.toast);
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback<BusyRunner>(
    async (task, onError) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      try {
        await task();
      } catch (e) {
        onError?.();
        toast((e as Error).message, 'error');
      } finally {
        running.current = false;
        if (mounted()) setBusy(false);
      }
    },
    [toast, mounted],
  );
  return [busy, run];
}

/* ------------------------------------------------------------ form layout */

/** Labelled form field with optional hint and an extra note below. */
export function Field({
  label,
  hint,
  note,
  children,
  className = '',
}: {
  label: string;
  hint?: string;
  note?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="lbl">{t(label)}</label>
      {children}
      {hint && <p className="text-[0.7rem] text-muted mt-1">{t(hint)}</p>}
      {note}
    </div>
  );
}

/** Settings section with a title and an optional control on the right. */
export function Card({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="glass p-4 sm:p-5 mb-4">
      <div className="flex items-center justify-between mb-4 gap-3">
        <h2 className="font-semibold">{t(title)}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

/** Text label with a toggle switch on the right. */
export const Switch = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <div className="flex items-center justify-between gap-3 py-1.5">
    <span className="text-sm">{t(label)}</span>
    <Toggle checked={checked} onChange={onChange} label={t(label)} />
  </div>
);

/** Longer placeholder mask for API keys and tokens. */
export const LONG_MASK = '••••••••••••••••';

/**
 * Input for a secret (password, token, key) that the server never sends back. The field stays empty;
 * `isSet` shows a dotted placeholder so the user sees that a value is stored (an empty field keeps it).
 * `autoComplete="new-password"` keeps the browser from filling in the login password.
 */
export function SecretInput({
  value,
  isSet,
  onChange,
  mono = false,
  mask = '••••••••',
}: {
  value: string | undefined;
  isSet?: boolean;
  onChange: (v: string) => void;
  mono?: boolean;
  mask?: string;
}) {
  return (
    <input
      className={mono ? 'field font-mono' : 'field'}
      type="password"
      autoComplete="new-password"
      value={value ?? ''}
      placeholder={isSet ? mask : ''}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Number input that maps an empty field to undefined. */
export function NumInput({
  value,
  onChange,
  placeholder,
}: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  placeholder?: string;
}) {
  return (
    <input
      className="field"
      type="number"
      step="any"
      value={value ?? ''}
      placeholder={placeholder ? t(placeholder) : undefined}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );
}

/** Hint shown instead of an empty list. */
export function EmptyHint({ children }: { children: ReactNode }) {
  return <div className="glass p-8 text-center text-sm text-muted">{typeof children === 'string' ? t(children) : children}</div>;
}

/** Small red trash-can button. */
export function DeleteButton({ onClick, label = 'settings.delete' }: { onClick: () => void; label?: string }) {
  return (
    <button className="btn btn-icon danger" onClick={onClick} aria-label={t(label)}>
      <Trash2 size={15} />
    </button>
  );
}

/* ------------------------------------------------------------ copy helpers */

/** A URL with a copy button. */
export function CopyUrl({ label, url }: { label: string; url: string }) {
  return (
    <div className="mt-2">
      <div className="mb-1">{t(label)}</div>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all font-mono text-[0.7rem] bg-black/20 rounded-lg px-2 py-1.5 select-all">{url}</code>
        <button className="btn btn-icon" onClick={() => navigator.clipboard?.writeText(url)} aria-label={t('settings.copy')}>
          <Copy size={14} />
        </button>
      </div>
    </div>
  );
}

/** Webhook URL the Surveillance Station calls on a detection (`camera` = id or name). */
const webhookUrl = (kind: 'motion' | 'people', camera: string, token: string) => {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return `${origin}${appPath(`/api/webhook/${kind}/${camera}`)}?token=${token}`;
};

/** Copyable webhook URLs for normal motion and advanced detection of one camera. */
export function WebhookUrls({ camera, token }: { camera: string; token: string }) {
  return (
    <>
      <CopyUrl label={t('settings.normalMotion')} url={webhookUrl('motion', camera, token)} />
      <CopyUrl label={t('settings.advancedDetectionPerson')} url={webhookUrl('people', camera, token)} />
    </>
  );
}

/** A script with a copy button (read-only text area). */
export function CodeBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  // resets the "Kopiert" label; the timer is cleared if the block unmounts in the meantime
  const later = useTimeouts();
  return (
    <div className="relative">
      <textarea readOnly className="field font-mono !text-[0.7rem] h-56 resize-y" value={text} onFocus={(e) => e.currentTarget.select()} />
      <button
        className="btn !py-1 !text-xs absolute top-2 right-5"
        onClick={() => {
          navigator.clipboard?.writeText(text);
          setCopied(true);
          later(() => setCopied(false), 2000);
        }}
      >
        <Copy size={13} /> {copied ? t('settings.copied') : t('settings.copy')}
      </button>
    </div>
  );
}
