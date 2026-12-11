/**
 * The web components the installed ioBroker adapters bring (`common.webComponents` of their instances, see
 * `@iobroker/web-components`).
 *
 * The server lists the instances (`/api/webcomponents`); the manifests and modules are files of the adapters,
 * which web serves below `/adapter/<name>/` – next to the app, which runs at `/homeapp/`. Most modules import
 * the React shared by all hosts from `/lib/esm/react-19.js`, which web serves as well (web 9.2 and newer).
 *
 * The catalog is loaded once per page and on request again (the add dialog of the start page); the URLs carry
 * the adapter version, so an updated adapter brings its new files instead of the cached ones. A module that was
 * imported stays defined until the page is reloaded (custom elements can not be redefined).
 */
import { useEffect, useState } from 'react';
import {
  getText,
  getWebComponentSources,
  importWebComponent,
  loadWebComponents,
  resolveManifestUrl,
  type LoadedWebComponent,
} from '@iobroker/web-components';
import { api } from '../api';
import { hostLanguage } from './socket';

export type { LoadedWebComponent };

/** The components and the ids of all instances (for settings of the type `instance`). */
export interface WebComponentCatalog {
  components: LoadedWebComponent[];
  allInstances: string[];
}

/**
 * `url` with the adapter version as query, so a new version of the adapter is not served from the cache.
 *
 * @param url absolute URL of a manifest or module
 * @param version adapter version
 */
export function versioned(url: string, version: string): string {
  if (!version) return url;
  const u = new URL(url);
  u.searchParams.set('v', version);
  return u.href;
}

let loading: Promise<WebComponentCatalog> | null = null;

/**
 * Loads the catalog (once; `refresh` loads it again). A failed load is forgotten, so the next call tries again.
 *
 * @param refresh load again even if it was loaded before
 */
export function loadCatalog(refresh = false): Promise<WebComponentCatalog> {
  if (!loading || refresh) {
    loading = (async () => {
      const { instances, allInstances } = await api.webComponents();
      const sources = getWebComponentSources(instances, document.baseURI).map((s) => ({ ...s, url: versioned(s.url, s.version) }));
      const components = await loadWebComponents(sources, { log: console });
      return { components, allInstances };
    })();
    loading.catch(() => (loading = null));
  }
  return loading;
}

/** The catalog for a React component: `null` while it loads; `error` if it could not be loaded. */
export function useWebComponentCatalog(refresh = false): { catalog: WebComponentCatalog | null; error: string } {
  const [state, setState] = useState<{ catalog: WebComponentCatalog | null; error: string }>({ catalog: null, error: '' });
  useEffect(() => {
    let active = true;
    loadCatalog(refresh).then(
      (catalog) => active && setState({ catalog, error: '' }),
      (err: unknown) => active && setState({ catalog: null, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      active = false;
    };
  }, [refresh]);
  return state;
}

/**
 * Imports the module of a component (once), with the adapter version in its URL.
 *
 * @param component the loaded component
 */
export function defineComponent(component: LoadedWebComponent): Promise<void> {
  return importWebComponent(component, {
    importer: (url) => import(/* @vite-ignore */ versioned(url, component.version)),
  });
}

/** Name of a component in the app language. */
export const componentName = (component: LoadedWebComponent) =>
  getText(component.manifest.name, hostLanguage() as never) || component.manifest.tag;

/** Description of a component in the app language ('' for none). */
export const componentDescription = (component: LoadedWebComponent) =>
  component.manifest.description ? getText(component.manifest.description, hostLanguage() as never) : '';

/** Absolute URL of the picture of a component, or '' for none. */
export const componentIcon = (component: LoadedWebComponent) =>
  component.manifest.icon ? resolveManifestUrl(component.manifest.icon, component.url) : '';
