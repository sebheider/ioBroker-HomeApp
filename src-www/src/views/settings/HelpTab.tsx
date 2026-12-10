/**
 * Settings tab "Hilfe": short user guide with the recommended setup order (and the setup assistant), the data sources (which ioBroker adapters the app
 * takes its data from, see IntegrationsCard), tips and troubleshooting.
 */
import { BookOpen, Bug, ExternalLink } from 'lucide-react';
import { VERSION } from '../../lib/version';
import { t, useLocale } from '../../lib/i18n';
import { Card, type TabProps } from './shared';
import { SetupOrderCard, SourceOverviewCard } from './Guide';
import { IntegrationsCard } from './IntegrationsCard';

const REPO = 'https://github.com/sebheider/ioBroker.homeapp';

/** Questions and answers of the troubleshooting list (catalog keys). */
const FAQ: { q: string; a: string }[] = [
  { q: 'settings.help.theAppOnlyShowsSample', a: 'settings.help.underSettingsConnectionsAccessChoose' },
  { q: 'settings.help.whichAdaptersDoINeed', a: 'settings.help.homeappTakesAllDataFromIobroker' },
  { q: 'settings.help.valuesDoNotUpdateOr', a: 'settings.help.devicesAreSwitchedWithThe' },
  { q: 'settings.help.aDeviceIsMissing', a: 'settings.help.underSettingsDevicesStartThe' },
  { q: 'settings.help.whereCanIFindError', a: 'settings.help.homeappRunsInTheProcess' },
  { q: 'settings.help.howDoIChangeThe', a: 'settings.help.chooseTheLanguageOfThis' },
  { q: 'settings.help.howDoIInstallHomeapp', a: 'settings.help.openTheAppOverHttps' },
  { q: 'settings.help.areMySettingsBackedUp', a: 'settings.help.settingsHistoryAndModulesAre' },
];

/** Built-in help: first steps, data sources, where to find which setting and answers to common problems. */
export function HelpTab({ draft, openTab }: TabProps) {
  // the guide exists in German and English
  const guide = useLocale() === 'de' ? 'docs/de/README.md' : 'docs/en/README.md';
  return (
    <>
      <SetupOrderCard draft={draft} onOpen={openTab} />
      <SourceOverviewCard onOpen={openTab} />
      <p className="text-xs text-muted -mt-2 mb-4 px-1">{t('settings.help.changesApplyToAllDevices')}</p>

      <IntegrationsCard />

      <Card title={t('settings.help.tips')}>
        <ul className="list-disc pl-5 space-y-2 text-sm">
          <li>{t('settings.help.useTheFindASetting')}</li>
          <li>
            {t('settings.help.featuresSuchAsCamerasWeather')} <b>{t('common.modules')}</b> {t('settings.help.toDisableThem')}
          </li>
          <li>
            {t('settings.help.forAWallTabletConfigure')} <b>{t('common.displayControls')}</b>
            {t('settings.help.findPresenceAndLightSensors')} <b>{t('common.kioskSensors')}</b>.
          </li>
          <li>{t('settings.help.toAccessTheAppRemotely')}</li>
        </ul>
      </Card>

      <Card title={t('settings.help.frequentlyAskedQuestions')}>
        <div className="space-y-2">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="rounded-lg border border-white/10 px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">{t(q)}</summary>
              <p className="text-sm text-muted mt-2">{t(a)}</p>
            </details>
          ))}
        </div>
      </Card>

      <Card title={t('settings.help.moreHelp')}>
        <div className="flex flex-wrap gap-2">
          <a className="btn" href={`${REPO}/blob/main/${guide}`} target="_blank" rel="noreferrer">
            <BookOpen size={15} /> {t('settings.help.guide')}
          </a>
          <a className="btn" href={`${REPO}/blob/main/docs/MODULES.md`} target="_blank" rel="noreferrer">
            <ExternalLink size={15} /> {t('settings.help.customModules')}
          </a>
          <a className="btn" href={`${REPO}/issues`} target="_blank" rel="noreferrer">
            <Bug size={15} /> {t('settings.help.reportAProblem')}
          </a>
        </div>
        <p className="text-xs text-muted mt-3">
          {t('settings.help.homeappVersion')} {VERSION}
        </p>
      </Card>
    </>
  );
}
