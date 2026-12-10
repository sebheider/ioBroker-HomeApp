/** Settings tab "Allgemein & App": app name, default language, version and installation. */
import { Download, Sparkles } from 'lucide-react';
import { useStore } from '../../lib/store';
import { VERSION } from '../../lib/version';
import { isStandalone, useInstallPrompt } from '../../lib/pwa';
import { Card, Field, sectionSetter, type TabProps } from './shared';
import { LanguageSelect } from './LanguageSelect';
import { StartSetupCard } from './Guide';
import { t } from '../../lib/i18n';

/** General app settings and installation information. */
export function GeneralTab({ draft, setDraft }: TabProps) {
  const a = draft.app;
  const set = sectionSetter(draft, setDraft, 'app');
  return (
    <>
      <Card title="settings.general.general">
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="settings.general.appName">
            <input className="field" value={a.name} placeholder={t('common.home')} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="settings.general.defaultLanguage" hint="settings.general.appliesToAllDevicesWithout">
            <LanguageSelect
              value={a.language ?? 'auto'}
              onChange={(language) => set({ language })}
              autoLabel={t('settings.general.automaticBrowserLanguage')}
            />
          </Field>
        </div>
      </Card>
      <StartSetupCard />
      <AboutCard />
    </>
  );
}

/** Version, release notes and installation as an app. */
function AboutCard() {
  const showChangelog = useStore((s) => s.showChangelog);
  const toast = useStore((s) => s.toast);
  const { available, install } = useInstallPrompt();
  const standalone = isStandalone();
  return (
    <Card title={t('settings.general.aboutTheApp')}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm">
          HomeApp{' '}
          <b>
            {t('common.version')} {VERSION}
          </b>
        </span>
        <button className="btn" onClick={() => showChangelog(true)}>
          <Sparkles size={15} /> {t('common.whatsNew')}
        </button>
        {available && (
          <button className="btn primary" onClick={async () => (await install()) && toast(t('settings.general.installingApp'), 'success')}>
            <Download size={15} /> {t('settings.general.installAsApp')}
          </button>
        )}
      </div>
      <p className="text-xs text-muted mt-3">
        {standalone
          ? t('settings.general.theAppIsInstalledAnd')
          : window.isSecureContext
            ? t('settings.general.androidInTheChromeMenu')
            : t('settings.general.noteThePageCanOnly')}
      </p>
    </Card>
  );
}
