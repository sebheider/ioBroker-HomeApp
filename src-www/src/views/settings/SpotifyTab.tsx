/** Settings tab "Spotify": app registration, login, the device (amplifier) and the mini player of the overview. */
import { useEffect, useState } from 'react';
import { ExternalLink, Link2, LogOut, RotateCw } from 'lucide-react';
import { api, spotifyLoginUrl, spotifyRedirectUri } from '../../lib/api';
import { useStore } from '../../lib/store';
import type { SpotifyDevice } from '../../lib/types';
import { Toggle } from '../../components/ui';
import { Card, CopyUrl, Field, NumInput, Switch, dimUnless, sectionSetter, type TabProps } from './shared';
import { t } from '../../lib/i18n';

/** Tab "Spotify": connect the account, choose the amplifier and set up the mini-player of the overview. */
export function SpotifyTab({ draft, setDraft }: TabProps) {
  const sp = draft.spotify;
  const set = sectionSetter(draft, setDraft, 'spotify');
  const saved = useStore((s) => s.config?.spotify);
  const status = useStore((s) => s.status?.spotify);
  const toast = useStore((s) => s.toast);
  const [devices, setDevices] = useState<SpotifyDevice[] | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const live = Boolean(status?.enabled && status.connected);
  // the live configuration knows about a login / logout right away, the draft only after reloading
  const connected = saved?.connected ?? sp.connected;
  const account = saved?.account ?? sp.account;
  const loadDevices = () => {
    setDevicesError(null);
    api
      .spotifyDevices()
      .then(setDevices)
      .catch((e: Error) => setDevicesError(e.message));
  };
  useEffect(() => {
    if (live) loadDevices();
  }, [live]);

  // the login uses the saved client id: unsaved changes would be lost by the redirect
  const unsaved = (saved?.clientId ?? '') !== sp.clientId || saved?.enabled !== sp.enabled;
  const canConnect = sp.enabled && Boolean(sp.clientId) && !unsaved;
  const logout = async () => {
    try {
      await api.spotifyLogout();
      toast(t('settings.spotify.spotifyAccountDisconnected'), 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <>
      <Card
        title={t('settings.spotify.spotifyAccount')}
        right={<Toggle checked={sp.enabled} onChange={(v) => set({ enabled: v })} label={t('common.spotify')} />}
      >
        {connected ? (
          <p className={`text-sm mb-3 ${status?.error ? 'text-rose-400' : 'text-emerald-400'}`}>
            {status?.error ?? (account ? t('common.connectedAsAccount', { account }) : t('common.connected'))}
          </p>
        ) : (
          sp.enabled && <p className="text-sm text-muted mb-3">{t('settings.spotify.notConnectedYet')}</p>
        )}
        {status?.demo && <p className="text-sm text-muted mb-3">{t('settings.spotify.inDemoModeASimulated')}</p>}
        <div className={dimUnless(sp.enabled)}>
          <ol className="text-sm text-muted list-decimal pl-5 space-y-1.5 mb-4">
            <li>
              {t('settings.spotify.inDemoMode')}{' '}
              <a
                className="underline hover:text-fg inline-flex items-center gap-1"
                href="https://developer.spotify.com/dashboard"
                target="_blank"
                rel="noreferrer"
              >
                {t('settings.spotify.spotifyDeveloperDashboard')} <ExternalLink size={12} />
              </a>{' '}
              {t('settings.spotify.createAnAppApi')} <b>{t('settings.spotify.webApi')}</b>
              {t('settings.spotify.andEnterThisExactAddress')}
              <CopyUrl label="" url={spotifyRedirectUri()} />
              {t('settings.spotify.spotifyRequiresHttpsWhichHomeapp')}
              {location.protocol === 'http:' && !/^(127\.0\.0\.1|\[::1\])$/.test(location.hostname) && (
                <span className="block mt-1 text-amber-400">{t('settings.spotify.thisAddressUsesHttpWhich')}</span>
              )}
            </li>
            <li>
              {t('settings.spotify.the')} <b>{t('settings.spotify.clientId')}</b> {t('settings.spotify.belowAndSaveAClient')}
            </li>
            <li>
              {t('settings.spotify.selectConnectToSpotifyAnd')} <i>{t('settings.spotify.userManagement')}</i> {t('settings.spotify.in')}
            </li>
          </ol>
          <p className="text-xs text-muted mb-4">{t('settings.spotify.sinceFebruary2026TheApp')}</p>
          <div className="grid sm:grid-cols-[minmax(0,1fr)_auto] gap-3 items-end">
            <Field label={t('settings.spotify.clientId')}>
              <input
                className="field font-mono"
                autoComplete="off"
                spellCheck={false}
                value={sp.clientId}
                placeholder={t('settings.spotify.eG1a2b3c4d5e6f')}
                onChange={(e) => set({ clientId: e.target.value.trim() })}
              />
            </Field>
            <div className="flex gap-2">
              <button
                className="btn primary"
                disabled={!canConnect}
                title={canConnect ? undefined : unsaved ? t('settings.spotify.saveFirst') : t('settings.spotify.enterTheClientIdFirst')}
                onClick={() => {
                  window.location.href = spotifyLoginUrl();
                }}
              >
                <Link2 size={15} /> {connected ? t('settings.spotify.reconnect') : t('settings.spotify.connectToSpotify')}
              </button>
              {connected && (
                <button className="btn" onClick={logout}>
                  <LogOut size={15} /> {t('settings.spotify.disconnect')}
                </button>
              )}
            </div>
          </div>
          {unsaved && sp.enabled && sp.clientId && <p className="text-xs text-muted mt-2">{t('settings.spotify.saveFirstThenConnect')}</p>}
          <p className="text-xs text-muted mt-2">{t('settings.spotify.changingTheClientIdDisconnects')}</p>
        </div>
      </Card>

      <Card title={t('settings.spotify.deviceOverview')}>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={t('settings.spotify.deviceEGYourAmplifier')} hint={t('settings.spotify.playbackStartsOnThisDevice')}>
            <div className="flex gap-2">
              <input
                className="field"
                list="spotify-devices"
                value={sp.device}
                placeholder={t('settings.spotify.eGLivingRoomAv')}
                onChange={(e) => set({ device: e.target.value })}
              />
              <button
                className="btn btn-icon"
                onClick={loadDevices}
                disabled={!live}
                aria-label={t('settings.spotify.findDevices')}
                title={t('settings.spotify.findDevices')}
              >
                <RotateCw size={15} />
              </button>
            </div>
            <datalist id="spotify-devices">
              {(devices ?? []).map((d) => (
                <option key={d.id} value={d.name} />
              ))}
            </datalist>
            {devices && devices.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {devices.map((d) => (
                  <button
                    key={d.id}
                    className={`chip !text-xs ${d.name === sp.device ? 'on' : ''}`}
                    onClick={() => set({ device: d.name })}
                  >
                    {d.name}
                    {d.active ? t('settings.spotify.active') : ''}
                  </button>
                ))}
              </div>
            )}
            {devicesError && <p className="text-xs text-rose-400 mt-1">{devicesError}</p>}
          </Field>
          <Field label={t('common.pollingIntervalSeconds')} hint={t('settings.spotify.howOftenToReadPlayback')}>
            <NumInput value={sp.pollSeconds} onChange={(v) => set({ pollSeconds: v ?? 3 })} />
          </Field>
        </div>
        <div className="mt-3">
          <Switch label={t('settings.spotify.showTheMiniPlayerOn')} checked={sp.dashboard} onChange={(v) => set({ dashboard: v })} />
          <div className={dimUnless(sp.dashboard)}>
            <Switch label={t('settings.spotify.showOnlyWhenPlayingOn')} checked={sp.onlyDevice} onChange={(v) => set({ onlyDevice: v })} />
            <Field
              label={t('settings.spotify.keepShowingAfterPausingMinutes')}
              hint={t('settings.spotify.thisLetsYouResumeMusic')}
              className="max-w-md mt-2"
            >
              <NumInput value={sp.pauseMinutes} onChange={(v) => set({ pauseMinutes: v ?? 5 })} />
            </Field>
          </div>
        </div>
      </Card>
    </>
  );
}
