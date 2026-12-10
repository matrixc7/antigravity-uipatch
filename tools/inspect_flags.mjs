#!/usr/bin/env node
/**
 * Read-only experiment flag auditor for Antigravity Desktop (`language_server`).
 *
 * Extracts `main.js` purely in memory from the embedded `agy_hub_web_bundle` ZIP
 * inside `/opt/Antigravity/resources/bin/language_server` (zero temporary files,
 * zero disk modifications) and inventories every frontend experiment gate:
 *   1. `FeatureManagerV2` `customFlag` gates (literal + parameter-passed) and
 *      direct `customFlags.includes(...)` checks, mapped to gated feature keys.
 *   2. Direct `MendelExperimentProvider` & secondary Mendel readers (resolved
 *      dynamically by structural signature; 2.31 symbols shown as examples):
 *      - `Ii(provider, flag)`     : reactive boolean providers (default false upstream)
 *      - `CKc(flag)`              : `Ii` reactive boolean hook wrapper
 *      - `Hi(provider, flag)`     : synchronous boolean checks
 *      - `IT(flag)`               : secondary `getMendelFlags` boolean hook
 *      - `JT(flag, defaultInt)`   : secondary `getMendelFlags` integer payload hook
 *      - `Ji(flag)`               : string payload providers
 *      - `.experiments["..."]`    : raw experiment map lookups
 *
 * Usage:
 *   node tools/inspect_flags.mjs [--binary <path>] [--filter <substr>] [--json]
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  DEFAULT_INSTALL_DIR,
  findWebBundleZip,
  flexRe,
  readZipEntry,
} from '../antigravity_uipatch.mjs';

const DEFAULT_BINARY = `${DEFAULT_INSTALL_DIR}/resources/bin/language_server`;

/**
 * Scan compiled `main.js` source and extract all experiment gates and their
 * associated feature keys.
 */
