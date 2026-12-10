/**
 * Simulated Spotify Connect player of the demo mode with an invented catalogue.
 *
 * {@link DemoSpotifySource} offers the source interface of the SpotifyService (`read`, `devices`, `search`,
 * `playlists`, `queue`, `recent`, `command`, `close`) and keeps a playing position, a queue and a history,
 * so every control of the player page works. Titles, artists, playlists and device names are sample data;
 * the covers are drawn by {@link demoCoverSvg} (served by routes/spotify.js).
 */
import { tr } from '../i18n/index.js';
import { SEARCH_LIMIT, SpotifyError, spotifyMessage } from './api.js';
import { ALL_ALLOWED } from './normalize.js';

// Cover URLs are relative on purpose: the frontend always runs at the app's base path (hash routing), so they
// resolve below the mount prefix inside ioBroker (/homeapp/api/...) as well as at the root (development server).
const DEMO_COVER = (n) => `api/spotify/demo-cover/${n}`;
/** Cover numbers of the playlists (the tracks use 0 … 9). */
const PLAYLIST_COVER_OFFSET = 10;
/** Different covers drawn in total. */
const COVER_COUNT = 20;

/**
 * URI part of a name (`Lumen Drive` -> `LumenDrive`).
 *
 * @param {string} name album or artist name
 */
const slug = (name) => name.replace(/\W/g, '');
const albumUri = (album) => `spotify:album:demo${slug(album)}`;
const artistUri = (artist) => `spotify:artist:demo${slug(artist)}`;

/** Simulated catalogue (invented titles): name, artist, album, duration (ms). */
const DEMO_TRACKS = [
  ['Neon Horizon', 'Lumen Drive', 'Night Circuits', 214000],
  ['Glass Rivers', 'Aurora Lane', 'Northern Lights', 236000],
  ['Kaffee am Fenster', 'Die Morgenstunden', 'Sonntag', 198000],
  ['Midnight Tram', 'Lumen Drive', 'Night Circuits', 251000],
  ['Paper Planes Over Berlin', 'Echo Atlas', 'Cities', 223000],
  ['Slow Tide', 'Aurora Lane', 'Northern Lights', 268000],
  ['Wolkenreise', 'Die Morgenstunden', 'Sonntag', 205000],
  ['Golden Static', 'Echo Atlas', 'Cities', 189000],
  ['Velvet Engine', 'Lumen Drive', 'Night Circuits', 242000],
  ['Herbstlicht', 'Fjord & Feuer', 'Jahreszeiten', 231000],
].map(([name, artist, album, duration], i) => ({
  id: `demo${i}`,
  uri: `spotify:track:demo${i}`,
  type: 'track',
  name,
  artists: artist,
  album,
  albumUri: albumUri(album),
  image: DEMO_COVER(i),
  imageSmall: DEMO_COVER(i),
  duration,
}));

/** Demo playlists with the indexes of their tracks. */
const DEMO_PLAYLISTS = [
  { name: 'Abendlicht', tracks: [1, 5, 9, 2, 6] },
  { name: 'Fokus am Schreibtisch', tracks: [0, 3, 8, 4, 7] },
  { name: 'Sonntagsfrühstück', tracks: [2, 6, 9, 1] },
  { name: 'Party im Wohnzimmer', tracks: [4, 7, 0, 8, 3] },
].map((p, i) => ({
  id: `demo-pl${i}`,
  uri: `spotify:playlist:demopl${i}`,
  kind: 'playlist',
  name: p.name,
  subtitle: 'Demo',
  image: DEMO_COVER(PLAYLIST_COVER_OFFSET + i),
  total: p.tracks.length,
  tracks: p.tracks,
}));

/** Simulated Spotify Connect devices; their names are rendered in the language of each browser. */
const DEMO_DEVICES = [
  { id: 'demo-amp', name: tr('spotify.demoDeviceAmplifier'), type: 'AVR', supportsVolume: true },
  { id: 'demo-kitchen', name: tr('spotify.demoDeviceKitchen'), type: 'Speaker', supportsVolume: true },
  { id: 'demo-phone', name: 'Smartphone', type: 'Smartphone', supportsVolume: false },
];

/** Playback state of the start: the third track of the first playlist, 47 s in, on the amplifier. */
const START_POSITION = 2;
const START_PROGRESS_MS = 47000;
const START_VOLUME = 35;
/** "Previous" restarts the track after this much playing time, otherwise it goes back. */
const RESTART_THRESHOLD_MS = 3000;
/** A seek stops this long before the end of the track. */
const SEEK_END_MARGIN_MS = 1000;
/** Tracks kept in the history and shown in the queue. */
const HISTORY_MAX = 20;
const QUEUE_SHOWN = 8;
/** Most tracks skipped at once when catching up with the time. */
const MAX_SKIPS = 50;

/**
 * A playlist without its track indexes (the form the browser gets).
 *
 * @param {object} playlist demo playlist
 * @param {number[]} playlist.tracks indexes of its tracks in the demo catalogue (dropped)
 */
