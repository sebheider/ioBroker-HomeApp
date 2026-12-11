/**
 * The `socket` HomeApp gives the web components of ioBroker adapters (`WebComponentSocket` of
 * `@iobroker/web-components`), without its connections (they are passed in, see socket.ts).
 *
 * The page has no connection to ioBroker of its own: single calls go to the routes `/api/wc/…` of the server,
 * subscriptions over the push channel (`{t: 'wc', op, ids}`, answered with `wcStates` / `wcObject`). The server
 * runs everything with the rights of the logged-in user (server/src/webcomponents/bridge.js).
 *
 * One socket is shared by all components on the page. It keeps the subscriptions per pattern and callback and
 * subscribes a pattern at the server once; when the push channel opens again (reconnect), it subscribes all of
 * them again, and the server sends the current values of the subscribed states.
 */
import { getLocale } from '../i18n.ts';
import type { LiveBridgeMessage, LiveListener } from '../store/connection';

/** A state as ioBroker gives it. */
export interface IobState {
  val: unknown;
  ack: boolean;
  ts: number;
  lc?: number;
  from?: string;
  q?: number;
}
/** An object as ioBroker gives it (only `_id` matters here). */
export type IobObject = { _id: string } & Record<string, unknown>;

export type StateHandler = (id: string, state: IobState | null | undefined) => void;
export type ObjectHandler = (id: string, obj: IobObject | null | undefined) => void;

/** The languages of ioBroker; the app language is passed on if it is one of them. */
const IOB_LANGUAGES = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/** The socket as a web component uses it. */
export interface HostSocket {
  readonly systemLang: string;
  subscribeState(id: string | string[], cb: StateHandler): Promise<void>;
  unsubscribeState(id: string | string[], cb?: StateHandler): void;
  getState(id: string): Promise<IobState | null | undefined>;
  setState(id: string, val: unknown, ack?: boolean): Promise<void>;
  getObject(id: string): Promise<IobObject | null | undefined>;
  subscribeObject(id: string | string[], cb: ObjectHandler): Promise<void>;
  unsubscribeObject(id: string | string[], cb?: ObjectHandler): Promise<void>;
  getHistory(id: string, options: object): Promise<unknown>;
  getObjectViewSystem(type: string, start?: string, end?: string): Promise<Record<string, IobObject>>;
  sendTo<T = unknown>(instance: string, command: string, data?: unknown): Promise<T>;
}

/** The language for the components: the app language if ioBroker knows it, else English. */
export const hostLanguage = () => {
  const locale = getLocale().toLowerCase();
  return IOB_LANGUAGES.includes(locale) ? locale : IOB_LANGUAGES.includes(locale.slice(0, 2)) ? locale.slice(0, 2) : 'en';
};

/**
 * Turns an ioBroker pattern (`*` matches anything) into a test for ids.
 *
 * @param pattern e.g. `ping.0.*`
 */
export function patternTest(pattern: string): (id: string) => boolean {
  if (!pattern.includes('*')) return (id) => id === pattern;
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return (id) => re.test(id);
}

const list = (id: string | string[]) => (Array.isArray(id) ? id : [id]).filter((x) => typeof x === 'string' && x);

/** Callbacks per pattern; tells the server about the first and the last callback of a pattern. */
class Subscriptions<H extends (...args: never[]) => void> {
  readonly handlers = new Map<string, { matches: (id: string) => boolean; callbacks: Set<H> }>();
  private readonly subscribeOp: string;
  private readonly unsubscribeOp: string;
  private readonly send: (msg: object) => boolean;
  constructor(subscribeOp: string, unsubscribeOp: string, send: (msg: object) => boolean) {
    this.subscribeOp = subscribeOp;
    this.unsubscribeOp = unsubscribeOp;
    this.send = send;
  }

  add(ids: string[], cb: H) {
    const fresh: string[] = [];
    for (const id of ids) {
      let entry = this.handlers.get(id);
      if (!entry) {
        entry = { matches: patternTest(id), callbacks: new Set() };
        this.handlers.set(id, entry);
        fresh.push(id);
      }
      entry.callbacks.add(cb);
    }
    if (fresh.length) this.send({ t: 'wc', op: this.subscribeOp, ids: fresh });
  }

