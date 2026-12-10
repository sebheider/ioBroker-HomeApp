/**
 * Settings → Waste collection: assignment of the calendar's entries to kinds of waste.
 *
 * Disposal companies name their pickups in their own words and fields ("Restmülltonne 2-wö." in the title,
 * "Tour A" in the description …). After an address was tested or a file uploaded, this card asks which field
 * names the kind and which entry is which bin; only then do symbol, colour and reminder fit. Every distinct
 * entry of the chosen field can keep the recognised kind, get another one and an own name, or be ignored
 * (an event that is no pickup). The server applies the assignment (waste/kinds.js `classify`), also to the
 * preview of the next dates while the settings are not saved yet.
 */
import { forwardRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { t } from '../../lib/i18n';
import type { WasteEntry, WasteField, WasteKindChoice, WasteRule } from '../../lib/types';
import { Card, Field } from './shared';

/** Catalog keys of the fields that may name the kind, in the order of the select. */
const FIELD_LABELS: Record<WasteField, string> = {
  summary: 'settings.waste.field.summary',
  description: 'settings.waste.field.description',
  categories: 'settings.waste.field.categories',
  location: 'settings.waste.field.location',
};

/** Catalog keys of the kinds an entry can be assigned to, in the order of the select. */
const KIND_LABELS: Record<Exclude<WasteKindChoice, 'auto'>, string> = {
  rest: 'settings.waste.kind.rest',
  bio: 'settings.waste.kind.bio',
  paper: 'settings.waste.kind.paper',
  yellow: 'settings.waste.kind.yellow',
  glass: 'settings.waste.kind.glass',
  bulky: 'settings.waste.kind.bulky',
  hazard: 'settings.waste.kind.hazard',
  tree: 'settings.waste.kind.tree',
  other: 'settings.waste.kind.other',
  ignore: 'settings.waste.kind.ignore',
};

/** The server lists at most this many entries per field (see waste/kinds.js); a full list is no list of kinds. */
const MAX_ENTRIES = 60;

/** Name of a recognised kind; unknown kinds ("x:…") count as not recognised. */
const autoName = (entry: WasteEntry) =>
  entry.auto.key in KIND_LABELS ? t(KIND_LABELS[entry.auto.key as keyof typeof KIND_LABELS]) : t('settings.waste.kindUnknown');

interface MappingProps {
  field: WasteField;
  mapping: WasteRule[];
  /** Entries of every field, from the preview of the calendar. */
  entries: Record<WasteField, WasteEntry[]>;
  /** The calendar was just read: ask to check the assignment. */
  review: boolean;
  onChange: (patch: { field?: WasteField; mapping?: WasteRule[] }) => void;
}

/** The assignment card; the ref lets the tab scroll it into view after a new calendar was read. */
export const WasteMappingCard = forwardRef<HTMLDivElement, MappingProps>(function WasteMappingCard(
  { field, mapping, entries, review, onChange },
  ref,
) {
  const list = entries[field] ?? [];
  const ruleOf = (text: string) => mapping.find((rule) => rule.entry === text);
  /** Changes the rule of one entry; a rule that keeps the recognised kind without own name is dropped. */
  const setRule = (text: string, patch: Partial<WasteRule>) => {
    const next = { entry: text, kind: 'auto' as WasteKindChoice, label: '', ...ruleOf(text), ...patch };
    const others = mapping.filter((rule) => rule.entry !== text);
    onChange({ mapping: next.kind === 'auto' && !next.label ? others : [...others, next] });
  };
  const unrecognised = list.filter((entry) => entry.auto.key.startsWith('x:') && (ruleOf(entry.text)?.kind ?? 'auto') === 'auto').length;

  return (
    <div ref={ref} className="scroll-mt-4">
      <Card title="settings.waste.mappingTitle">
        <p className="text-sm text-muted mb-3">{t('settings.waste.mappingIntro')}</p>
        {review && (
          <p className="text-sm rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 mb-3 flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-300" aria-hidden />
            {t('settings.waste.mappingReview')}
          </p>
        )}
        <Field label="settings.waste.mappingField" hint="settings.waste.mappingFieldHint" className="max-w-md">
          <select className="field" value={field} onChange={(e) => onChange({ field: e.target.value as WasteField })}>
            {(Object.keys(FIELD_LABELS) as WasteField[]).map((key) => (
              <option key={key} value={key} disabled={key !== 'summary' && !entries[key]?.length}>
                {t('settings.waste.fieldOption', { field: t(FIELD_LABELS[key]), count: entries[key]?.length ?? 0 })}
              </option>
            ))}
          </select>
        </Field>
        {list.length >= MAX_ENTRIES && <p className="text-xs text-amber-400 mt-2">{t('settings.waste.mappingManyEntries')}</p>}
        {unrecognised > 0 && (
          <p className="text-xs text-amber-400 mt-2">{t('settings.waste.mappingUnrecognised', { count: unrecognised })}</p>
        )}
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="font-medium py-1 pr-3">{t('settings.waste.mappingEntry')}</th>
                <th className="font-medium py-1 pr-3">{t('settings.waste.mappingKind')}</th>
                <th className="font-medium py-1">{t('settings.waste.mappingName')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((entry) => {
                const rule = ruleOf(entry.text);
                const kind = rule?.kind ?? 'auto';
                const missing = kind === 'auto' && entry.auto.key.startsWith('x:');
                return (
                  <tr key={entry.text} className="border-t border-line align-top">
                    <td className="py-2 pr-3 min-w-40">
                      <div className="break-words" title={entry.text}>
                        {entry.text}
                      </div>
                      <div className={`text-xs ${missing ? 'text-amber-400' : 'text-muted'}`}>
                        {t('settings.waste.mappingCount', { count: entry.count })}
                        {missing && <> · {t('settings.waste.kindUnknown')}</>}
                      </div>
                    </td>
                    <td className="py-2 pr-3 min-w-44">
                      <select
                        className="field !py-1.5"
                        aria-label={t('settings.waste.mappingKindOf', { entry: entry.text })}
                        value={kind}
                        onChange={(e) => setRule(entry.text, { kind: e.target.value as WasteKindChoice })}
                      >
                        <option value="auto">{t('settings.waste.kindAuto', { kind: autoName(entry) })}</option>
                        {(Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]).map((key) => (
                          <option key={key} value={key}>
                            {t(KIND_LABELS[key])}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 min-w-36">
                      <input
                        className="field !py-1.5"
                        aria-label={t('settings.waste.mappingNameOf', { entry: entry.text })}
                        value={rule?.label ?? ''}
                        placeholder={entry.auto.label}
                        disabled={kind === 'ignore'}
                        maxLength={40}
                        onChange={(e) => setRule(entry.text, { label: e.target.value })}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
});