const publicPlaylist = ({ tracks: _tracks, ...playlist }) => playlist;

/**
 * Square cover of the demo catalogue: a colour gradient with the initials of the title.
 *
 * @param {unknown} n cover number (tracks 0 … 9, playlists 10 …); anything else is mapped into the range
 * @returns {string} SVG
 */
export function demoCoverSvg(n) {
  const i = Math.abs(Math.trunc(Number(n))) % COVER_COUNT || 0;
  const name = i < PLAYLIST_COVER_OFFSET ? DEMO_TRACKS[i].name : DEMO_PLAYLISTS[(i - PLAYLIST_COVER_OFFSET) % DEMO_PLAYLISTS.length].name;
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
    .replace(/[<&>]/g, '');
  const h = (i * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},70%,55%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360},65%,22%)"/></linearGradient></defs>
<rect width="300" height="300" fill="url(#g)"/>
<circle cx="230" cy="70" r="90" fill="rgba(255,255,255,.08)"/><circle cx="60" cy="250" r="70" fill="rgba(0,0,0,.15)"/>
<text x="24" y="270" fill="#fff" font-family="Arial, sans-serif" font-weight="700" font-size="88" opacity=".9">${initials}</text>
</svg>`;
}

/** Simulated Spotify Connect player for the demo mode: plays the demo catalogue, all controls work. */
export class DemoSpotifySource {
  /** @param {number} [now] start of the simulation */
  constructor(now = Date.now()) {
    /** Indexes of the tracks of the current context, `pos` the one playing. */
    this.order = DEMO_TRACKS.map((_, i) => i);
    this.pos = START_POSITION;
    this.playing = true;
    /** Position at `since` (ms). */
    this.position = START_PROGRESS_MS;
    this.since = now;
    this.volume = START_VOLUME;
    this.shuffle = false;
    this.repeat = 'off';
    this.deviceId = DEMO_DEVICES[0].id;
    this.context = { uri: DEMO_PLAYLISTS[0].uri, type: 'playlist' };
    this.history = [];
  }

  /** The track that is currently loaded. */
  current() {
    return DEMO_TRACKS[this.order[this.pos]];
  }

  /**
   * Playback position at `now` (ms).
   *
   * @param {number} now current time (ms)
   */
  progress(now) {
    return this.playing ? this.position + (now - this.since) : this.position;
  }

  /**
   * Moves on to the next track(s) once the current one has ended (repeating a track restarts it).
   *
   * @param {number} now current time (ms)
   */
  advance(now) {
    for (let skips = 0; skips < MAX_SKIPS && this.progress(now) >= this.current().duration; skips++) {
      const over = this.progress(now) - this.current().duration;
      if (this.repeat !== 'track') {
        this.step(1);
      }
      this.position = 0;
      this.since = now - over;
    }
  }

  /**
   * Skips one track forward (1) or back (-1); with shuffle to a random one.
   *
   * @param {1|-1} dir direction
   */
  step(dir) {
    this.history.unshift(this.current());
    this.history = this.history.slice(0, HISTORY_MAX);
    const n = this.order.length;
    this.pos = this.shuffle ? Math.floor(Math.random() * n) : (this.pos + dir + n) % n;
  }

  /**
   * Continues from the position of `now` (e.g. after a pause or a device change).
   *
   * @param {number} at playback position to continue from (ms)
   * @param {number} now current time (ms)
   */
  resumeAt(at, now) {
    this.position = at;
    this.since = now;
  }

  /**
   * Playback state at `now` (shape of normalizePlayback).
   *
   * @param {number} [now] current time (ms), default: now
   */
  async read(now = Date.now()) {
    this.advance(now);
    const dev = DEMO_DEVICES.find((d) => d.id === this.deviceId);
    return {
      active: true,
      playing: this.playing,
      device: {
        id: dev.id,
        name: dev.name,
        type: dev.type,
        volume: dev.supportsVolume ? this.volume : null,
        supportsVolume: dev.supportsVolume,
      },
      track: { ...this.current() },
      progress: Math.round(this.progress(now)),
      shuffle: this.shuffle,
      repeat: this.repeat,
      context: this.context,
      can: { ...ALL_ALLOWED },
    };
  }

  /** Simulated Spotify Connect devices. */
  async devices() {
    return DEMO_DEVICES.map((d) => ({
      ...d,
      active: d.id === this.deviceId,
      restricted: false,
      volume: d.supportsVolume ? this.volume : null,
    }));
  }

  /**
   * Searches the demo catalogue (titles, artists and albums containing `q`).
   *
   * @param {string} q search text
   */
  async search(q) {
    const want = String(q || '').toLowerCase();
    const hit = (s) => s.toLowerCase().includes(want);
    const tracks = DEMO_TRACKS.filter((t) => hit(`${t.name} ${t.artists} ${t.album}`)).slice(0, SEARCH_LIMIT);
    const albums = uniqueBy(
      DEMO_TRACKS.filter((t) => hit(`${t.album} ${t.artists}`)),
      (t) => t.album,
      (t) => ({ id: t.albumUri, uri: t.albumUri, kind: 'album', name: t.album, subtitle: t.artists, image: t.image, total: null }),
    );
    const artists = uniqueBy(
      DEMO_TRACKS.filter((t) => hit(t.artists)),
      (t) => t.artists,
      (t) => ({
        id: t.artists,
        uri: artistUri(t.artists),
        kind: 'artist',
        name: t.artists,
        subtitle: tr('spotify.artist'),
        image: t.image,
        total: null,
      }),
    );
    const playlists = DEMO_PLAYLISTS.filter((p) => hit(p.name)).map(publicPlaylist);
    return { tracks: tracks.map((t) => ({ ...t })), albums, artists, playlists };
  }

  /** Demo playlists. */
  async playlists() {
    return DEMO_PLAYLISTS.map(publicPlaylist);
  }

  /** Upcoming tracks. */
  async queue() {
    const n = this.order.length;
    return Array.from({ length: Math.min(QUEUE_SHOWN, n - 1) }, (_, k) => ({ ...DEMO_TRACKS[this.order[(this.pos + k + 1) % n]] }));
  }

  /** Recently played tracks. */
  async recent() {
    return this.history.map((t) => ({ ...t }));
  }

  /**
   * Plays a context: playlist, album or artist of the demo catalogue (unknown: everything).
   *
   * @param {string} uri Spotify URI of the context, e.g. `spotify:playlist:demopl0`
   * @param {string} [offsetUri] URI of the track to start with (default: the first one)
   */
  playContext(uri, offsetUri) {
    const playlist = DEMO_PLAYLISTS.find((p) => p.uri === uri);
    let indexes = playlist
      ? playlist.tracks
      : DEMO_TRACKS.map((t, i) => [t, i])
          .filter(([t]) => t.albumUri === uri || artistUri(t.artists) === uri)
          .map(([, i]) => i);
    if (!indexes.length) {
      indexes = DEMO_TRACKS.map((_, i) => i);
    }
    this.order = indexes;
    const start = DEMO_TRACKS.findIndex((t) => t.uri === offsetUri);
    this.pos = Math.max(0, indexes.indexOf(start));
    this.context = { uri, type: uri.split(':')[1] };
  }

  /**
   * Plays a list of tracks (unknown URIs are skipped; none known: the first track).
   *
   * @param {string[]} uris Spotify track URIs
   */
  playTracks(uris) {
    this.order = uris.map((u) => DEMO_TRACKS.findIndex((t) => t.uri === u)).filter((i) => i >= 0);
    if (!this.order.length) {
      this.order = [0];
    }
    this.pos = 0;
    this.context = null;
  }

  /**
   * Executes a sanitized command (see sanitizeCommand in commands.js).
   *
   * @param {object} c
   * @param {number} [now]
   * @throws {SpotifyError} 404 when transferring to an unknown device
   */
  async command(c, now = Date.now()) {
    this.advance(now);
    const at = this.progress(now);
    const restart = () => this.resumeAt(0, now);
    switch (c.action) {
      case 'play':
        if (c.deviceId && DEMO_DEVICES.some((d) => d.id === c.deviceId)) {
          this.deviceId = c.deviceId;
        }
        if (c.uris) {
          this.playTracks(c.uris);
          restart();
        } else if (c.contextUri) {
          this.playContext(c.contextUri, c.offsetUri);
          restart();
        } else {
          this.resumeAt(at, now);
        }
        this.playing = true;
        break;
      case 'pause':
        this.resumeAt(at, now);
        this.playing = false;
        break;
      case 'next':
        this.step(1);
        restart();
        break;
      case 'previous':
        if (at <= RESTART_THRESHOLD_MS) {
          this.step(-1);
        }
        restart();
        break;
      case 'seek':
        this.resumeAt(Math.min(c.position, this.current().duration - SEEK_END_MARGIN_MS), now);
        break;
      case 'volume':
        this.volume = c.volume;
        break;
      case 'shuffle':
        this.shuffle = c.state;
        break;
      case 'repeat':
        this.repeat = c.state;
        break;
      case 'transfer':
        if (!DEMO_DEVICES.some((d) => d.id === c.deviceId)) {
          throw new SpotifyError(404, spotifyMessage(404, null));
        }
        this.deviceId = c.deviceId;
        this.resumeAt(at, now);
        this.playing = c.play || this.playing;
        break;
      case 'queue':
        this.order.splice(
          this.pos + 1,
          0,
          Math.max(
            0,
            DEMO_TRACKS.findIndex((t) => t.uri === c.uri),
          ),
        );
        break;
    }
    return null;
  }

  /** Nothing to release (part of the source interface). */
  close() {}
}

/**
 * One entry per key, in the order of first appearance (built from the last item with that key).
 *
 * @param {object[]} items items to deduplicate
 * @param {(item: object) => string} keyOf key of an item
 * @param {(item: object) => object} toEntry entry built from an item
 */
function uniqueBy(items, keyOf, toEntry) {
  return [...new Map(items.map((item) => [keyOf(item), toEntry(item)])).values()];
}
