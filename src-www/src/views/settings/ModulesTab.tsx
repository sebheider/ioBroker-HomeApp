/**
 * Einstellungen → Module.
 * - Integrated modules are part of the app: they can only be switched off (their settings are kept).
 * - External modules are installed from a package (ZIP or module.json, schema docs/module.schema.json).
 *   Installing and removing take effect at once; switching on and the settings are part of the draft
 *   and apply after saving, like every other setting.
 */
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, FileUp, LayoutDashboard, PanelTop, RotateCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { api } from '../../lib/api';
import { useStore } from '../../lib/store';
import {
  extensionConfig,
  missingSettings,
  type ExtensionConfig,
  type ExtensionSetting,
  type ExtensionValue,
  type InstalledExtension,
} from '../../lib/extensions';
import { StatePicker } from '../../components/Pickers';
import { extensionIcon } from '../../components/Extension';
import { Toggle } from '../../components/ui';
import { Card, CodeBlock, DeleteButton, Field, NumInput, Switch, type TabProps } from './shared';
import { t } from '../../lib/i18n';

const MAX_PACKAGE_MB = 5;
const DOCS_URL = 'https://github.com/sebheider/ioBroker.homeapp/blob/main/docs/MODULES.md';

/** Built-in modules: id, name and description (catalog keys). */
const BUILT_IN = [
  ['weather', 'common.weather', 'settings.modules.forecastRainRadarMoonAnd'],
  ['printer', 'common.n3dPrinter', 'settings.modules.octoprintOrBambuLabWith'],
  ['spotify', 'common.spotify', 'settings.modules.playbackAndMiniPlayerVia'],
  ['mower', 'common.lawnMower', 'settings.modules.pageMapAndControlOf'],
] as const;

