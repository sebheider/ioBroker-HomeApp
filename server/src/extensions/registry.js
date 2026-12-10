/**
 * The installed external modules in the modules folder: loading, installing, removing, their files and
 * their stored settings.
 *
 * app/context.js loads the registry at start-up and hands it to the configuration store (stored settings
 * of the modules, datapoints to subscribe) and to the admin routes (routes.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { errorText } from '../i18n/index.js';
import { isObj } from '../util/object.js';
import { fail } from './fields.js';
import { MANIFEST_FILE, sanitizeExtensionSettings, validateManifest } from './manifest.js';
import { ASSET_TYPES, listFiles, readPackage } from './package.js';
import { extOf, safePath } from './paths.js';

/**
 * Unique name of a temporary folder next to the modules (`.tmp-…`, `.old-…`; skipped and cleaned by load()).
 *
 * @param {string} prefix kind of the folder (`tmp`, `old`)
 * @returns {string} the folder name
 */
const scratchName = (prefix) => `.${prefix}-${crypto.randomBytes(6).toString('hex')}`;

/**
 * Reads and validates the manifest of an installed module folder.
 *
 * @param {string} folder absolute path of the module folder
 * @param {string} name name of the folder (must equal the module id)
 * @returns {object} the clean manifest
 * @throws {import('./fields.js').ExtensionError} for a missing or invalid manifest or a folder not named like
 *   the module id
 */
