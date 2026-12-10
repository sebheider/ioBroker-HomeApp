/**
 * Settings → Help: where the data of the app comes from.
 *
 * Lists the integrations the automatic discovery knows – the generic area (lawn mower, PV system, heat pump,
 * weather station …), the manufacturer and the ioBroker adapter that has to provide the datapoints – with
 * the live state of that adapter (installed, running, devices it feeds). Below: how other manufacturers are
 * connected. Which functions need no adapter at all is shown by the overview above it (Guide.tsx).
 *
 * {@link KnownAdapters} shows the same adapter states compactly – in the setup assistant and in the guide box
 * of the settings areas whose data comes from these adapters.
 */
import { useEffect, useState } from 'react';
import { Database } from 'lucide-react';
import { t } from '../../lib/i18n';
import { INTEGRATION_AREAS, adapterState, type AdapterState } from '../../lib/integrations';
import { api, type IntegrationStatus, type IntegrationsReport } from '../../lib/api';
import { Card } from './shared';

/** Label key and accent colour of an adapter state. */
const STATE: Record<AdapterState, { label: string; color?: string }> = {
  running: { label: 'integrations.stateRunning', color: '#10b981' },
  stopped: { label: 'integrations.stateStopped', color: '#f59e0b' },
  missing: { label: 'integrations.stateMissing', color: '#94a3b8' },
  unknown: { label: 'integrations.stateUnknown' },
};

/** How long a loaded report is reused (ms): several boxes on one page share one request. */
const REPORT_TTL_MS = 15_000;
let cachedReport: { at: number; promise: Promise<IntegrationsReport> } | null = null;

/** The integrations report, from the cache when it is recent; a failed request is not cached. */
function loadReport(): Promise<IntegrationsReport> {
  if (cachedReport && Date.now() - cachedReport.at < REPORT_TTL_MS) return cachedReport.promise;
  const promise = api.integrations();
  cachedReport = { at: Date.now(), promise };
  promise.catch(() => {
    if (cachedReport?.promise === promise) cachedReport = null;
  });
  return promise;
}

/** Loads the integrations and the state of their adapters once per mount; `data` is null while loading. */
function useIntegrations() {
  const [data, setData] = useState<IntegrationsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    loadReport()
      .then((result) => active && setData(result))
      .catch((err: Error) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, []);
  return { data, error };
}

/**
 * The adapters the discovery knows for some integration areas (`*`: all), each with its live state – e.g.
 * "navimow (Segway Navimow) · not installed". Renders nothing while loading or when none is known.
 */
export function KnownAdapters({ areas, className = '' }: { areas: readonly string[]; className?: string }) {
  const { data } = useIntegrations();
  const items = (data?.integrations ?? []).filter((item) => areas.includes('*') || item.areas.some((area) => areas.includes(area)));
  if (!items.length) return null;
  return (
    <span className={`flex flex-wrap items-center gap-1.5 text-xs ${className}`}>
      <span className="text-muted">{t('integrations.knownAdapters')}</span>
      {[...items]
        .sort((a, b) => areaRank(a) - areaRank(b))
        .map((item) => {
          const { label, color } = STATE[adapterState(item)];
          return (
            <span
              key={item.id}
              className={`chip !cursor-default !py-0.5 !px-2 !text-xs ${color ? 'on' : ''}`}
              style={color ? { ['--tone' as string]: color } : undefined}
              title={item.areas.map((area) => t(INTEGRATION_AREAS[area] ?? area)).join(' · ')}
            >
              <code>{item.adapter}</code> ({item.vendor}) · {t(label)}
            </span>
          );
        })}
    </span>
  );
}

/** Display order of an integration: the position of its first area in INTEGRATION_AREAS. */
const AREA_ORDER = Object.keys(INTEGRATION_AREAS);
const areaRank = (item: IntegrationStatus) => {
  const rank = AREA_ORDER.indexOf(item.areas[0]);
  return rank < 0 ? AREA_ORDER.length : rank;
};

/**
 * One integration: areas, manufacturer, adapter, its state and what to do when it is missing. `demo`: the
 * sample installation feeds no adapter, so the number of devices is left out.
 */
function IntegrationRow({ item, demo }: { item: IntegrationStatus; demo: boolean }) {
  const state = adapterState(item);
  const { label, color } = STATE[state];
  return (
    <li className="rounded-xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{item.areas.map((area) => t(INTEGRATION_AREAS[area] ?? area)).join(' · ')}</span>
        <span className="text-muted">{item.vendor}</span>
        <span className="ml-auto flex flex-wrap gap-1.5">
          <code className="chip !cursor-default">{t('integrations.adapterName', { adapter: item.adapter })}</code>
          <span className={`chip !cursor-default ${color ? 'on' : ''}`} style={color ? { ['--tone' as string]: color } : undefined}>
            {t(label)}
          </span>
        </span>
      </div>
      {!demo && (
        <div className="text-xs text-muted mt-1">
          {item.devices > 0 ? t('integrations.devicesFed', { count: item.devices }) : t('integrations.noDevicesYet')}
          {item.own && <> · {t('integrations.ownProfile')}</>}
        </div>
      )}
      {state === 'missing' && <p className="text-xs text-amber-300 mt-1">{t('integrations.installHint', { adapter: item.adapter })}</p>}
      {state === 'stopped' && <p className="text-xs text-amber-300 mt-1">{t('integrations.stoppedHint', { adapter: item.adapter })}</p>}
    </li>
  );
}

/** The integrations card of the help tab. */
export function IntegrationsCard() {
  const { data, error } = useIntegrations();
  return (
    <Card title="integrations.title">
      <p className="text-sm text-muted mb-3 flex items-start gap-2">
        <Database size={16} className="mt-0.5 shrink-0" />
        {t('integrations.intro')}
      </p>
      {error && <p className="text-sm text-rose-400">{error}</p>}
      {!data && !error && <p className="text-sm text-muted">{t('integrations.loading')}</p>}
      {data?.demo && <p className="text-xs text-muted mb-2">{t('integrations.demoNote')}</p>}
      {data && (
        <ul className="grid gap-2">
          {[...data.integrations]
            .sort((a, b) => areaRank(a) - areaRank(b))
            .map((item) => (
              <IntegrationRow key={item.id} item={item} demo={data.demo} />
            ))}
        </ul>
      )}
      {data && data.profileErrors.length > 0 && (
        <div className="text-xs text-rose-400 mt-2">
          {data.profileErrors.map(({ file, error: problem }) => (
            <p key={file}>{t('integrations.profileError', { file, error: problem })}</p>
          ))}
        </div>
      )}
      <p className="text-xs text-muted mt-3">{t('integrations.otherManufacturers')}</p>
      <p className="text-xs text-muted mt-1">{t('integrations.ownProfiles')}</p>
    </Card>
  );
}
