/**
 * The socket of the page for the web components: the host socket (hostSocket.ts) on the push channel
 * (store/connection.ts) and the routes `/api/wc/…` (lib/api.ts). Created on first use, shared by all components.
 */
import { api } from '../api';
import { addLiveListener, sendLive } from '../store/connection';
import { createHostSocket, type HostSocket } from './hostSocket';

export { hostLanguage } from './hostSocket';

let shared: HostSocket | null = null;

/** The socket of the page. */
export const hostSocket = () =>
  (shared ??= createHostSocket({
    listen: addLiveListener,
    send: sendLive,
    calls: {
      getState: async (id) => (await api.wcGetState(id)).state,
      setState: (id, state) => api.wcSetState(id, state),
      getObject: async (id) => (await api.wcGetObject(id)).object,
      objectView: async (type, start, end) => (await api.wcObjectView(type, start, end)).objects,
      history: async (id, options) => (await api.wcHistory(id, options)).result,
      sendTo: async (instance, command, data) => (await api.wcSendTo(instance, command, data)).result,
    },
  }));
