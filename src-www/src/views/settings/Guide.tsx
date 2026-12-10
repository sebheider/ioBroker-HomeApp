/**
 * Explanations of the configuration, built from lib/setupGuide.ts:
 *   - GuideBox: purpose, kind, data source, prerequisites and what builds on one settings area (settings page
 *     and assistant),
 *   - SourceOverviewCard: which functions need an ioBroker adapter and which HomeApp runs by itself (help),
 *   - SetupOrderCard: the recommended order of a first setup (help),
 *   - StartSetupCard: (re)starting the setup assistant (Settings → General & app).
 * Every text is a catalog key (`guide.*`, `setup.*`).
 */
import { Cable, Check, Circle, CircleDashed, Database, Lightbulb, Wand2 } from 'lucide-react';
import { useStore } from '../../lib/store';
import { t } from '../../lib/i18n';
import type { AppConfig } from '../../lib/types';
import {
  AREA_GUIDE,
  AREA_LABELS,
  KIND_INFO,
  SETUP_STEPS,
  SOURCE_INFO,
  areaConfigured,
  dependentsOf,
  type DataSource,
  type SettingsArea,
} from '../../lib/setupGuide';
import { Card } from './shared';
import { KnownAdapters } from './IntegrationsCard';

/** Coloured label of a data source ("ioBroker adapter needed", "Directly in the app" …). */
export function SourceChip({ source }: { source: DataSource }) {
  const info = SOURCE_INFO[source];
  return (
    <span className="chip on !cursor-default !py-0.5 !px-2 !text-xs" style={{ ['--tone' as string]: info.color }}>
      {source === 'adapter' || source === 'mixed' ? <Database size={12} aria-hidden /> : <Cable size={12} aria-hidden />}
      {t(info.label)}
    </span>
  );
}

/** Names of areas as chips with their set-up state; buttons that open the area when `onOpen` is given. */
function AreaChips({ areas, draft, onOpen }: { areas: SettingsArea[]; draft: AppConfig; onOpen?: (area: SettingsArea) => void }) {
  const status = useStore((s) => s.status);
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {areas.map((area) => {
        const done = areaConfigured(area, draft, status);
        const state = done === true ? t('guide.state.done') : done === false ? t('guide.state.open') : undefined;
        const content = (
          <>
            {done === true && <Check size={12} className="text-emerald-400" aria-hidden />}
            {done === false && <CircleDashed size={12} className="text-amber-300" aria-hidden />}
            {t(AREA_LABELS[area])}
            {state && <span className="sr-only"> ({state})</span>}
          </>
        );
        const className = 'chip !py-0.5 !px-2 !text-xs !gap-1';
        return onOpen ? (
          <button key={area} type="button" className={className} title={state} onClick={() => onOpen(area)}>
            {content}
          </button>
        ) : (
          <span key={area} className={`${className} !cursor-default`} title={state}>
            {content}
          </span>
        );
      })}
    </span>
  );
}

/**
 * What a settings area is for, of which kind it is, what has to be set up before (with its state) and what
 * builds on it. `onOpen` makes the named areas links (settings page).
 */
export function GuideBox({ area, draft, onOpen }: { area: SettingsArea; draft: AppConfig; onOpen?: (area: SettingsArea) => void }) {
  const status = useStore((s) => s.status);
  const guide = AREA_GUIDE[area];
  const kind = KIND_INFO[guide.kind];
  const dependents = dependentsOf(area);
  const missing = guide.requires.some((required) => areaConfigured(required, draft, status) === false);
  return (
    <div className="rounded-2xl border border-line p-3 text-sm" role="note" aria-label={t('guide.boxLabel')}>
      <div className="flex items-start gap-2">
        <Lightbulb size={16} className="mt-0.5 shrink-0 text-amber-300" aria-hidden />
        <p>{t(guide.purpose)}</p>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs items-baseline mt-2">
        <dt className="text-muted">{t('guide.kindLabel')}</dt>
        <dd>
          <span className="chip on !cursor-default !py-0.5 !px-2 !text-xs" style={{ ['--tone' as string]: kind.color }}>
            {t(kind.label)}
          </span>{' '}
          <span className="text-muted">{t(kind.hint)}</span>
        </dd>
        <dt className="text-muted">{t('guide.sourceLabel')}</dt>
        <dd>
          <SourceChip source={guide.source} /> <span className="text-muted">{t(guide.sourceText ?? SOURCE_INFO[guide.source].text)}</span>
          {guide.adapters && <KnownAdapters areas={guide.adapters} className="mt-1.5" />}
        </dd>
        <dt className="text-muted">{t('guide.requires')}</dt>
        <dd>{guide.requires.length ? <AreaChips areas={guide.requires} draft={draft} onOpen={onOpen} /> : t('guide.nothing')}</dd>
        {guide.uses.length > 0 && (
          <>
            <dt className="text-muted">{t('guide.uses')}</dt>
            <dd>
              <AreaChips areas={guide.uses} draft={draft} onOpen={onOpen} />
            </dd>
          </>
        )}
        {dependents.length > 0 && (
          <>
            <dt className="text-muted">{t('guide.dependents')}</dt>
            <dd>
              <AreaChips areas={dependents} draft={draft} onOpen={onOpen} />
            </dd>
          </>
        )}
      </dl>
      {missing && <p className="text-xs text-amber-300 mt-2">{t('guide.requiresMissing')}</p>}
    </div>
  );
}

