/**
 * Minimal MQTT 3.1.1 client (QoS 0) – just enough for the local broker of a Bambu Lab printer: CONNECT with
 * user and password, SUBSCRIBE, PUBLISH, PINGREQ keep-alive and DISCONNECT. Incoming QoS 1 messages are
 * acknowledged. It runs over TLS by default (Bambu: port 8883, self-signed certificate); a socket factory
 * can be passed for tests.
 *
 * Used by bambu/source.js, which owns reconnecting and turns errors into user-facing texts (by their
 * `code`: `ETIMEDOUT`, `ECONNRESET`, `MQTT_CONNACK` …); the messages of this module are technical English.
 *
 * Events: `connect`, `message` (topic, payload Buffer), `subscribeError`, `close` (Error|null) – `close` is
 * emitted exactly once.
 */
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import * as timers from './util/timers.js';

/** Packet types (high nibble of the fixed header). */
const CONNECT = 1;
const CONNACK = 2;
const PUBLISH = 3;
const PUBACK = 4;
const SUBSCRIBE = 8;
const SUBACK = 9;
const PINGREQ = 12;
const DISCONNECT = 14;

/** Protocol level of MQTT 3.1.1. */
const PROTOCOL_LEVEL = 4;
/** CONNECT flags. */
const CLEAN_SESSION = 0x02;
const PASSWORD_FLAG = 0x40;
const USERNAME_FLAG = 0x80;
/** Fixed header flags of SUBSCRIBE (reserved bits as required by the specification). */
const SUBSCRIBE_FLAGS = 0x02;
/** Return code of a refused subscription in SUBACK. */
const SUBACK_FAILURE = 0x80;
/** Largest packet accepted from the broker (full Bambu reports are ~20 KB). */
const MAX_PACKET = 4 * 1024 * 1024;
/** Bytes of the "remaining length" field at most. */
const MAX_LENGTH_BYTES = 4;
/** The connection counts as dead after this many keep-alive intervals without any data. */
const KEEPALIVE_TOLERANCE = 1.5;

/** Return codes of CONNACK. */
export const CONNACK_ERRORS = {
  1: 'Unacceptable protocol version',
  2: 'Client identifier rejected',
  3: 'Server unavailable',
  4: 'Bad user name or password',
  5: 'Not authorized',
};

/**
 * An Error with a Node-style `code` (and extra fields).
 *
 * @param {string} message error message (technical English)
 * @param {string} code Node-style error code, e.g. `ETIMEDOUT`
 * @param {Record<string, unknown>} [extra] additional fields copied onto the error
 */
const codedError = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/**
 * MQTT "remaining length" as variable-length integer (7 bits per byte, high bit = more bytes follow).
 *
 * @param {number} n
 * @returns {Buffer}
 */
export function encodeLength(n) {
  const out = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) {
      byte |= 0x80;
    }
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

/**
 * UTF-8 string with its 16 bit length in front.
 *
 * @param {unknown} s text (converted with `String()`)
 */
const mqttString = (s) => {
  const bytes = Buffer.from(String(s), 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(bytes.length);
  return Buffer.concat([len, bytes]);
};

/**
 * 16 bit packet identifier.
 *
 * @param {number} id packet identifier (1 – 65535)
 */
const packetId = (id) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(id);
  return b;
};

/**
 * A packet with the fixed header `type << 4 | flags` and the given body.
 *
 * @param {number} type
 * @param {number} flags
 * @param {Buffer} [body]
 */
export const packet = (type, flags, body = Buffer.alloc(0)) =>
  Buffer.concat([Buffer.from([(type << 4) | flags]), encodeLength(body.length), body]);

/**
 * Splits a byte stream into MQTT packets.
 *
 * @param {Buffer} buf received bytes
 * @returns {{packets: {type: number, flags: number, body: Buffer}[], rest: Buffer}} complete packets and the
 *   rest of the buffer (the start of an incomplete packet)
 * @throws {Error} on a malformed length or an oversized packet
 */
export function readPackets(buf) {
  const out = [];
  let pos = 0;
  while (buf.length - pos >= 2) {
    let len = 0;
    let mult = 1;
    let i = pos + 1;
    let complete = false;
    for (let n = 0; n < MAX_LENGTH_BYTES && i < buf.length; n++, i++) {
      len += (buf[i] & 0x7f) * mult;
      mult *= 128;
      if (!(buf[i] & 0x80)) {
        complete = true;
        i++;
        break;
      }
      if (n === MAX_LENGTH_BYTES - 1) {
        throw new Error('Malformed MQTT remaining length');
      }
    }
    if (!complete) {
      break;
    }
    if (len > MAX_PACKET) {
      throw new Error('MQTT packet too large');
    }
    if (buf.length < i + len) {
      break;
    }
    out.push({ type: buf[pos] >> 4, flags: buf[pos] & 0x0f, body: buf.subarray(i, i + len) });
    pos = i + len;
  }
  return { packets: out, rest: buf.subarray(pos) };
}

