/**
 * Checks whether the ioBroker user logged in at the web adapter may write the datapoints the app controls.
 * ioBroker checks the rights of every object in addition to the group rights, so "State write" in the group
 * is not enough for datapoints owned by the administrator group. Offers the fix as a script for the
 * javascript adapter.
 */
import { useState } from 'react';
import { api, type PermissionReport } from '../../lib/api';
import { CodeBlock } from './shared';
import { t } from '../../lib/i18n';

/** "system.group.administrator" -> "administrator". */
const groupName = (id?: string) => (id ?? '').replace('system.group.', '');

/** Card with a "check now" button and the result (blocked datapoints plus two ways to fix them). */
export function WriteAccessCard() {
  const [report, setReport] = useState<PermissionReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true);
    setError(null);
    api
      .permissions()
      .then(setReport)
      .catch((e: Error) => {
        setReport(null);
        setError(e.message);
      })
      .finally(() => setBusy(false));
  };
  return (
    <div className="mt-4 rounded-2xl border border-line p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold text-sm">{t('settings.connection.checkWritePermissions')}</div>
          <p className="text-xs text-muted">{t('settings.connection.ifTheAppReportsNo')}</p>
        </div>
        <button className="btn" disabled={busy} onClick={check}>
          {busy ? t('settings.connection.checking') : t('settings.connection.checkNow')}
        </button>
      </div>
      {error && <p className="text-sm text-rose-400 mt-3">{error}</p>}
      {report && <ReportDetails report={report} />}
    </div>
  );
}

/** Result of a check for a logged-in user. */
function ReportDetails({ report }: { report: PermissionReport }) {
  const first = report.blocked[0];
  return (
    <div className="mt-3 text-sm">
      <p className="text-muted text-xs mb-2">
        {t('settings.connection.username')} <code>{report.user}</code> {t('settings.connection.inGroupS')}{' '}
        {report.groups?.length ? report.groups.map(groupName).join(', ') : t('settings.connection.none')} · {report.total}{' '}
        {t('settings.connection.controlledDatapointsChecked')}
      </p>
      {!report.groupsAllowWrite && <p className="text-rose-400">{t('settings.connection.noneOfThisUsersGroups')}</p>}
      {report.groupsAllowWrite && report.blocked.length === 0 && (
        <p className="text-emerald-300">
          {t('settings.connection.all')} {report.total} {t('settings.connection.datapointsAreWritable')}
        </p>
      )}
      {report.blocked.length > 0 && (
        <>
          <p className="text-amber-300">
            {report.blocked.length} {t('settings.connection.of')} {report.total} {t('settings.connection.datapointsAreReadOnlyFor')}{' '}
            <code>{report.user}</code> {t('settings.connection.areReadOnlyTheyBelong')} {groupName(first.owner)}{' '}
            {t('settings.connection.group')} {groupName(first.ownerGroup)} {t('settings.connection.andOnlyAllowOthersTo')}
          </p>
          <p className="text-xs text-muted mt-2 mb-1">
            <b className="text-fg">{t('settings.connection.optionARecommended')}</b> {t('settings.connection.scriptInTheIobrokerAdapter')}{' '}
            <i>{t('settings.connection.javascript')}</i> {t('settings.connection.createANewScriptAnd')}
          </p>
          <CodeBlock text={report.script} />
          <p className="text-xs text-muted mt-2">
            <b className="text-fg">{t('settings.connection.optionBSimplerButBroader')}</b> {t('settings.connection.theUser')}{' '}
            <code>{report.user}</code> {t('settings.connection.toTheGroupAsWell')} <code>{groupName(first.ownerGroup)}</code>{' '}
            {t('settings.connection.toTheUserTheyWill')}
          </p>
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer">{t('settings.connection.showAffectedDatapoints')}</summary>
            <ul className="mt-1 font-mono break-all max-h-40 overflow-auto">
              {report.blocked.map((b) => (
                <li key={b.id}>{b.id}</li>
              ))}
            </ul>
          </details>
        </>
      )}
      {report.missing && report.missing.length > 0 && (
        <p className="text-xs text-muted mt-2">
          {t('settings.connection.notFoundIncorrectId')} {report.missing.join(', ')}
        </p>
      )}
    </div>
  );
}
