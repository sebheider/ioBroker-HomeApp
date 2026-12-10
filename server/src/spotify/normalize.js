/**
 * Answers of the Web API in the form the browser uses: playback state, tracks and episodes, search results,
 * collections (albums, artists, playlists) and devices.
 *
 * Spotify sometimes sends `null` entries in lists and omits fields; everything is read leniently and text is
 * trimmed to sane lengths. The only text the server adds itself (the "Artist" subtitle) is localized.
 */
import { tr } from '../i18n/index.js';
import { finiteOrNull } from '../util/number.js';
import { trimText } from '../util/text.js';

/** Repeat modes of the Spotify Web API. */
export const REPEAT_MODES = ['off', 'context', 'track'];

/** Size (px) of the cover shown in the player and of the thumbnail in lists. */
const COVER_PX = 300;
const THUMBNAIL_PX = 64;
/** Width assumed for images without one (sorted last). */
const UNKNOWN_WIDTH = 9999;
/** Genres shown as the subtitle of an artist. */
const ARTIST_GENRES = 2;

/**
 * The objects of an array (Spotify sometimes sends `null` entries).
 *
 * @param {unknown} v
 * @returns {object[]} [] for anything that is no array
 */
export const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/**
 * Names of a list of artists, comma separated.
 *
 * @param {unknown} artists `artists` of a Spotify track
 */
const artistNames = (artists) =>
  list(artists)
    .map((a) => trimText(a.name, 100))
    .filter(Boolean)
    .join(', ');

/**
 * Url of the image closest to `want` pixels (the smallest one that is at least as wide, else the largest).
 *
 * @param {unknown} images `images` of a Spotify object
 * @param {number} want width in pixels
 * @returns {string|null}
 */
export function pickImage(images, want) {
  const usable = list(images).filter((i) => typeof i.url === 'string' && i.url);
  if (!usable.length) {
    return null;
  }
  const sorted = [...usable].sort((a, b) => (a.width ?? UNKNOWN_WIDTH) - (b.width ?? UNKNOWN_WIDTH));
  return (sorted.find((i) => (i.width ?? UNKNOWN_WIDTH) >= want) ?? sorted.at(-1)).url;
}

/**
 * Track or podcast episode in the form the browser uses.
 *
 * @param {unknown} item `item` of the playback state, a search hit, a queue entry …
 * @returns {object|null} null for anything without a URI
 */
export function normalizeItem(item) {
  if (!item || typeof item !== 'object' || !item.uri) {
    return null;
  }
  const episode = item.type === 'episode';
  const images = episode ? (item.images?.length ? item.images : item.show?.images) : item.album?.images;
  return {
    id: trimText(item.id, 100),
    uri: trimText(item.uri, 200),
    type: episode ? 'episode' : 'track',
    name: trimText(item.name, 200),
    artists: episode ? trimText(item.show?.name || item.show?.publisher, 200) : artistNames(item.artists),
    album: episode ? '' : trimText(item.album?.name, 200),
    albumUri: !episode && item.album?.uri ? trimText(item.album.uri, 200) : null,
    image: pickImage(images, COVER_PX),
    imageSmall: pickImage(images, THUMBNAIL_PX),
    duration: finiteOrNull(item.duration_ms) ?? 0,
  };
}

/** Every playback control allowed (nothing is playing, or the demo player). */
export const ALL_ALLOWED = { next: true, previous: true, seek: true, shuffle: true, repeat: true };

/**
 * The playing device in the form the browser uses.
 *
 * @param {Record<string, unknown>} dev `device` of the playback state
 */
const readDevice = (dev) => ({
  id: dev.id ? trimText(dev.id, 100) : null,
  name: trimText(dev.name, 100),
  type: trimText(dev.type, 40),
  volume: finiteOrNull(dev.volume_percent),
  supportsVolume: dev.supports_volume !== false,
});

/**
 * Which controls the current playback allows (from `actions.disallows`).
 *
 * @param {Record<string, boolean>} [disallows] `actions.disallows` of the playback state
 */
const allowedControls = (disallows = {}) => ({
  next: !disallows.skipping_next,
  previous: !disallows.skipping_prev,
  seek: !disallows.seeking,
  shuffle: !disallows.toggling_shuffle,
  repeat: !disallows.toggling_repeat_context && !disallows.toggling_repeat_track,
});

