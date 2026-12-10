/**
 * Module packages: a ZIP archive (or a single module.json) is read with limits against oversized or
 * hostile archives, its files are checked and its manifest validated. Every problem is an ExtensionError
 * whose localized text tells the admin what is wrong with the package.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fail } from './fields.js';
import { MANIFEST_FILE, validateManifest } from './manifest.js';
import { extOf, safePath } from './paths.js';

const MB = 1024 * 1024;
/** Largest package that may be uploaded. */
export const MAX_PACKAGE_BYTES = 5 * MB;
const MAX_FILES = 200;
const MAX_UNPACKED_BYTES = 20 * MB;

/** File types a package may contain; they are served with exactly this content type. */
export const ASSET_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/* ZIP structures (APPNOTE.TXT): signatures, fixed header sizes and flags. */
const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const EOCD_SIZE = 22;
/** The end record may be followed by a comment of up to 64 KiB. */
const MAX_COMMENT = 0xffff;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;

const isZip = (buf) => buf.length >= 4 && buf.readUInt32LE(0) === LOCAL_HEADER;

/**
 * Offset of the end of central directory record, or -1.
 *
 * @param {Buffer} buf archive
 * @returns {number} offset of the record, -1 if there is none
 */
function findEndRecord(buf) {
  for (let i = buf.length - EOCD_SIZE; i >= Math.max(0, buf.length - EOCD_SIZE - MAX_COMMENT); i--) {
    if (buf.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
      return i;
    }
  }
  return -1;
}

/**
 * Metadata of macOS and hidden files are not part of a module ("." and ".." are refused by safePath).
 *
 * @param {string} name file name inside the archive
 * @returns {boolean} true if the file is skipped
 */
const isIgnored = (name) => name.startsWith('__MACOSX/') || name.split('/').some((s) => s.startsWith('.') && s !== '.' && s !== '..');

/** Throws: the archive is damaged. */
const broken = () => fail('extensions.zipBroken');

/**
 * The content of one entry, checked against its size and checksum.
 *
 * @param {Buffer} buf archive
 * @param {{rel: string, method: number, crc: number, csize: number, usize: number, local: number}} entry
 */
function entryContent(buf, { rel, method, crc, csize, usize, local }) {
  if (local + LOCAL_HEADER_SIZE > buf.length || buf.readUInt32LE(local) !== LOCAL_HEADER) {
    broken();
  }
  const start = local + LOCAL_HEADER_SIZE + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  if (start + csize > buf.length) {
    broken();
  }
  const data = buf.subarray(start, start + csize);
  let content;
  if (method === METHOD_STORED) {
    content = Buffer.from(data);
  } else if (method === METHOD_DEFLATED) {
    try {
      content = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, usize) });
    } catch {
      broken();
    }
  } else {
    fail('extensions.compressionUnsupported', { file: rel });
  }
  if (content.length !== usize || (typeof zlib.crc32 === 'function' && zlib.crc32(content) >>> 0 !== crc)) {
    broken();
  }
  return content;
}

/**
 * Minimal ZIP reader (stored and deflated entries) with limits against oversized or hostile archives.
 * Folder entries, macOS metadata and hidden files are skipped.
 *
 * @param {Buffer} buf
 * @param {{maxFiles?: number, maxBytes?: number}} [limits] most files, most unpacked bytes
 * @returns {Map<string, Buffer>} relative path -> content
 * @throws {import('./fields.js').ExtensionError} for damaged, encrypted, ZIP64 or oversized archives and
 *   unsafe file names
 */
