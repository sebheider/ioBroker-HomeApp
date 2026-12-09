import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebSocketTickets } from '../src/app/live.js';

test('WebSocket tickets are single-use and reject missing or malformed tickets', () => {
  const tickets = createWebSocketTickets();
  const ticket = tickets.issue();
  const url = `/homeapp/ws?token=${ticket}`;

  assert.equal(tickets.consume(url), true);
  assert.equal(tickets.consume(url), false);
  assert.equal(tickets.consume('/homeapp/ws'), false);
  assert.equal(tickets.consume('/homeapp/ws?token=unknown'), false);
  tickets.clear();
});

test('live push shares the HTTP server with a WebSocket server that upgrades every path (like ioBroker.web)', async (t) => {
  const { createServer } = await import('node:http');
  const { WebSocketServer, WebSocket } = await import('ws');
  const { createLivePush, attachLivePush } = await import('../src/app/live.js');
  const server = createServer();
  // web's own socket server: no path filter, so it takes every upgrade
  const greedy = new WebSocketServer({ server });
  greedy.on('connection', (ws) => ws.send('web'));
  const live = createLivePush();
  const detach = attachLivePush(server, live, {
    authorized: () => true,
    statusPayload: () => ({ ok: true }),
    onRadarWatch: () => {},
    path: '/homeapp/ws',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    greedy.close();
    server.close();
  });
  const firstMessage = (url) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once('message', (data) => {
        ws.close();
        resolve(String(data));
      });
      ws.once('error', reject);
    });
  const base = `ws://127.0.0.1:${server.address().port}`;

  assert.deepEqual(JSON.parse(await firstMessage(`${base}/homeapp/ws?token=x`)), { t: 'status', status: { ok: true } });
  assert.equal(await firstMessage(`${base}/`), 'web');

  detach();
  assert.equal(await firstMessage(`${base}/homeapp/ws`), 'web');
});
