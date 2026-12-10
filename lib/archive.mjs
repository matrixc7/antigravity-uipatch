import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { ASAR_TARGET, ENV_VAR, PatchError, countOccurrences, sha256 } from './flags.mjs';

const align4 = (n) => (n + 3) & ~3;

// ---------------------------------------------------------------------------
// 1. Dependency-free IEEE 802.3 CRC32 & Embedded ZIP Extractor (node:zlib)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function crc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CDH_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;

function assertSafeZipName(name) {
  if (!name || name.includes('\0') || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
    throw new PatchError(`unsafe ZIP entry path rejected: ${JSON.stringify(name)}`, 3);
  }
}

export function assertEmptyOrAbsentDir(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  if (!fs.statSync(dirPath).isDirectory()) {
    throw new PatchError(`refusing to extract into non-directory: ${dirPath}`, 3);
  }
  if (fs.readdirSync(dirPath).length > 0) {
    throw new PatchError(`refusing to extract into non-empty directory: ${dirPath}`, 3);
  }
}

function parseCentralDirectory(zipBuf, eocd) {
  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  const cdSize = zipBuf.readUInt32LE(eocd + 12);
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize !== eocd) {
    throw new PatchError('invalid ZIP archive: Central Directory bounds mismatch', 3);
  }
  const entries = [];
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > eocd || zipBuf.readUInt32LE(ptr) !== ZIP_CDH_SIG) {
      throw new PatchError(`invalid ZIP Central Directory entry ${i}`, 3);
    }
    const method = zipBuf.readUInt16LE(ptr + 10);
    const expectedCrc = zipBuf.readUInt32LE(ptr + 16);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);
    const next = ptr + 46 + nameLen + extraLen + commentLen;
    if (next > eocd) {
      throw new PatchError(`invalid ZIP Central Directory entry ${i} overruns EOCD`, 3);
    }
    const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    assertSafeZipName(name);
    entries.push({ name, isDir: name.endsWith('/'), method, crc32: expectedCrc, compSize, uncompSize, localHeaderOffset });
    ptr = next;
  }
  return entries;
}

export function listZipEntries(zipBuf) {
  const minPos = Math.max(0, zipBuf.length - 22 - 65535);
  for (let i = zipBuf.length - 22; i >= minPos; i -= 1) {
    if (zipBuf.readUInt32LE(i) === ZIP_EOCD_SIG && i + 22 + zipBuf.readUInt16LE(i + 20) === zipBuf.length) {
      return parseCentralDirectory(zipBuf, i);
    }
  }
  throw new PatchError('invalid ZIP archive: End of Central Directory (EOCD) not found', 3);
}

export function readZipEntry(zipBuf, entry) {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > zipBuf.length || zipBuf.readUInt32LE(lh) !== ZIP_LFH_SIG) {
    throw new PatchError(`invalid ZIP local header for ${entry.name}`, 3);
  }
  const dataStart = lh + 30 + zipBuf.readUInt16LE(lh + 26) + zipBuf.readUInt16LE(lh + 28);
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > zipBuf.length) {
    throw new PatchError(`truncated ZIP payload for ${entry.name}`, 3);
  }
  const raw = zipBuf.subarray(dataStart, dataEnd);
  let out;
  if (entry.method === 0) {
    out = Buffer.from(raw);
  } else if (entry.method === 8) {
    try {
      out = zlib.inflateRawSync(raw);
    } catch (exc) {
      throw new PatchError(`ZIP entry ${entry.name} failed to inflate: ${exc.message}`, 3);
    }
  } else {
    throw new PatchError(`unsupported ZIP compression method ${entry.method} in ${entry.name}`, 3);
  }
  if (out.length !== entry.uncompSize) {
    throw new PatchError(`ZIP size mismatch for ${entry.name}: expected ${entry.uncompSize}, got ${out.length}`, 3);
  }
  const actualCrc = crc32(out);
  if (actualCrc !== entry.crc32) {
    throw new PatchError(
      `ZIP CRC32 mismatch for ${entry.name}: expected 0x${entry.crc32.toString(16)}, got 0x${actualCrc.toString(16)}`,
      3
    );
  }
  return out;
}