/**
 * Topic and payload of an incoming PUBLISH body.
 *
 * @param {number} flags fixed header flags (QoS in bits 1 – 2)
 * @param {Buffer} body
 * @returns {{topic: string, qos: number, id: number|null, payload: Buffer}} `id` only for QoS > 0
 */
export function parsePublish(flags, body) {
  const qos = (flags >> 1) & 3;
  const topicLength = body.readUInt16BE(0);
  const topic = body.toString('utf8', 2, 2 + topicLength);
  let pos = 2 + topicLength;
  let id = null;
  if (qos > 0) {
    id = body.readUInt16BE(pos);
    pos += 2;
  }
  return { topic, qos, id, payload: body.subarray(pos) };
}

/** MQTT 3.1.1 client for one connection (see the module comment). */
export class MqttClient extends EventEmitter {
  /**
   * @param {{host: string, port?: number, username?: string, password?: string, clientId?: string,
   *   tls?: boolean, rejectUnauthorized?: boolean, keepalive?: number, connectTimeout?: number,
   *   createSocket?: () => import('node:net').Socket}} opts `keepalive` in seconds; `createSocket`
   *   replaces the (TLS) connection, e.g. in tests
   */
  constructor(opts) {
    super();
    this.opts = { port: 8883, tls: true, rejectUnauthorized: false, keepalive: 30, connectTimeout: 10000, ...opts };
    this.connected = false;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.lastIn = Date.now();
  }

  /**
   * Opens the connection.
   *
   * @returns {Promise<void>} resolves after a successful CONNACK; rejects on a refused login (code
   *   `MQTT_CONNACK`, `rc`), a timeout (`ETIMEDOUT`) or a socket error
   */
  connect() {
    const o = this.opts;
    return new Promise((resolve, reject) => {
      const sock = this.openSocket();
      this.sock = sock;
      sock.setNoDelay?.(true);
      const timer = timers.setTimeout(() => this.fail(codedError('Connection timed out', 'ETIMEDOUT')), o.connectTimeout);
      timers.unref(timer);
      this.pending = { resolve, reject, timer };
      sock.once(o.tls && !o.createSocket ? 'secureConnect' : 'connect', () => sock.write(this.connectPacket()));
      sock.on('data', (chunk) => this.onData(chunk));
      sock.on('error', (err) => this.fail(err));
      sock.on('close', () => this.fail(null));
    });
  }

  /** The socket to the broker: from the factory, over TLS or plain TCP. */
  openSocket() {
    const o = this.opts;
    if (o.createSocket) {
      return o.createSocket();
    }
    if (o.tls) {
      return tls.connect({ host: o.host, port: o.port, rejectUnauthorized: o.rejectUnauthorized });
    }
    return net.connect({ host: o.host, port: o.port });
  }

  /** CONNECT packet (MQTT 3.1.1, clean session) with the configured client id and credentials. */
  connectPacket() {
    const o = this.opts;
    let flags = CLEAN_SESSION;
    if (o.username) {
      flags |= USERNAME_FLAG;
    }
    if (o.password) {
      flags |= PASSWORD_FLAG;
    }
    const keepalive = Buffer.alloc(2);
    keepalive.writeUInt16BE(o.keepalive);
    const clientId = o.clientId || `homeapp-${Math.random().toString(36).slice(2, 10)}`;
    const parts = [mqttString('MQTT'), Buffer.from([PROTOCOL_LEVEL, flags]), keepalive, mqttString(clientId)];
    if (o.username) {
      parts.push(mqttString(o.username));
    }
    if (o.password) {
      parts.push(mqttString(o.password));
    }
    return packet(CONNECT, 0, Buffer.concat(parts));
  }

  /**
   * Collects incoming bytes and handles every complete packet; a malformed stream ends the connection.
   *
   * @param {Buffer} chunk bytes received from the socket
   */
  onData(chunk) {
    this.lastIn = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let packets;
    try {
      ({ packets, rest: this.buf } = readPackets(this.buf));
    } catch (err) {
      return this.fail(err);
    }
    // stop as soon as a packet closed the connection (e.g. a refused CONNACK)
    for (const p of packets) {
      if (!this.closed) {
        this.handle(p);
      }
    }
  }