/** Integrated modules: fixed part of the app, only switchable. */
function BuiltInModules({ draft, setDraft }: Pick<TabProps, 'draft' | 'setDraft'>) {
  return (
    <Card title={t('settings.modules.builtInModules')}>
      <p className="text-sm text-muted mb-3">{t('settings.modules.builtIntoTheAppThese')}</p>
      <div className="divide-y divide-[var(--line)]">
        {BUILT_IN.map(([id, label, text]) => (
          <div key={id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <div className="text-sm font-medium">{t(label)}</div>
              <div className="text-xs text-muted">{t(text)}</div>
            </div>
            <Toggle
              checked={draft.modules[id]}
              onChange={(enabled) => setDraft({ ...draft, modules: { ...draft.modules, [id]: enabled } })}
              label={label}
            />
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Input for one settings slot declared by the module. */
function SettingField({
  setting,
  value,
  onChange,
}: {
  setting: ExtensionSetting;
  value: ExtensionValue;
  onChange: (v: ExtensionValue) => void;
}) {
  const label = `${setting.label}${setting.required ? ' *' : ''}`;
  const hint = [
    setting.description,
    setting.type === 'datapoint'
      ? setting.write
        ? t('settings.modules.theModuleMayReadAnd')
        : t('settings.modules.theModuleMayOnlyRead')
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  switch (setting.type) {
    case 'datapoint':
      return (
        <Field label={label} hint={hint}>
          <StatePicker value={typeof value === 'string' ? value : ''} onChange={onChange} />
        </Field>
      );
    case 'number':
      return (
        <Field label={`${label}${setting.unit ? ` (${setting.unit})` : ''}`} hint={hint || undefined}>
          <NumInput value={typeof value === 'number' ? value : undefined} onChange={(v) => onChange(v ?? null)} />
        </Field>
      );
    case 'boolean':
      return (
        <div>
          <Switch label={label} checked={value === true} onChange={onChange} />
          {hint && <p className="text-[0.7rem] text-muted">{hint}</p>}
        </div>
      );
    case 'select':
      return (
        <Field label={label} hint={hint || undefined}>
          <select className="field" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)}>
            {(setting.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      );
    default:
      return (
        <Field label={label} hint={hint || undefined}>
          <input
            className="field"
            value={typeof value === 'string' ? value : ''}
            maxLength={200}
            onChange={(e) => onChange(e.target.value)}
          />
        </Field>
      );
  }
}

/** One installed external module: details, switch, settings and removal. */
function ExtensionItem({
  item,
  draft,
  setDraft,
  onRemove,
}: {
  item: InstalledExtension;
  draft: TabProps['draft'];
  setDraft: TabProps['setDraft'];
  onRemove: () => void;
}) {
  const m = item.manifest;
  if (!m) {
    return (
      <div className="rounded-2xl border border-rose-400/40 bg-rose-500/5 p-4 flex items-start gap-3">
        <TriangleAlert size={18} className="text-rose-400 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="font-semibold text-sm">{item.id}</div>
          <p className="text-xs text-rose-300 mt-0.5 break-words">
            {t('settings.modules.invalidPackage')} {item.error}
          </p>
          <p className="text-xs text-muted mt-1">{t('settings.modules.thisModuleCannotBeUsed')}</p>
        </div>
        <DeleteButton onClick={onRemove} label={t('settings.modules.removeName', { name: item.id })} />
      </div>
    );
  }
  const cfg = extensionConfig(m, draft.extensions);
  const update = (next: ExtensionConfig) => setDraft({ ...draft, extensions: { ...draft.extensions, [m.id]: next } });
  const Icon = extensionIcon(m.icon);
  const missing = missingSettings(m, cfg);
  return (
    <div className="rounded-2xl border border-line p-4">
      <div className="flex items-start gap-3">
        <div className={`icon-bubble tone-violet ${cfg.enabled ? 'on' : ''} !w-10 !h-10 shrink-0`}>
          <Icon size={18} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{m.name}</span>
            <span className="text-xs text-muted">
              {t('common.version')} {m.version}
              {m.author ? ` · ${m.author}` : ''}
            </span>
          </div>
          {m.description && <p className="text-xs text-muted mt-0.5">{m.description}</p>}
          <div className="flex flex-wrap gap-1.5 mt-2">
            {m.page && (
              <span className="chip !text-[0.68rem]">
                <PanelTop size={11} /> {t('settings.modules.customPage')}
                {m.page.entry ? t('settings.modules.html') : ''}
              </span>
            )}
            {m.widget && (
              <span className="chip !text-[0.68rem]">
                <LayoutDashboard size={11} /> {t('settings.modules.homePageWidget')}
                {m.widget.entry ? t('settings.modules.html') : ''}
              </span>
            )}
            {m.homepage && (
              <a className="chip !text-[0.68rem]" href={m.homepage} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={11} /> {t('settings.modules.projectPage')}
              </a>
            )}
          </div>
        </div>
        <Toggle
          checked={cfg.enabled}
          onChange={(enabled) => update({ ...cfg, enabled })}
          label={t('settings.modules.enableName', { name: m.name })}
        />
      </div>
      {m.settings.length > 0 && (
        <div className="grid sm:grid-cols-2 gap-3 mt-4">
          {m.settings.map((s) => (
            <SettingField
              key={s.key}
              setting={s}
              value={cfg.settings[s.key] ?? null}
              onChange={(v) => update({ ...cfg, settings: { ...cfg.settings, [s.key]: v } })}
            />
          ))}
        </div>
      )}
      {cfg.enabled && missing.length > 0 && (
        <p className="text-xs text-amber-400 mt-3">
          {t('settings.modules.requiredFieldsAreMissing')} {missing.map((s) => s.label).join(', ')}.
        </p>
      )}
      <div className="flex justify-end mt-3">
        <button className="btn !py-1.5 !text-xs danger" onClick={onRemove}>
          {t('common.remove')}
        </button>
      </div>
    </div>
  );
}

/** External modules: install from a package, list, switch on, configure and remove. */
function ExternalModules({ draft, setDraft }: Pick<TabProps, 'draft' | 'setDraft'>) {
  const toast = useStore((s) => s.toast);
  const [list, setList] = useState<InstalledExtension[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = () =>
    api
      .extensions()
      .then((r) => {
        setList(r.extensions);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  const install = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_PACKAGE_MB * 1024 * 1024)
      return toast(t('settings.modules.thePackageIsLargerThan', { size: MAX_PACKAGE_MB }), 'error');
    setBusy(true);
    try {
      const r = await api.installExtension(file);
      const what = r.previousVersion
        ? t('settings.modules.updatedPreviousVersion', { previous: r.previousVersion, version: r.manifest.version })
        : t('settings.modules.versionInstalled', { version: r.manifest.version });
      toast(
        `${r.manifest.name} ${what}` +
          (extensionConfig(r.manifest, draft.extensions).enabled ? '' : t('settings.modules.enableAndSaveNow')),
        'success',
      );
      await load();
    } catch (e) {
      toast(t('settings.modules.installationFailedError', { error: (e as Error).message }), 'error');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const remove = async (item: InstalledExtension) => {
    const name = item.manifest?.name ?? item.id;
    if (!window.confirm(t('settings.modules.removeExternalModuleNameWith', { name }))) return;
    try {
      // the server drops the module's stored settings itself; the draft keeps no unsaved change for it
      await api.removeExtension(item.id);
      toast(t('settings.modules.nameRemoved', { name }), 'success');
      await load();
    } catch (e) {
      toast(t('settings.modules.couldNotRemoveError', { error: (e as Error).message }), 'error');
    }
  };

  return (
    <Card
      title={t('settings.modules.externalModules')}
      right={
        <div className="flex gap-2">
          <button
            className="btn btn-icon"
            onClick={() => load()}
            aria-label={t('settings.modules.reloadList')}
            title={t('settings.modules.reloadList')}
          >
            <RotateCw size={15} />
          </button>
          <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
            <FileUp size={15} /> {busy ? t('settings.modules.installing') : t('settings.modules.installModule')}
          </button>
        </div>
      }
    >
      <input
        ref={input}
        type="file"
        accept=".zip,.json,application/zip,application/json"
        className="hidden"
        onChange={(e) => install(e.target.files?.[0])}
      />
      <p className="text-sm text-muted mb-3">
        {t('settings.modules.thirdPartyExtensionsOrCustom')} <code>module.json</code>
        {t('settings.modules.usingModuleSchemaVersion1')}{' '}
        <a className="underline" href={DOCS_URL} target="_blank" rel="noreferrer noopener">
          {t('settings.modules.guideSchema')}
        </a>
      </p>
      <div className="flex items-start gap-2 text-xs rounded-xl px-3 py-2 mb-4 bg-sky-500/10 border border-sky-400/30">
        <ShieldCheck size={14} className="shrink-0 mt-0.5 text-sky-400" />
        <span>{t('settings.modules.modulesRunInIsolationThey')}</span>
      </div>
      {error && <p className="text-sm text-rose-400 mb-3">{error}</p>}
      {list === null && !error && <p className="text-sm text-muted">{t('common.loading')}</p>}
      {list?.length === 0 && (
        <div className="text-sm text-muted">
          <p className="mb-2">
            {t('settings.modules.noExternalModulesInstalledYet')} <code>module.json</code>:
          </p>
          <CodeBlock text={exampleManifest()} />
        </div>
      )}
      <div className="flex flex-col gap-3">
        {list?.map((item) => (
          <ExtensionItem key={item.id} item={item} draft={draft} setDraft={setDraft} onRemove={() => remove(item)} />
        ))}
      </div>
    </Card>
  );
}

/** Example module.json of the empty list; its labels in the current language. */
const exampleManifest = () =>
  JSON.stringify(
    {
      manifestVersion: 1,
      id: 'pool',
      name: 'Pool',
      version: '1.0.0',
      icon: 'waves',
      settings: [
        { key: 'water', type: 'datapoint', label: t('settings.modules.exampleWaterTemperature'), required: true },
        { key: 'pump', type: 'datapoint', label: t('settings.modules.examplePump'), write: true },
      ],
      page: {
        cards: [
          { type: 'value', datapoint: 'water', unit: '°C', decimals: 1 },
          { type: 'switch', datapoint: 'pump' },
        ],
      },
    },
    null,
    2,
  );

/** Tab "Module": switch built-in modules off, install, enable and configure external modules. */
export function ModulesTab({ draft, setDraft }: TabProps) {
  return (
    <>
      <BuiltInModules draft={draft} setDraft={setDraft} />
      <ExternalModules draft={draft} setDraft={setDraft} />
    </>
  );
}
