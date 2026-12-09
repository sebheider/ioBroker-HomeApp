/**
 * Integrations: where the data of the app comes from.
 *
 * HomeApp takes all device data from ioBroker – a lawn mower, a PV system, a heat pump or a weather station
 * only appears once an ioBroker adapter provides its datapoints. For some adapters the automatic discovery
 * knows where they keep their datapoints (integration profiles on the server, see
 * server/src/integrations); everything else is assigned by hand. This module lets the UI show that
 * relation: which adapter feeds a device ({@link adapterInstancesOf}) and the state of the adapter of a known
 * integration ({@link adapterState}; the list itself is loaded by the help card, views/settings/IntegrationsCard).
 */
import type { IntegrationStatus } from './api';

/** Generic areas of the integrations with the catalog key of their name, in display order. */
export const INTEGRATION_AREAS: Record<string, string> = {
  mower: 'integrations.areaMower',
  pv: 'integrations.areaPv',
  heatpump: 'integrations.areaHeatpump',
  climate: 'integrations.areaClimate',
  weatherStation: 'integrations.areaWeatherStation',
  lights: 'integrations.areaLights',
  heating: 'integrations.areaHeating',
  blinds: 'integrations.areaBlinds',
  switches: 'integrations.areaSwitches',
  sensors: 'integrations.areaSensors',
};

/** Ids of the app's own datapoints (wall display sensors) – they come from no ioBroker adapter. */
const LOCAL_PREFIX = 'homeapp.kiosk.';

/**
 * The ioBroker adapter instances (`navimow.0`, `e3dc-rscp.0` …) the given datapoints belong to, in order of
 * appearance. The instance is the first two segments of an id.
 * @param ids datapoint ids, e.g. the `states` of a device
 */
export function adapterInstancesOf(ids: Iterable<unknown>): string[] {
  const instances = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || !id || id.startsWith(LOCAL_PREFIX)) continue;
    const [adapter, instance] = id.split('.');
    if (adapter && instance !== undefined && /^\d+$/.test(instance)) instances.add(`${adapter}.${instance}`);
  }
  return [...instances];
}

/** State of an integration's adapter, derived from its instances. */
export type AdapterState = 'running' | 'stopped' | 'missing' | 'unknown';

/** Whether the adapter of an integration runs, is installed but stopped, or missing; `unknown` in demo mode. */
export function adapterState(item: Pick<IntegrationStatus, 'instances'>): AdapterState {
  if (!item.instances) return 'unknown';
  if (!item.instances.length) return 'missing';
  return item.instances.some((instance) => instance.alive) ? 'running' : 'stopped';
}