  /**
   * Reacts to one packet: CONNACK finishes connect(), PUBLISH becomes a `message` event (QoS 1 is acknowledged).
   *
   * @param {object} pkt packet from {@link readPackets}
   * @param {number} pkt.type packet type (high nibble of the fixed header)
   * @param {number} pkt.flags fixed header flags (low nibble)
   * @param {Buffer} pkt.body packet body after the fixed header
   */
  handle({ type, flags, body }) {
    if (type === CONNACK) {
      this.onConnack(body[1]);
    } else if (type === PUBLISH) {
      this.onPublish(flags, body);
    } else if (type === SUBACK && body[2] === SUBACK_FAILURE) {
      this.emit('subscribeError');
    }
    // PINGRESP and everything else only count as a sign of life (lastIn)
  }

  /**
   * CONNACK with return code `rc`: 0 completes connect(), anything else ends the connection.
   *
   * @param {number} rc CONNACK return code (see {@link CONNACK_ERRORS})
   */
  onConnack(rc) {
    if (rc !== 0) {
      this.fail(codedError(CONNACK_ERRORS[rc] || `Connection refused (${rc})`, 'MQTT_CONNACK', { rc }));
      return;
    }
    this.connected = true;
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      timers.clearTimeout(pending.timer);
      pending.resolve();
    }
    this.startPing();
    this.emit('connect');
  }

  /**
   * Incoming PUBLISH: acknowledged for QoS 1, emitted as `message`; a malformed one is dropped.
   *
   * @param {number} flags fixed header flags (QoS in bits 1 – 2)
   * @param {Buffer} body packet body
   */
  onPublish(flags, body) {
    let msg;
    try {
      msg = parsePublish(flags, body);
    } catch {
      return;
    }
    if (msg.qos === 1) {
      this.write(packet(PUBACK, 0, packetId(msg.id)));
    }
    this.emit('message', msg.topic, msg.payload);
  }

  /** PINGREQ every keepalive; the connection counts as dead without any data for 1.5 × keepalive. */
  startPing() {
    const ms = this.opts.keepalive * 1000;
    this.ping = timers.setInterval(() => {
      if (Date.now() - this.lastIn > ms * KEEPALIVE_TOLERANCE) {
        this.fail(codedError('No answer from the broker (keep-alive)', 'ETIMEDOUT'));
        return;
      }
      this.write(packet(PINGREQ, 0));
    }, ms);
    timers.unref(this.ping);
  }

  /**
   * Sends raw bytes; silently dropped once the connection is closed.
   *
   * @param {Buffer} buf encoded packet
   */
  write(buf) {
    if (this.sock && !this.sock.destroyed && !this.closed) {
      this.sock.write(buf);
    }
  }

  /**
   * Subscribes to a topic with QoS 0 (a refusal is reported as `subscribeError`).
   *
   * @param {string} topic
   */
  subscribe(topic) {
    const id = this.nextId++ & 0xffff || 1;
    this.write(packet(SUBSCRIBE, SUBSCRIBE_FLAGS, Buffer.concat([packetId(id), mqttString(topic), Buffer.from([0])])));
  }

  /**
   * Publishes with QoS 0.
   *
   * @param {string} topic
   * @param {Buffer|string} payload
   * @throws {Error} code `ENOTCONN` if not connected
   */
  publish(topic, payload) {
    if (!this.connected) {
      throw codedError('Not connected to the broker', 'ENOTCONN');
    }
    this.write(packet(PUBLISH, 0, Buffer.concat([mqttString(topic), Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload))])));
  }

  /** Closes the connection (polite DISCONNECT first). */
  end() {
    if (this.closed) {
      return;
    }
    if (this.connected) {
      this.write(packet(DISCONNECT, 0));
    }
    this.fail(null);
  }

  /**
   * Closes the connection for good: stops the keep-alive, rejects a pending connect() and emits `close`
   * (with `err`, or null for a regular end). Reconnecting is up to the owner (see bambu/source.js).
   *
   * @param {Error|null} err
   */
  fail(err) {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.connected = false;
    timers.clearInterval(this.ping);
    this.sock?.destroy();
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      timers.clearTimeout(pending.timer);
      pending.reject(err || codedError('Connection closed by the broker', 'ECONNRESET'));
    }
    this.emit('close', err);
  }
}