function loadManifest(folder, name) {
  let json;
  try {
    json = JSON.parse(fs.readFileSync(path.join(folder, MANIFEST_FILE), 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') {
      fail('extensions.manifestMissing');
    }
    if (err instanceof SyntaxError) {
      fail('extensions.manifestInvalidJson', { error: err.message });
    }
    throw err;
  }
  const manifest = validateManifest(json, new Set(listFiles(folder)));
  if (manifest.id !== name) {
    fail('extensions.folderNameMismatch', { folder: name, id: manifest.id });
  }
  return manifest;
}

/**
 * Writes the files of a package to a new folder.
 *
 * @param {string} dir target folder (must not exist)
 * @param {Map<string, Buffer>} files relative path -> content
 */
function writeFiles(dir, files) {
  for (const [rel, content] of files) {
    const file = path.join(dir, ...rel.split('/'));
    // readPackage already refuses unsafe names; checked again because this path is written
    if (!file.startsWith(dir + path.sep)) {
      throw new Error(`Invalid file name in the package: ${rel}`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

/**
 * Installed external modules. `load()` reads the modules folder (also folders copied there by hand);
 * broken packages are listed with their error instead of being skipped silently.
 */
export class ExtensionRegistry {
  /**
   * Module id -> entry; `error` is the localized reason why a module is unusable (null if it is fine).
   *
   * @type {Map<string, {id: string, manifest: object|null, error: import('../i18n/index.js').I18nText|null}>}
   */
  items = new Map();

  /** @param {{dir: string}} opts `dir`: the modules folder (created if missing) */
  constructor({ dir }) {
    this.dir = dir;
  }

  /**
   * (Re)reads the modules folder; folders left over by an interrupted installation are removed.
   *
   * @returns {this}
   */
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.items.clear();
    for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory()) {
        continue;
      }
      const folder = path.join(this.dir, e.name);
      if (e.name.startsWith('.')) {
        fs.rmSync(folder, { recursive: true, force: true });
        continue;
      }
      try {
        this.items.set(e.name, { id: e.name, manifest: loadManifest(folder, e.name), error: null });
      } catch (err) {
        this.items.set(e.name, { id: e.name, manifest: null, error: errorText(err) });
      }
    }
    return this;
  }

  /** Every installed module, also broken ones (`error`), sorted by name. */
  list() {
    return [...this.items.values()].sort((a, b) => (a.manifest?.name ?? a.id).localeCompare(b.manifest?.name ?? b.id, 'de'));
  }

  /** Manifests of the modules that can be used. */
  manifests() {
    return this.list()
      .filter((i) => i.manifest)
      .map((i) => i.manifest);
  }

  /**
   * Manifest of a usable module.
   *
   * @param {string} id
   * @returns {object|null}
   */
  get(id) {
    return this.items.get(id)?.manifest ?? null;
  }

  /**
   * Installs or updates a module from a package (ZIP or module.json). The files are written to a
   * temporary folder first and swapped in, so a failed installation leaves the old version intact.
   *
   * @param {Buffer} buffer uploaded package
   * @returns {{manifest: object, previousVersion: string|null}}
   * @throws {import('./fields.js').ExtensionError} for an invalid package (file system errors are passed on)
   */
  install(buffer) {
    const { manifest, files } = readPackage(buffer);
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, scratchName('tmp'));
    const target = path.join(this.dir, manifest.id);
    // readPackage already refuses unsafe ids; checked again here because this path is written
    if (path.resolve(path.dirname(target)) !== path.resolve(this.dir)) {
      throw new Error(`Invalid module id: ${manifest.id}`);
    }
    const previousVersion = this.items.get(manifest.id)?.manifest?.version ?? null;
    try {
      writeFiles(tmp, files);
      this.swapIn(tmp, target);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    this.items.set(manifest.id, { id: manifest.id, manifest, error: null });
    return { manifest, previousVersion };
  }

  /**
   * Replaces `target` by `tmp`; the old folder is restored if the rename fails.
   *
   * @param {string} tmp temporary folder with the new files
   * @param {string} target folder of the module
   */
  swapIn(tmp, target) {
    const old = fs.existsSync(target) ? path.join(this.dir, scratchName('old')) : null;
    if (old) {
      fs.renameSync(target, old);
    }
    try {
      fs.renameSync(tmp, target);
    } catch (err) {
      if (old) {
        fs.renameSync(old, target);
      }
      throw err;
    }
    if (old) {
      fs.rmSync(old, { recursive: true, force: true });
    }
  }

  /**
   * Removes a module with all its files.
   *
   * @param {string} id
   * @returns {boolean} false if it is not installed
   */
  remove(id) {
    if (!this.items.has(id) || safePath(id) !== id || id.includes('/')) {
      return false;
    }
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    this.items.delete(id);
    return true;
  }

  /**
   * Absolute path and content type of a file of a usable module.
   *
   * @param {string} id module id
   * @param {string} rel path inside the module
   * @returns {{file: string, type: string}|null} null if it does not exist or is not allowed
   */
  asset(id, rel) {
    if (!this.get(id)) {
      return null;
    }
    const clean = safePath(rel);
    const type = clean && ASSET_TYPES[extOf(clean)];
    if (!type) {
      return null;
    }
    const base = path.join(this.dir, id);
    const file = path.join(base, ...clean.split('/'));
    if (!file.startsWith(base + path.sep)) {
      return null;
    }
    try {
      return fs.statSync(file).isFile() ? { file, type } : null;
    } catch {
      return null;
    }
  }

  /**
   * Stored state of the modules (`config.extensions`): usable modules get clean values (disabled by
   * default), the entries of broken modules are kept unchanged until they are repaired or removed.
   *
   * @param {unknown} input stored `extensions` section
   * @param {object} [previous] the section before (keeps the entries of broken modules)
   */
  sanitizeConfig(input, previous = {}) {
    const src = isObj(input) ? input : {};
    const out = {};
    for (const [id, item] of this.items) {
      if (item.manifest) {
        const e = isObj(src[id]) ? src[id] : {};
        out[id] = { enabled: e.enabled === true, settings: sanitizeExtensionSettings(item.manifest, e.settings) };
      } else if (isObj(previous[id])) {
        out[id] = previous[id];
      }
    }
    return out;
  }

  /**
   * Configuration of the usable modules only (what the app works with).
   *
   * @param {unknown} input stored `extensions` section
   * @returns {Record<string, {enabled: boolean, settings: Record<string, unknown>}>} the clean section
   */
  effectiveConfig(input) {
    return this.sanitizeConfig(input);
  }

  /**
   * Datapoints mapped by the enabled modules; they are subscribed at the source and may be written.
   *
   * @param {object} extensions `extensions` section
   * @returns {string[]}
   */
  stateIds(extensions) {
    const ids = [];
    for (const [id, e] of Object.entries(extensions || {})) {
      const manifest = this.get(id);
      if (!manifest || !e?.enabled) {
        continue;
      }
      for (const s of manifest.settings) {
        if (s.type === 'datapoint' && e.settings?.[s.key]) {
          ids.push(e.settings[s.key]);
        }
      }
    }
    return ids;
  }
}