export function unzip(buf, { maxFiles = MAX_FILES, maxBytes = MAX_UNPACKED_BYTES } = {}) {
  const eocd = findEndRecord(buf);
  if (eocd < 0) {
    broken();
  }
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) {
    fail('extensions.zip64Unsupported');
  }
  if (count > maxFiles * 2) {
    fail('extensions.tooManyFiles', { max: maxFiles });
  }
  const files = new Map();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + CENTRAL_HEADER_SIZE > buf.length || buf.readUInt32LE(p) !== CENTRAL_HEADER) {
      broken();
    }
    const flags = buf.readUInt16LE(p + 8);
    const nameLength = buf.readUInt16LE(p + 28);
    const entry = {
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      csize: buf.readUInt32LE(p + 20),
      usize: buf.readUInt32LE(p + 24),
      local: buf.readUInt32LE(p + 42),
    };
    const rawName = buf.subarray(p + CENTRAL_HEADER_SIZE, p + CENTRAL_HEADER_SIZE + nameLength);
    p += CENTRAL_HEADER_SIZE + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const name = rawName.toString(flags & FLAG_UTF8 ? 'utf8' : 'latin1').replace(/\\/g, '/');
    if (name.endsWith('/') || isIgnored(name)) {
      continue;
    }
    if (flags & FLAG_ENCRYPTED) {
      fail('extensions.zipEncrypted');
    }
    const rel = safePath(name);
    if (!rel) {
      fail('extensions.fileNameInvalid', { file: name });
    }
    if (files.has(rel)) {
      fail('extensions.fileDuplicate', { file: rel });
    }
    if (files.size >= maxFiles) {
      fail('extensions.tooManyFiles', { max: maxFiles });
    }
    total += entry.usize;
    if (total > maxBytes) {
      fail('extensions.unpackedTooLarge', { max: Math.round(maxBytes / MB) });
    }
    files.set(rel, entryContent(buf, { ...entry, rel }));
  }
  return files;
}

/**
 * A package zipped together with its folder ("pool/module.json") is used as if zipped from inside.
 *
 * @param {Map<string, Buffer>} files relative path -> content
 * @returns {Map<string, Buffer>} the files relative to the module folder
 */
function stripFolder(files) {
  if (files.has(MANIFEST_FILE)) {
    return files;
  }
  const firsts = new Set([...files.keys()].map((f) => f.split('/')[0]));
  if (firsts.size !== 1) {
    return files;
  }
  const [top] = firsts;
  if (!files.has(`${top}/${MANIFEST_FILE}`)) {
    return files;
  }
  return new Map([...files].map(([k, v]) => [k.slice(top.length + 1), v]));
}

/**
 * The parsed module.json of a package (a byte order mark is ignored).
 *
 * @param {Buffer} raw content of module.json
 * @param {boolean} zipped whether the package was a ZIP archive (selects the error text)
 * @returns {unknown} the parsed JSON
 */
function parseManifest(raw, zipped) {
  try {
    return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    // a single file that is no JSON is most likely something else entirely
    return zipped ? fail('extensions.manifestInvalidJson', { error: err.message }) : fail('extensions.notZipOrManifest');
  }
}

/**
 * Files and manifest of a package: a ZIP archive or a single module.json (modules made of cards only).
 *
 * @param {Buffer} buffer uploaded package
 * @returns {{manifest: object, files: Map<string, Buffer>}}
 * @throws {import('./fields.js').ExtensionError} describing the first problem found
 */
export function readPackage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    fail('extensions.fileEmpty');
  }
  if (buffer.length > MAX_PACKAGE_BYTES) {
    fail('extensions.packageTooLarge', { max: MAX_PACKAGE_BYTES / MB });
  }
  const zipped = isZip(buffer);
  const files = zipped ? stripFolder(unzip(buffer)) : new Map([[MANIFEST_FILE, buffer]]);
  const raw = files.get(MANIFEST_FILE);
  if (!raw) {
    fail('extensions.manifestMissingInPackage');
  }
  const json = parseManifest(raw, zipped);
  for (const f of files.keys()) {
    if (!ASSET_TYPES[extOf(f)]) {
      fail('extensions.fileTypeNotAllowed', { file: f, allowed: Object.keys(ASSET_TYPES).join(' ') });
    }
  }
  return { manifest: validateManifest(json, new Set(files.keys())), files };
}

/**
 * All files below a folder as relative paths with forward slashes.
 *
 * @param {string} dir
 * @param {string} [prefix] path of `dir` inside the package
 * @returns {string[]}
 */
export function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      out.push(...listFiles(path.join(dir, e.name), rel));
    } else if (e.isFile()) {
      out.push(rel);
    }
  }
  return out;
}