  remove(ids: string[], cb?: H) {
    const gone: string[] = [];
    for (const id of ids) {
      const entry = this.handlers.get(id);
      if (!entry) continue;
      if (cb) entry.callbacks.delete(cb);
      else entry.callbacks.clear();
      if (!entry.callbacks.size) {
        this.handlers.delete(id);
        gone.push(id);
      }
    }
    if (gone.length) this.send({ t: 'wc', op: this.unsubscribeOp, ids: gone });
  }

  /** Subscribes everything again (a new socket). */
  resend() {
    if (this.handlers.size) this.send({ t: 'wc', op: this.subscribeOp, ids: [...this.handlers.keys()] });
  }

  /** Calls the callbacks of the patterns that match `id`; a failing callback does not stop the others. */
  deliver(id: string, value: unknown) {
    for (const { matches, callbacks } of this.handlers.values()) {
      if (!matches(id)) continue;
      for (const cb of callbacks) {
        try {
          (cb as unknown as (id: string, value: unknown) => void)(id, value);
        } catch (err) {
          console.error(`web component: handler of ${id} failed`, err);
        }
      }
    }
  }
}

/** The single calls of the socket: the routes `/api/wc/…` of the server (see lib/api.ts). */
export interface HostCalls {
  getState: (id: string) => Promise<unknown>;
  setState: (id: string, state: { val: unknown; ack: boolean }) => Promise<unknown>;
  getObject: (id: string) => Promise<unknown>;
  objectView: (type: string, start?: string, end?: string) => Promise<Record<string, unknown>>;
  history: (id: string, options: object) => Promise<unknown>;
  sendTo: (instance: string, command: string, data: unknown) => Promise<unknown>;
}

/** What the socket needs: the push channel and the single calls. */
export interface HostConnections {
  /** Registers the listener of the push channel. */
  listen: (listener: LiveListener) => unknown;
  /** Sends over the push channel (false while it is not open; the listener sends again when it opens). */
  send: (msg: object) => boolean;
  calls: HostCalls;
}

/**
 * Builds the socket.
 *
 * @param connections the push channel and the single calls
 */
export function createHostSocket({ listen, send, calls }: HostConnections): HostSocket {
  const states = new Subscriptions<StateHandler>('sub', 'unsub', send);
  const objects = new Subscriptions<ObjectHandler>('objSub', 'objUnsub', send);
  listen({
    open: () => {
      states.resend();
      objects.resend();
    },
    message: (msg: LiveBridgeMessage) => {
      if (msg.t === 'wcStates') {
        for (const [id, state] of Object.entries(msg.states ?? {})) states.deliver(id, state);
      } else if (msg.t === 'wcObject') {
        objects.deliver(msg.id, msg.obj);
      }
    },
  });

  return {
    get systemLang() {
      return hostLanguage();
    },
    subscribeState(id, cb) {
      states.add(list(id), cb);
      return Promise.resolve();
    },
    unsubscribeState(id, cb) {
      states.remove(list(id), cb);
    },
    async getState(id) {
      // a pattern has no single value
      if (id.includes('*')) return null;
      return (await calls.getState(id)) as IobState | null;
    },
    async setState(id, val, ack) {
      const state =
        val !== null && typeof val === 'object' && !Array.isArray(val) && 'val' in val
          ? { val: (val as { val: unknown }).val, ack: (val as { ack?: boolean }).ack ?? ack ?? false }
          : { val, ack: ack ?? false };
      await calls.setState(id, state);
    },
    async getObject(id) {
      if (id.includes('*')) return null;
      return (await calls.getObject(id)) as IobObject | null;
    },
    subscribeObject(id, cb) {
      objects.add(list(id), cb);
      return Promise.resolve();
    },
    unsubscribeObject(id, cb) {
      objects.remove(list(id), cb);
      return Promise.resolve();
    },
    getHistory(id, options) {
      return calls.history(id, options);
    },
    async getObjectViewSystem(type, start, end) {
      return (await calls.objectView(type, start, end)) as Record<string, IobObject>;
    },
    async sendTo<T>(instance: string, command: string, data?: unknown) {
      return (await calls.sendTo(instance, command, data)) as T;
    },
  };
}