/** Playback state while nothing is active. */
const IDLE_PLAYBACK = Object.freeze({
  active: false,
  playing: false,
  device: null,
  track: null,
  progress: 0,
  shuffle: false,
  repeat: 'off',
  context: null,
});

/**
 * Playback state from GET /me/player.
 *
 * @param {unknown} p answer (null / empty = nothing active)
 */
export function normalizePlayback(p) {
  if (!p || typeof p !== 'object') {
    return { ...IDLE_PLAYBACK, can: { ...ALL_ALLOWED } };
  }
  const dev = p.device && typeof p.device === 'object' ? p.device : null;
  return {
    active: Boolean(dev),
    playing: Boolean(p.is_playing),
    device: dev ? readDevice(dev) : null,
    track: normalizeItem(p.item),
    progress: finiteOrNull(p.progress_ms) ?? 0,
    shuffle: Boolean(p.shuffle_state),
    repeat: REPEAT_MODES.includes(p.repeat_state) ? p.repeat_state : 'off',
    context: p.context?.uri ? { uri: trimText(p.context.uri, 200), type: trimText(p.context.type, 20) } : null,
    can: allowedControls(p.actions?.disallows),
  };
}

/**
 * Album, artist or playlist as a playable collection.
 *
 * @param {'album'|'artist'|'playlist'} kind
 * @param {object} o Spotify object
 * @param {string|import('../i18n/index.js').I18nText} subtitle artists, genres or owner
 * @param {number|null} [total] number of tracks
 */
export function collection(kind, o, subtitle, total = null) {
  return {
    id: trimText(o.id, 100),
    uri: trimText(o.uri, 200),
    kind,
    name: trimText(o.name, 200),
    subtitle: typeof subtitle === 'string' ? trimText(subtitle, 200) : subtitle,
    image: pickImage(o.images, COVER_PX),
    total,
  };
}

/**
 * Subtitle of an artist: up to two genres, otherwise "Artist".
 *
 * @param {Record<string, unknown>} artist Spotify artist object
 */
function artistSubtitle(artist) {
  const genres = Array.isArray(artist.genres) ? artist.genres.filter((g) => typeof g === 'string') : [];
  return genres.slice(0, ARTIST_GENRES).join(', ') || tr('spotify.artist');
}

/**
 * Playlist as a collection with its owner and number of tracks (`items` since February 2026, before `tracks`).
 *
 * @param {object} p Spotify playlist object
 */
export const playlistCollection = (p) =>
  collection('playlist', p, p.owner?.display_name ?? '', finiteOrNull(p.items?.total ?? p.tracks?.total));

/**
 * Search result from GET /search.
 *
 * @param {unknown} r answer
 * @returns {{tracks: object[], albums: object[], artists: object[], playlists: object[]}}
 */
export function normalizeSearch(r) {
  const items = (k) => list(r?.[k]?.items).filter((x) => x.uri);
  return {
    tracks: items('tracks').map(normalizeItem).filter(Boolean),
    albums: items('albums').map((a) =>
      collection(
        'album',
        a,
        list(a.artists)
          .map((x) => x.name)
          .filter(Boolean)
          .join(', '),
      ),
    ),
    artists: items('artists').map((a) => collection('artist', a, artistSubtitle(a))),
    playlists: items('playlists').map(playlistCollection),
  };
}

/**
 * Devices from GET /me/player/devices (devices without an id cannot be addressed and are left out).
 *
 * @param {unknown} r answer
 */
export function normalizeDevices(r) {
  return list(r?.devices)
    .filter((d) => d.id)
    .map((d) => ({
      id: trimText(d.id, 100),
      name: trimText(d.name, 100),
      type: trimText(d.type, 40),
      active: Boolean(d.is_active),
      restricted: Boolean(d.is_restricted),
      volume: finiteOrNull(d.volume_percent),
      supportsVolume: d.supports_volume !== false,
    }));
}

/**
 * Device with the given name (case and surrounding spaces ignored).
 *
 * @param {{name: string}[]} devices
 * @param {string} name
 * @returns {object|null}
 */
export const findDevice = (devices, name) => {
  const want = String(name || '')
    .trim()
    .toLowerCase();
  return want ? (devices.find((d) => d.name.trim().toLowerCase() === want) ?? null) : null;
};