export function parseFrontendFlags(js) {
  const customMap = new Map();
  const addCustom = (flag, via, featureKey) => {
    if (!flag) return;
    if (!customMap.has(flag)) {
      customMap.set(flag, { flag, via: new Set(), features: new Set() });
    }
    const rec = customMap.get(flag);
    rec.via.add(via);
    if (featureKey) rec.features.add(featureKey);
  };

  // Resolve nearest enclosing feature key in FeatureManagerV2 registration tables.
  const inferFeatureKey = (pos) => {
    const windowStart = Math.max(0, pos - 480);
    const ctx = js.slice(windowStart, pos);
    const matches = [
      ...ctx.matchAll(/([A-Za-z0-9_$]+)\s*:\s*\{\s*(?:feature|applyFirst|applyAll|important)\s*:/g),
    ];
    if (matches.length > 0) {
      const candidate = matches[matches.length - 1][1];
      if (!['runtimeGating', 'features', 'platformComponents', 'skin'].includes(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  // 1a. Literal `customFlag:"..."`
  for (const m of js.matchAll(/customFlag\s*:\s*"([^"]+)"/g)) {
    addCustom(m[1], 'runtimeGating.customFlag', inferFeatureKey(m.index));
  }

  // 1b. Parameter-passed decorator flags (e.g. critiqueDecoratorFlag:"enable-...")
  for (let at = 0; ; ) {
    const idx = js.indexOf('DecoratorFlag', at);
    if (idx === -1) break;
    const snippet = js.slice(Math.max(0, idx - 32), idx + 80);
    const m = /([A-Za-z0-9_$]+DecoratorFlag)\s*:\s*"([^"]+)"/.exec(snippet);
    if (m) addCustom(m[2], `skinParam(${m[1]})`, 'decorators');
    at = idx + 13;
  }

  // 1c. Direct `customFlags.includes("...")` / `customFlags?.includes("...")`
  for (const m of js.matchAll(/customFlags(?:\?\.|\.)includes\(\s*"([^"]+)"\s*\)/g)) {
    addCustom(m[1], 'customFlags.includes', null);
  }

  // 2. Direct MendelExperimentProvider & secondary readers (Antigravity >= 2.38).
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const identPrefix = (s) => `(?<![A-Za-z0-9_$])${escapeRe(s)}`;
  const syncSym =
    flexRe(
      String.raw`function\s+([A-Za-z0-9_$]+) \( a , b \) \{ return \( a = a \. experiments \[ b \] \) \? ! a \. disabled : !1 \}`
    ).exec(js)?.[1] ?? null;
  const reactSym =
    flexRe(
      String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) \) \{ var\s+[A-Za-z0-9_$]+ = this \. experimentEnabledProviders \. get \( \2 \) ;`
    ).exec(js)?.[1] ?? null;
  const strSym =
    flexRe(
      String.raw`function\s+([A-Za-z0-9_$]+) \( a \) \{ var\s+b = [A-Za-z0-9_$]+ \( \) , c = b \. experimentStringProviders \. get \( a \) ;`
    ).exec(js)?.[1] ?? null;
  const hookSym = reactSym
    ? (flexRe(
        String.raw`(?:(?<![A-Za-z0-9_$])(?:var|const|let)\s+|,) ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) => \{ (?:var|const|let)\s+[A-Za-z0-9_$]+ = [A-Za-z0-9_$]+ \( \) , ([A-Za-z0-9_$]+) ; if \( [A-Za-z0-9_$]+ \) var\s+([A-Za-z0-9_$]+) = void\s+0 ; else [A-Za-z0-9_$]+ : \{ try \{ \4 = [A-Za-z0-9_$]+ \( \) ; break\s+[A-Za-z0-9_$]+ \} catch \{ \} \4 = void\s+0 \} (?:var|const|let)\s+[A-Za-z0-9_$]+ = \( \3 = \4 \) == null \? void\s+0 : \3 \. ${escapeRe(reactSym)} \( \2 \)`
      ).exec(js)?.[1] ?? null)
    : null;
  const scopedSecMatch = flexRe(
    String.raw`(?:(?<![A-Za-z0-9_$])(?:var|let|const)\s+|,) ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) => \{ (?:var|let|const)\s+([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) \( \) , ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) \( \2 \) ; return \( \2 = \3 \? \3 \[ \2 \] : \5 \) \? ! \2 \. disabled : !1 \} [;,] (?:(?:function\s+[A-Za-z0-9_$]+ \( [^)]* \) \{ [^}]* parseInt [^}]* \} )?(?:var|let|const)\s+)?([A-Za-z0-9_$]+) = \( [A-Za-z0-9_$]+ , [A-Za-z0-9_$]+ \) => \{ (?:var|let|const)\s+[A-Za-z0-9_$]+ = \4 \( \) , [A-Za-z0-9_$]+ = \6 \(`
  ).exec(js);
  const secBoolSym = scopedSecMatch?.[1] ?? null;
  const secIntSym = scopedSecMatch?.[7] ?? null;

  const mendel = [];
  const seenMendel = new Set();
  const scan = (sym, re, label) => {
    if (!sym) return;
    for (const m of js.matchAll(re)) {
      const key = `${label}:${m[1]}`;
      if (seenMendel.has(key)) continue;
      seenMendel.add(key);
      mendel.push({ reader: label, flag: m[1] });
    }
  };

  scan(reactSym, new RegExp(`(?:\\?\\.|\\.)\\s*${escapeRe(reactSym || '')}\\s*\\(\\s*"([^"]+)"\\s*\\)`, 'g'), `${reactSym} (reactive bool)`);
  scan(hookSym, new RegExp(`${identPrefix(hookSym || '')}\\s*\\(\\s*"([^"]+)"\\s*\\)`, 'g'), `${hookSym} (reactive hook)`);
  scan(syncSym, new RegExp(`${identPrefix(syncSym || '')}\\s*\\(\\s*[A-Za-z0-9_$]+(?:\\(\\))?\\s*,\\s*"([^"]+)"\\s*\\)`, 'g'), `${syncSym} (sync bool)`);
  scan(secBoolSym, new RegExp(`${identPrefix(secBoolSym || '')}\\s*\\(\\s*"([^"]+)"\\s*\\)`, 'g'), `${secBoolSym} (rpc bool hook)`);
  scan(secIntSym, new RegExp(`${identPrefix(secIntSym || '')}\\s*\\(\\s*"([^"]+)"\\s*,`, 'g'), `${secIntSym} (rpc int hook)`);
  scan(strSym, new RegExp(`${identPrefix(strSym || '')}\\s*\\(\\s*"([^"]+)"\\s*\\)`, 'g'), `${strSym} (string payload)`);
  scan(true, /\.experiments\[\s*"([^"]+)"\s*\]/g, 'experiments[] (raw)');

  const customFlags = [...customMap.values()]
    .map((r) => ({
      flag: r.flag,
      via: [...r.via].sort(),
      features: [...r.features].sort(),
    }))
    .sort((a, b) => a.flag.localeCompare(b.flag));

  mendel.sort((a, b) => a.reader.localeCompare(b.reader) || a.flag.localeCompare(b.flag));

  return {
    customFlags,
    mendel,
    symbols: { reactSym, hookSym, syncSym, secBoolSym, secIntSym, strSym },
  };
}

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      binary: { type: 'string' },
      filter: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  return {
    binary: values.binary ?? DEFAULT_BINARY,
    filter: (values.filter ?? '').toLowerCase(),
    json: values.json ?? false,
    help: values.help ?? false,
  };
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseCli(argv);
  if (opts.help) {
    console.log(
      'Usage: node tools/inspect_flags.mjs [--binary <language_server>] [--filter <substr>] [--json]'
    );
    return 0;
  }

  const binBuf = fs.readFileSync(opts.binary);
  const found = findWebBundleZip(binBuf);
  if (!found) {
    console.error(`error: no embedded Web UI ZIP found in ${opts.binary}`);
    return 1;
  }
  const mainEntry = found.entries.find((e) => e.name === 'main.js');
  const js = readZipEntry(found.zip, mainEntry).toString('utf8');
  let { customFlags, mendel, symbols } = parseFrontendFlags(js);

  if (opts.filter) {
    const q = opts.filter;
    customFlags = customFlags.filter(
      (r) =>
        r.flag.toLowerCase().includes(q) ||
        r.features.some((f) => f.toLowerCase().includes(q))
    );
    mendel = mendel.filter((m) => m.flag.toLowerCase().includes(q));
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          binary: opts.binary,
          zipOffset: found.offset,
          counts: { customFlags: customFlags.length, mendelDirect: mendel.length },
          mendelDirect: mendel,
          customFlags,
        },
        null,
        2
      )
    );
    return 0;
  }

  console.log(`Binary : ${opts.binary} (Web UI ZIP @ 0x${found.offset.toString(16)})`);
  console.log(`Summary: ${customFlags.length} customFlag gate(s), ${mendel.length} direct Mendel reader(s)\n`);

  if (mendel.length > 0) {
    const hdr = `${symbols.reactSym} / ${symbols.hookSym} / ${symbols.syncSym} / ${symbols.secBoolSym} / ${symbols.secIntSym} / ${symbols.strSym} / experiments[]`;
    console.log(`=== Direct Mendel & Secondary Readers (${hdr}) ===`);
    const readerWidth = Math.max(22, ...mendel.map((m) => m.reader.length));
    for (const m of mendel) {
      console.log(`  ${m.reader.padEnd(readerWidth)} ${m.flag}`);
    }
    console.log('');
  }

  if (customFlags.length > 0) {
    console.log('=== FeatureManagerV2 customFlags (controlled via ela() / Developer Panel) ===');
    for (const r of customFlags) {
      const feats = r.features.length > 0 ? r.features.join(', ') : '(inline / multi-site)';
      console.log(`  ${r.flag.padEnd(46)} -> ${feats}`);
    }
  }
  return 0;
}

const isDirect = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isDirect) {
  process.exit(main());
}