/** Data sources in the order of the overview; app settings are left out (they have no external data). */
const OVERVIEW_SOURCES: DataSource[] = ['adapter', 'mixed', 'native'];

/**
 * Help: which functions take their data from ioBroker adapters (and stay empty without them) and which ones
 * HomeApp runs by itself – every area with what exactly it needs; areas open on click.
 */
export function SourceOverviewCard({ onOpen }: { onOpen?: (area: SettingsArea) => void }) {
  const areas = Object.keys(AREA_GUIDE) as SettingsArea[];
  return (
    <Card title="guide.sourcesTitle">
      <p className="text-sm mb-3">{t('guide.sourcesIntro')}</p>
      <div className="space-y-4">
        {OVERVIEW_SOURCES.map((source) => (
          <section key={source}>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <SourceChip source={source} />
              <span className="text-xs text-muted">{t(SOURCE_INFO[source].text)}</span>
            </div>
            <ul className="space-y-1.5">
              {areas
                .filter((area) => AREA_GUIDE[area].source === source)
                .map((area) => (
                  <li key={area} className="text-sm">
                    {onOpen ? (
                      <button type="button" className="font-medium hover:underline text-left" onClick={() => onOpen(area)}>
                        {t(AREA_LABELS[area])}
                      </button>
                    ) : (
                      <span className="font-medium">{t(AREA_LABELS[area])}</span>
                    )}
                    <span className="text-muted"> – {t(AREA_GUIDE[area].sourceText ?? SOURCE_INFO[source].text)}</span>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="text-xs text-muted mt-4">{t('guide.sourcesAdaptersBelow')}</p>
    </Card>
  );
}

/** Button that starts the setup assistant. */
export function StartSetupButton({ primary = false }: { primary?: boolean }) {
  const setView = useStore((s) => s.setView);
  return (
    <button type="button" className={`btn ${primary ? 'primary' : ''}`} onClick={() => setView('setup')}>
      <Wand2 size={15} /> {t('setup.start')}
    </button>
  );
}

/** The recommended order of a first setup, each step with what happens in it; areas open on click. */
export function SetupOrderCard({ draft, onOpen }: { draft: AppConfig; onOpen?: (area: SettingsArea) => void }) {
  const status = useStore((s) => s.status);
  const steps = SETUP_STEPS.filter((step) => step.id !== 'systems' && step.id !== 'finish');
  return (
    <Card title="guide.orderTitle" right={<StartSetupButton primary />}>
      <p className="text-sm text-muted mb-3">{t('guide.orderIntro')}</p>
      <ol className="space-y-2.5">
        {steps.map((step, i) => {
          const target = step.area ?? step.opens;
          const done = target ? areaConfigured(target, draft, status) : null;
          return (
            <li key={step.id} className="flex gap-3">
              <span className="grid place-items-center w-6 h-6 shrink-0 rounded-full border border-line text-xs tabular-nums" aria-hidden>
                {i + 1}
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {target && onOpen ? (
                    <button type="button" className="hover:underline text-left" onClick={() => onOpen(target)}>
                      {t(step.title)}
                    </button>
                  ) : (
                    t(step.title)
                  )}
                  {done === true && <Check size={14} className="text-emerald-400" aria-label={t('guide.state.done')} />}
                  {done === false && <CircleDashed size={14} className="text-amber-300" aria-label={t('guide.state.open')} />}
                  {done === null && step.system && <Circle size={10} className="text-muted" aria-hidden />}
                  {step.system && <span className="chip !cursor-default !py-0 !px-2 !text-[0.65rem]">{t('guide.optional')}</span>}
                </div>
                <p className="text-xs text-muted">{t(step.intro)}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** Settings → General & app: what the assistant does and the button to run it again. */
export function StartSetupCard() {
  return (
    <Card title="setup.title" right={<StartSetupButton />}>
      <p className="text-sm text-muted">{t('setup.restartText')}</p>
    </Card>
  );
}
