/**
 * "Data from ioBroker: adapter navimow.0" – shows under a device, a page or a settings block which ioBroker
 * adapter instance provides the datapoints, so it is visible that the app takes the data from ioBroker and
 * which adapter has to run for it (see lib/integrations.ts).
 */
import { Database } from 'lucide-react';
import { t } from '../lib/i18n';
import { adapterInstancesOf } from '../lib/integrations';
import { useStore } from '../lib/store';

/**
 * Note naming the adapter instances of the given datapoints; renders nothing for datapoints of the app itself.
 * @param ids datapoint ids, e.g. `Object.values(device.states)`
 */
export function DataSourceNote({ ids, className = '' }: { ids: Iterable<unknown>; className?: string }) {
  const demo = useStore((s) => Boolean(s.status?.demo));
  const instances = adapterInstancesOf(ids);
  if (!instances.length) return null;
  return (
    <p className={`text-xs text-muted flex items-center gap-1.5 ${className}`}>
      <Database size={12} className="shrink-0" />
      {demo ? t('integrations.sourceDemo') : t('integrations.sourceAdapters', { adapters: instances.join(', ') })}
    </p>
  );
}