export function extractZipToDir(zipBuf, destDir) {
  const root = path.resolve(destDir);
  assertEmptyOrAbsentDir(root);
  const entries = listZipEntries(zipBuf);
  fs.mkdirSync(root, { recursive: true });
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const outPath = path.resolve(root, entry.name);
    if (outPath !== root && !outPath.startsWith(root + path.sep)) {
      throw new PatchError(`ZIP entry escapes destination root: ${entry.name}`, 3);
    }
    if (entry.isDir) {
      fs.mkdirSync(outPath, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const content = readZipEntry(zipBuf, entry);
    fs.writeFileSync(outPath, content);
    files += 1;
    bytes += content.length;
  }
  return { entries: entries.length, files, bytes };
}

/**
 * Scan `language_server` backwards for the embedded Web UI ZIP bundle
 * containing both `index.html` and `main.js` (skipping Go's `tzdata` ZIP).
 */
export function findWebBundleZip(binBuf) {
  for (let i = binBuf.length - 22; i >= 0; i -= 1) {
    if (binBuf.readUInt32LE(i) !== ZIP_EOCD_SIG) continue;
    const end = i + 22 + binBuf.readUInt16LE(i + 20);
    if (end > binBuf.length) continue;
    const start = i - binBuf.readUInt32LE(i + 12) - binBuf.readUInt32LE(i + 16);
    if (start < 0 || binBuf.readUInt32LE(start) !== ZIP_LFH_SIG) continue;
    try {
      const slice = binBuf.subarray(start, end);
      const entries = parseCentralDirectory(slice, i - start);
      const names = new Set(entries.map((e) => e.name));
      if (names.has('index.html') && names.has('main.js')) {
        return { zip: slice, offset: start, size: slice.length, entries };
      }
    } catch {
      // Non-UI or incidental EOCD candidate; continue scanning backwards.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 2. Dependency-free ASAR Reader & Append-Only Repacker
// ---------------------------------------------------------------------------

/**
 * Parse an Electron ASAR archive buffer.
 *
 * Layout:
 *   [0..3]   uint32LE = 4
 *   [4..7]   uint32LE = dataOffset - 8
 *   [8..11]  uint32LE = dataOffset - 12
 *   [12..15] uint32LE = jsonLen
 *   [16..]   UTF-8 JSON header, zero-padded to 4-byte boundary (`dataOffset`)
 *   [dataOffset..] concatenated file payloads
 */
export function readAsar(buf) {
  if (buf.length < 16 || buf.readUInt32LE(0) !== 4) {
    throw new PatchError('invalid ASAR archive header', 3);
  }
  const jsonLen = buf.readUInt32LE(12);
  const dataOffset = 8 + buf.readUInt32LE(4);
  if (16 + jsonLen > dataOffset || dataOffset > buf.length) {
    throw new PatchError('corrupt ASAR header bounds', 3);
  }
  // Both inner size fields must agree with the derived data offset.
  const innerSizes = [buf.readUInt32LE(4) + 8, buf.readUInt32LE(8) + 12];
  if (innerSizes.some((n) => n !== dataOffset)) {
    throw new PatchError('corrupt ASAR Pickle header: inconsistent size fields', 3);
  }
  const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'));
  return { buf, header, dataOffset, jsonLen };
}

/** An ASAR `link` node points at another entry instead of carrying payload bytes. */
export function isLinkNode(node) {
  return typeof node?.link === 'string';
}

export function nodeAt(header, relPath) {
  let node = header;
  for (const part of relPath.split('/')) {
    node = node?.files?.[part];
    if (!node) return null;
  }
  return node;
}

function assertSafeEntryRange(node, label) {
  const offset = Number(node.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PatchError(`invalid ASAR entry offset for ${label}: ${JSON.stringify(node.offset)}`, 3);
  }
  if (!Number.isSafeInteger(node.size) || node.size < 0) {
    throw new PatchError(`invalid ASAR entry size for ${label}: ${JSON.stringify(node.size)}`, 3);
  }
  return { offset, size: node.size };
}

export function readEntry(asar, relPath) {
  const node = nodeAt(asar.header, relPath);
  if (!node) throw new PatchError(`ASAR entry not found: ${relPath}`, 3);
  if (node.files) throw new PatchError(`ASAR entry is a directory: ${relPath}`, 3);
  if (isLinkNode(node)) throw new PatchError(`ASAR entry is a link: ${relPath}`, 3);
  if (node.unpacked) throw new PatchError(`ASAR entry is unpacked: ${relPath}`, 3);
  const { offset, size } = assertSafeEntryRange(node, relPath);
  const start = asar.dataOffset + offset;
  const end = start + size;
  if (end > asar.buf.length) throw new PatchError(`ASAR entry out of bounds: ${relPath}`, 3);
  return asar.buf.subarray(start, end);
}

export function asarEntryText(asar, relPath) {
  return readEntry(asar, relPath).toString('utf8');
}

function walkAsarFiles(node, parts, out) {
  if (node.files) {
    for (const [name, child] of Object.entries(node.files)) {
      walkAsarFiles(child, [...parts, name], out);
    }
    return;
  }
  out.push({ node, key: parts.join('/') });
}

/**
 * Repack an ASAR archive using an append-only strategy:
 * - Untouched entries retain their exact original offsets and deduplicated layout.
 * - Unpacked entries never gain an `offset` field.
 * - Replaced entries are appended at the end of the original data region with
 *   freshly computed SHA256 block integrity metadata.
 * - With an empty `replacements` map, output is guaranteed bit-for-bit identical
 *   to the input archive.
 */
export function repack(asar, replacements = new Map()) {
  // No replacements -> the archive is already correct; return it untouched.
  // This also guarantees byte-identical output for any valid input shape
  // (including link nodes and trailing unreferenced bytes).
  if (replacements.size === 0) return asar.buf;

  const headerClone = structuredClone(asar.header);
  const entries = [];
  walkAsarFiles(headerClone, [], entries);

  let dataEnd = 0;
  for (const { node, key } of entries) {
    if (node.unpacked || isLinkNode(node)) continue;
    const { offset, size } = assertSafeEntryRange(node, key);
    dataEnd = Math.max(dataEnd, offset + size);
  }

  const appended = [];
  let appendAt = dataEnd;

  for (const { node, key } of entries) {
    if (node.unpacked || isLinkNode(node)) continue;
    if (!replacements.has(key)) continue;

    const data = Buffer.from(replacements.get(key));
    node.offset = String(appendAt);
    node.size = data.length;
    appendAt += data.length;
    appended.push(data);

    if (node.integrity) {
      const blockSize = node.integrity.blockSize || 4194304;
      const blocks = [];
      for (let i = 0; i < data.length; i += blockSize) {
        blocks.push(sha256(data.subarray(i, i + blockSize)));
      }
      node.integrity = { algorithm: 'SHA256', hash: sha256(data), blockSize, blocks };
    }
  }

  const json = Buffer.from(JSON.stringify(headerClone), 'utf8');
  const jsonLen = json.length;
  const dataOffset = align4(16 + jsonLen);

  const head = Buffer.alloc(dataOffset);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(dataOffset - 8, 4);
  head.writeUInt32LE(dataOffset - 12, 8);
  head.writeUInt32LE(jsonLen, 12);
  json.copy(head, 16);

  const origData = asar.buf.subarray(asar.dataOffset, asar.dataOffset + dataEnd);
  return Buffer.concat([head, origData, ...appended], dataOffset + appendAt);
}

export const ASAR_HOOK_ANCHOR = "            '--enable_sidecars',\n        ];";

export function buildAsarHookSnippet(envVar = ENV_VAR) {
  return (
    "            '--enable_sidecars',\n" +
    '        ];\n' +
    `        // [antigravity-uipatch] Only when ${envVar} is set, so an\n` +
    '        // unpatched launch behaves exactly like stock.\n' +
    `        if (process.env.${envVar}) {\n` +
    '            args.push(`--web_bundle_path=${process.env.' + envVar + '}`);\n' +
    '        }'
  );
}

export function patchAsarBuffer(buf, envVar = ENV_VAR) {
  const asar = readAsar(buf);
  const src = asarEntryText(asar, ASAR_TARGET);

  if (src.includes(envVar)) {
    return { buf, changed: false };
  }
  const occurrences = countOccurrences(src, ASAR_HOOK_ANCHOR);
  if (occurrences !== 1) {
    throw new PatchError(
      `ASAR hook anchor mismatch in ${ASAR_TARGET}: expected 1 occurrence, found ${occurrences}`,
      3
    );
  }
  const next = src.replace(ASAR_HOOK_ANCHOR, buildAsarHookSnippet(envVar));
  const out = repack(asar, new Map([[ASAR_TARGET, Buffer.from(next, 'utf8')]]));
  return { buf: out, changed: true };
}

/**
 * Content-level pairing check: verifies that `backupBuf` is unhooked and that
 * applying our ASAR hook to `backupBuf` reproduces `currentBuf` byte-for-byte
 * (or `currentBuf` already equals `backupBuf`).
 */
export function pairsWith(backupBuf, currentBuf) {
  try {
    const bakAsar = readAsar(backupBuf);
    if (asarEntryText(bakAsar, ASAR_TARGET).includes(ENV_VAR)) {
      return false;
    }
    const curDigest = sha256(currentBuf);
    if (sha256(backupBuf) === curDigest) {
      return true;
    }
    const { buf: repatched } = patchAsarBuffer(backupBuf);
    return sha256(repatched) === curDigest;
  } catch {
    return false;
  }
}

