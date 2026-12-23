#!/usr/bin/env node
/**
 * antigravity-uipatch: unlock experiment-gated frontend UI in Antigravity Desktop.
 *
 * Target
 * ------
 * 1. `/opt/Antigravity/resources/app.asar` (`dist/languageServer.js`) - Electron
 *    host launcher that spawns the Go `language_server` subprocess.
 * 2. `/opt/Antigravity/resources/bin/language_server` (read-only extraction) -
 *    contains the compiled React Web UI (`agy_hub_web_bundle`) as an embedded
 *    ZIP archive served over loopback HTTPS. The ELF binary itself is NEVER
 *    modified by this tool.
 *
 * Verified mechanism (see docs/ for the full forensic chain)
 * ----------------------------------------------------------
 * 1. Antigravity Desktop gates ~107 frontend features (`Extensions` menu, built-in
 *    `Terminal`, native `File Explorer` tab, `Settings -> Developer`, etc.) behind
 *    Mendel experiment flags fetched via `GetMendelFlags`.
 * 2. When running in Enterprise Gateway / custom model mode without a Google
 *    OAuth session, `GetMendelFlags` returns `{"experimentConfig":{}}`. Meanwhile
 *    `SetMendelFlagOverrides` is blocked server-side by a hard gate:
 *    `permission_denied: Mendel flag overrides require developer mode`.
 * 3. `language_server` natively supports `-web_bundle_path`:
 *      "Directory or .zip holding the compiled web UI to serve, in preference
 *       to the bundle compiled into this binary."
 *    However, Electron's `dist/languageServer.js` hardcodes the spawn `args`
 *    array and ignores CLI / environment passthrough.
 *
 * Three decoupled, reversible changes
 * -----------------------------------
 * 1. Inert `app.asar` hook (`dist/languageServer.js`): appends
 *    `--web_bundle_path=${process.env.AGY_UI_BUNDLE}` ONLY when `AGY_UI_BUNDLE`
 *    is set in the environment. Without that variable, behavior is 100% stock.
 *    Repacking uses an append-only strategy that preserves every untouched entry
 *    (including any prior third-party `app.asar` patches) byte-for-byte.
 * 2. Extracted Web UI (`~/.local/share/antigravity-externalui/`) with 5 structural
 *    choke-point patches in `main.js` (resolving Closure-minified identifiers by
 *    unique AST/property signatures and validating output via V8 `vm.Script`):
 *    - `mendel-native-baseline`: pre-hydrates `jetski.developer.customFlagOverrides`
 *      from `window.nativeStorage` (`~/.config/Antigravity/app_storage.json`)
 *      before resolving the primary Mendel fetcher (`Ola()` in 2.39, `ppa()` in 2.42,
 *      `Cpa()` in 2.43); when `GetMendelFlags` returns `{}` (Gateway Mode), seeds
 *      `MendelExperimentProvider` with the empirically verified Google Native OAuth
 *      baseline pruned against 2.39 and revalidated against 2.42 / 2.43
 *      (26 boolean flags + 7 string-payload flags) plus `FLAGS`
 *      (`enable-developer-mode`); when signed in with Google Native OAuth
 *      (`list.length > 0`), preserves the live server table intact and only
 *      ensures `FLAGS` are ON.
 *    - `mendel-service-wrapper`: feeds the secondary `getMendelFlags` wrapper
 *      (2.39 `IT` / `JT`, 2.42 `DO` / `EO`, 2.43 `oP` / `pP` hooks) through the same resolver + normalizer.
 *    - `mendel-local-overrides`: binds `clientStorageFeature` (`hhd()` in 2.39,
 *      `k3e(a,b)` in 2.42, `H2e(a,b)` in 2.43) and `flagOverrideSync` (`Mla` /
 *      `npa` / `Apa`) so direct Mendel boolean readers (`Hi`, `Ii`, `IT`; 2.42 `Qj`,
 *      `getExperimentEnabledProvider`, `DO`; 2.43 `getExperimentEnabled()`,
 *      `getExperimentEnabledProvider`, `oP`) honor bidirectional `customFlagOverrides` toggles immediately
 *      without mutating `baselineRuntimeEnvironment`, exposes `lsClient` as
 *      `globalThis.__agyLsClient` for lightweight telemetry hydration, and seeds
 *      `contextUsageIndicatorEnabled="true"` once when unset.
 *    - `flag-picker-scrollable`: replaces the flag picker (`EGb()`) unscrollable,
 *      unthemed Chromium `<datalist>` popup with an upward-opening (`bottom-full mb-1`),
 *      scrollable (`max-h-64 overflow-y-auto`), keyboard-navigable ARIA combobox.
 *    - `context-usage-indicator`: mounts the Context Window & Inference Telemetry
 *      indicator (`__AgyContextIndicator`) in place of the inline native
 *      indicator (`>= 2.39`), displaying `TokenType` sub-group breakdown,
 *      `Last Turn` and `Σ Session · N turns` `4x2` matrices (`Input`/`Output`,
 *      `Cache hit`/`Response`, `In speed`/`Out speed`, `TTFT`/`Duration`),
 *      error/retry badges, and a `t/s [Off | Turn | Avg]` bottom-toolbar switch.
 * 3. Runtime activation (`AGY_UI_BUNDLE=<ui-dir>`):
 *    passed manually by the user via `.desktop` launcher or terminal environment.
 *
 * Commands
 * --------
 *   self-test     validate ASAR round-trip, embedded ZIP CRC32, anchors & V8 syntax (read-only)
 *   install       apply ASAR hook and extract & patch Web UI (alias: patch)
 *   sync          post-upgrade full re-sync for Pacman hooks (supports --user, --quiet)
 *   repair        re-extract & re-patch Web UI from current language_server without touching ASAR
 *   verify        report build CL, hook/UI states, backup pairing & optional launcher status (alias: status)
 *   restore       atomically restore paired pristine app.asar (alias: uninstall)
 *   extract       dump unpatched stock Web UI from language_server to a directory
 *   pacman-hook   print or write a root-safe Pacman PostTransaction hook
 *
 * Safety invariants
 * -----------------
 * 1. `--dry-run` writes NOTHING for every command and runs that command's
 *    read-only preflight checks.
 * 2. `extract` only writes into a new/empty directory; non-empty targets are
 *    refused and user data is never deleted.
 * 3. Swapping the UI bundle moves the previous directory aside, promotes the
 *    staging directory, and removes the old copy only after success (preserving
 *    it with a hint to re-run `repair` on failure).
 * 4. Assumes a single-user desktop trust boundary; `pacman-hook --write`
 *    verifies that the script's `realpath` ancestor chain is root-owned and not
 *    group/world-writable.
 * 5. Optional `.desktop` `Exec=` inspection (`readDesktopBundleEnv()`) is
 *    strictly read-only and checks standard `env AGY_UI_BUNDLE=<dir>` prefixes.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs as parseCliArgs } from 'node:util';

import {
  ASAR_HOOK_ANCHOR, asarEntryText, assertEmptyOrAbsentDir, extractZipToDir,
  findWebBundleZip, pairsWith, patchAsarBuffer, readAsar, readZipEntry, repack,
} from './lib/archive.mjs';
import {
  ASAR_TARGET, DEFAULT_INDICATOR_MODE, DEFAULT_INSTALL_DIR, ENV_VAR, FLAGS,
  INDICATOR_MODES, NATIVE_MENDEL_BOOL_FLAGS, NATIVE_MENDEL_STRING_FLAGS,
  PatchError, countOccurrences, sha256,
} from './lib/flags.mjs';
import { applyPatches, verifyJsSyntax } from './lib/patches.mjs';

// Prevent Electron's Node runtime (if invoked via ELECTRON_RUN_AS_NODE=1) from
// intercepting `.asar` files as virtual directories.
process.noAsar = true;

const C = {
  ok: (s) => `\x1b[32m${s}\x1b[0m`,
  warn: (s) => `\x1b[33m${s}\x1b[0m`,
  err: (s) => `\x1b[31m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const say = (...a) => console.log(...a);

// ---------------------------------------------------------------------------
// 4. Desktop Launcher Read-Only `Exec=` Parser
// ---------------------------------------------------------------------------

/**
 * Minimal read-only lookup for `Exec=env ... AGY_UI_BUNDLE=<dir> <program>`
 * in a `.desktop` launcher. Unrecognized wrappers return `null`.
 */
export function readDesktopBundleEnv(desktopText, envVar = ENV_VAR) {
  const line = /^Exec=(.*)$/m.exec(desktopText)?.[1]?.trim();
  if (!line) return null;
  const rawTokens = line.match(/(?:[^\s"]|"(?:\\.|[^"\\])*")+/g) ?? [];
  const tokens = rawTokens.map((t) =>
    t.replace(/"((?:\\.|[^"\\])*)"/g, (_, inner) => inner.replace(/\\(["\\`$])/g, '$1'))
  );
  if (tokens.length === 0 || (tokens[0] !== 'env' && !tokens[0].endsWith('/env'))) return null;
  let value = null;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) break;
    if (tok.startsWith(`${envVar}=`)) value = tok.slice(envVar.length + 1).replace(/%%/g, '%');
  }
  return value;
}

// ---------------------------------------------------------------------------
// 5. Atomic File Operations, User Home Resolution & Path Context
// ---------------------------------------------------------------------------

export function atomicWriteFile(targetPath, content, { mode } = {}) {
  let st = null;
  try {
    st = fs.statSync(targetPath);
  } catch (exc) {
    if (exc.code !== 'ENOENT') throw exc;
  }
  const dir = path.dirname(path.resolve(targetPath));
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.tmp-${path.basename(targetPath)}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );
  const fileMode = mode ?? (st ? st.mode & 0o7777 : 0o644);
  try {
    fs.writeFileSync(tmp, content, { mode: fileMode });
    if (st && process.getuid?.() === 0) {
      try { fs.chownSync(tmp, st.uid, st.gid); } catch {}
    }
    fs.renameSync(tmp, targetPath);
  } catch (exc) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw exc;
  }
}

function resolveUserAccount(explicitUser) {
  const homedir = os.homedir();
  if (!explicitUser) {
    if (process.getuid?.() === 0 && homedir === '/root') {
      throw new PatchError(
        'running as root with HOME=/root.\n' +
          'Pass --user <username> (or set AGY_TARGET_USER) so the Web UI bundle and\n' +
          'backups are written to your desktop account instead of /root/.local/share.',
        2
      );
    }
    return { user: null, uid: null, gid: null, home: homedir };
  }

  let entry;
  try {
    entry = execFileSync('getent', ['passwd', explicitUser], { encoding: 'utf8' }).trim();
  } catch {
    throw new PatchError(`unknown user "${explicitUser}" (getent passwd failed)`, 2);
  }
  const fields = entry.split(':');
  if (fields.length < 7) {
    throw new PatchError(`malformed passwd entry for "${explicitUser}"`, 2);
  }
  const canonicalUser = fields[0];
  const uid = Number(fields[2]);
  const gid = Number(fields[3]);
  const home = fields[5];

  // Reject by resolved identity, not by the literal string: `--user 0` and any
  // alias resolving to UID 0 must be refused just like `--user root`.
  if (!Number.isSafeInteger(uid) || uid < 0) {
    throw new PatchError(`could not parse uid for "${explicitUser}"`, 2);
  }
  if (!Number.isSafeInteger(gid) || gid < 0) {
    throw new PatchError(`could not parse gid for "${explicitUser}"`, 2);
  }
  if (uid === 0) {
    throw new PatchError(
      `--user "${explicitUser}" resolves to root (uid 0); specify a non-root desktop username`,
      2
    );
  }
  if (!home || !path.isAbsolute(home)) {
    throw new PatchError(`could not resolve absolute home directory for "${explicitUser}"`, 2);
  }
  if (!fs.existsSync(home)) {
    throw new PatchError(`home directory for "${explicitUser}" does not exist: ${home}`, 2);
  }
  return { user: canonicalUser, uid, gid, home };
}

function makePaths(opts = {}) {
  const acct = resolveUserAccount(opts.user || process.env.AGY_TARGET_USER);
  const installDir = opts.installDir || process.env.AGY_INSTALL_DIR || DEFAULT_INSTALL_DIR;
  const desktop = path.join(acct.home, '.local/share/applications/antigravity.desktop');
  const defaultUi = path.join(acct.home, '.local/share/antigravity-externalui');

  // Explicit --ui-dir option wins, then AGY_UI_DIR, then ~/.local/share/antigravity-externalui.
  // Never let a stale .desktop assignment hijack install/sync/repair output paths.
  const ui = opts.uiDir || process.env.AGY_UI_DIR || defaultUi;
  const uiSource = opts.uiDir ? 'option' : process.env.AGY_UI_DIR ? 'environment' : 'default';

  return {
    account: acct,
    install: installDir,
    asar: path.join(installDir, 'resources', 'app.asar'),
    lsBinary: path.join(installDir, 'resources', 'bin', 'language_server'),
    desktop,
    ui,
    uiSource,
    backup: path.join(acct.home, '.local/share/antigravity-asar-backup'),
  };
}

function ensureWritableAsar(asarPath) {
  try {
    fs.accessSync(asarPath, fs.constants.W_OK);
    fs.accessSync(path.dirname(asarPath), fs.constants.W_OK);
  } catch {
    throw new PatchError(
      `${asarPath} is not writable by uid ${process.getuid?.()}.\n` +
        'Re-run with sudo (and pass --user <your-username> when running under sudo).',
      1
    );
  }
}

function readLsStamp(lsBinaryPath) {
  try {
    const out = execFileSync(lsBinaryPath, ['--stamp'], { encoding: 'utf8', timeout: 10000 });
    const cl = /Built at CL: (\d+)/.exec(out)?.[1] ?? 'unknown';
    const at = /Built on: (.+)/.exec(out)?.[1]?.trim() ?? 'unknown';
    return { cl, at };
  } catch {
    return { cl: 'unknown', at: 'unknown' };
  }
}

function reclaimUserOwnership(paths) {
  if (process.getuid?.() !== 0 || !paths.account.user) return null;
  const spec = `${paths.account.uid}:${paths.account.gid}`;
  const targets = [paths.ui, paths.backup].filter((p) => fs.existsSync(p));
  for (const t of targets) {
    try {
      execFileSync('chown', ['-R', spec, t], { stdio: 'ignore' });
    } catch {}
  }
  return paths.account.user;
}

function inspectBackup(bakAsar, currentAsarBuf) {
  if (!fs.existsSync(bakAsar)) return { status: 'missing' };
  const buf = fs.readFileSync(bakAsar);
  const digest = sha256(buf);
  try {
    if (asarEntryText(readAsar(buf), ASAR_TARGET).includes(ENV_VAR)) {
      return { status: 'corrupt', digest, reason: 'backup archive itself contains the hook' };
    }
  } catch (exc) {
    return { status: 'corrupt', digest, reason: `unusable archive (${exc.message})` };
  }
  return {
    status: pairsWith(buf, currentAsarBuf) ? 'paired' : 'mismatch',
    digest,
    identical: digest === sha256(currentAsarBuf),
  };
}

function assertHookedBackupPaired(bakAsar, bak) {
  if (bak.status === 'paired') return;
  const detail =
    bak.status === 'missing'
      ? `app.asar already contains ${ENV_VAR}, but no backup exists at ${bakAsar}.`
      : bak.status === 'corrupt'
        ? `existing backup at ${bakAsar} is ${bak.reason}, and app.asar is currently patched.`
        : `existing backup at ${bakAsar} no longer pairs with the installed app.asar.`;
  throw new PatchError(`${detail}\nReinstall the antigravity package and re-run 'install'.`, 3);
}

/**
 * Refresh or verify the single paired pristine backup of `app.asar`.
 * When the installed archive is unhooked, directly writes/refreshes the backup;
 * when already hooked, fails closed unless the backup still pairs with it.
 */
export function ensurePairedBackup(paths, currentAsarBuf, isHooked) {
  fs.mkdirSync(paths.backup, { recursive: true });
  const bakAsar = path.join(paths.backup, 'app.asar.orig');
  const bak = inspectBackup(bakAsar, currentAsarBuf);
  if (!isHooked) {
    if (bak.status === 'paired' && bak.identical) return { path: bakAsar, refreshed: false };
    atomicWriteFile(bakAsar, currentAsarBuf, { mode: 0o644 });
    return { path: bakAsar, refreshed: true };
  }
  assertHookedBackupPaired(bakAsar, bak);
  return { path: bakAsar, refreshed: false };
}

/**
 * Stage the extracted + patched Web UI in a sibling directory and validate it,
 * WITHOUT touching the live bundle. Pair with `commitPatchedUi()`.
 *
 * Splitting prepare from commit lets callers run every fallible step (ZIP
 * extraction, patch anchors, V8 syntax) *before* they mutate any other target,
 * so a frontend anchor mismatch can no longer leave `app.asar` half-updated.
 */
function preparePatchedUi(paths, { indicatorMode = DEFAULT_INDICATOR_MODE } = {}) {
  const binBuf = fs.readFileSync(paths.lsBinary);
  const found = findWebBundleZip(binBuf);
  if (!found) {
    throw new PatchError(`embedded Web UI ZIP not found in ${paths.lsBinary}`, 3);
  }

  const parent = path.dirname(paths.ui);
  fs.mkdirSync(parent, { recursive: true });
  const stamp = `${process.pid}-${Date.now()}`;
  // mkdtemp guarantees an exclusively created, empty directory.
  const staging = fs.mkdtempSync(path.join(parent, '.externalui-staging-'));
  const old = path.join(parent, `.externalui-old-${stamp}`);

  try {
    extractZipToDir(found.zip, staging);
    const mainPath = path.join(staging, 'main.js');
    const raw = fs.readFileSync(mainPath, 'utf8');
    const { output, results } = applyPatches(raw, { flags: FLAGS, indicatorMode });
    verifyJsSyntax(output, 'main.js');
    fs.writeFileSync(mainPath, output, 'utf8');

    const meta = {
      schemaVersion: 2,
      patchedAt: new Date().toISOString(),
      lsVersion: readLsStamp(paths.lsBinary),
      builtinZipOffset: found.offset,
      builtinZipBytes: found.size,
      flags: FLAGS,
      indicatorMode,
      nativeBaselineCounts: {
        bools: NATIVE_MENDEL_BOOL_FLAGS.length,
        strings: Object.keys(NATIVE_MENDEL_STRING_FLAGS).length,
      },
      patches: results,
      mainJsBytes: { before: raw.length, after: output.length },
      mainJsSha256: sha256(Buffer.from(output, 'utf8')),
    };
    fs.writeFileSync(path.join(staging, 'uipatch.json'), JSON.stringify(meta, null, 2) + '\n');

    return { staging, old, meta };
  } catch (exc) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw exc;
  }
}

/**
 * Promote a staged UI bundle into `paths.ui` (fail-closed: if promotion fails,
 * the previous copy is kept at `old` and the caller is told to re-run `repair`).
 */
export function commitPatchedUi(paths, { staging, old, meta }) {
  const hadOld = fs.existsSync(paths.ui);
  if (hadOld) fs.renameSync(paths.ui, old);
  try {
    fs.renameSync(staging, paths.ui);
  } catch (exc) {
    fs.rmSync(staging, { recursive: true, force: true });
    const hint = hadOld ? ` Previous bundle preserved at ${old}; re-run 'repair' to rebuild.` : '';
    throw new PatchError(`failed to activate the new Web UI (${exc.message}).${hint}`, 3);
  }
  if (hadOld) fs.rmSync(old, { recursive: true, force: true });
  return meta;
}

/** Convenience wrapper: prepare + commit in one call. */
function buildPatchedUiAtomic(paths, patchOpts = {}) {
  return commitPatchedUi(paths, preparePatchedUi(paths, patchOpts));
}

// ---------------------------------------------------------------------------
// 6. CLI Subcommands
// ---------------------------------------------------------------------------

function checkWebBundleInMemory(lsBinaryPath, indicatorMode) {
  const found = findWebBundleZip(fs.readFileSync(lsBinaryPath));
  if (!found) {
    throw new PatchError(`embedded Web UI ZIP not found in ${lsBinaryPath}`, 3);
  }
  const mainEntry = found.entries.find((e) => e.name === 'main.js');
  const mainRaw = readZipEntry(found.zip, mainEntry).toString('utf8');
  const { output, results } = applyPatches(mainRaw, { flags: FLAGS, indicatorMode });
  verifyJsSyntax(output, 'main.js');
  return { found, mainRaw, output, results };
}

function cmdSelfTest(opts, preloaded = null) {
  const paths = preloaded?.paths ?? makePaths(opts);
  say(`asar    : ${paths.asar}`);
  const asarBuf = preloaded?.asarBuf ?? fs.readFileSync(paths.asar);
  const asar = readAsar(asarBuf);
  const rtBuf = repack(asar, new Map());
  if (sha256(asarBuf) !== sha256(rtBuf)) {
    throw new PatchError('ASAR zero-replacement round-trip digest mismatch', 3);
  }
  const lsJs = asarEntryText(asar, ASAR_TARGET);
  const hooked = lsJs.includes(ENV_VAR);
  if (!hooked && countOccurrences(lsJs, ASAR_HOOK_ANCHOR) !== 1) {
    throw new PatchError(`ASAR hook anchor missing in ${ASAR_TARGET}`, 3);
  }
  say(`          round-trip SHA256 OK (${asarBuf.length.toLocaleString()} bytes, state=${hooked ? 'HOOKED' : 'PRISTINE'})`);

  say(`engine  : ${paths.lsBinary}`);
  const ls = readLsStamp(paths.lsBinary);
  say(`          CL ${ls.cl} (${ls.at})`);

  const { found, mainRaw, output, results } = checkWebBundleInMemory(paths.lsBinary, opts.indicatorMode);

  say(`webui   : offset=0x${found.offset.toString(16)} entries=${found.entries.length} CRC32=OK`);
  for (const r of results) {
    const modeTag = r.mode ? `, mode=${r.mode}` : '';
    say(`  [OK] ${r.id} (occurrences=${r.occurrences}${modeTag})`);
  }
  say(`syntax  : V8 vm.Script parse OK (${mainRaw.length.toLocaleString()} -> ${output.length.toLocaleString()} bytes)`);
  say(C.ok('self-test passed (read-only, 0 files modified)'));
  return 0;
}

function cmdInstallOrSync(opts, { mode }) {
  const paths = makePaths(opts);
  const asarBuf = fs.readFileSync(paths.asar);
  const isHooked = asarEntryText(readAsar(asarBuf), ASAR_TARGET).includes(ENV_VAR);

  if (opts.dryRun) {
    cmdSelfTest(opts, { paths, asarBuf });
    const bakAsar = path.join(paths.backup, 'app.asar.orig');
    if (isHooked) assertHookedBackupPaired(bakAsar, inspectBackup(bakAsar, asarBuf));
    say(C.dim('dry-run: all read-only checks passed; pass without --dry-run to apply changes'));
    return 0;
  }

  ensureWritableAsar(paths.asar);

  const bak = ensurePairedBackup(paths, asarBuf, isHooked);

  // Prepare (and fully validate) the new UI *before* mutating app.asar, so a
  // frontend anchor mismatch cannot leave the host archive half-updated.
  const staged = preparePatchedUi(paths, { indicatorMode: opts.indicatorMode });
  let meta;
  try {
    const { buf: nextAsar, changed: asarChanged } = patchAsarBuffer(asarBuf, ENV_VAR);

    if (asarChanged) {
      atomicWriteFile(paths.asar, nextAsar);
      staged.asarChanged = true;
      staged.asarDelta = nextAsar.length - asarBuf.length;
    } else {
      staged.asarChanged = false;
      staged.asarDelta = 0;
    }

    meta = commitPatchedUi(paths, staged);
  } catch (exc) {
    fs.rmSync(staged.staging, { recursive: true, force: true });
    throw exc;
  }

  const owned = reclaimUserOwnership(paths);

  if (opts.quiet) return 0;

  say(C.bold(`\nantigravity-uipatch · ${mode}\n`));
  say(`  backup      ${C.dim(bak.path)}${bak.refreshed ? C.ok(' (refreshed)') : ''}`);
  say(`  app.asar    ${staged.asarChanged ? C.ok(`hook added (+${staged.asarDelta} B)`) : C.dim('hook already present')}`);
  say(`  ui bundle   ${C.ok(`${meta.patches.length} patches applied`)} ${C.dim(`(${paths.ui}, CL ${meta.lsVersion.cl})`)}`);
  if (owned) say(`  ownership   ${C.ok(`assigned to ${owned}`)}`);
  say('');
  say(
    C.ok('Done.') +
      ` Launch Antigravity with ${ENV_VAR}="${paths.ui}" (in your .desktop file or terminal) to activate.`
  );
  return 0;
}

function cmdRepair(opts) {
  const paths = makePaths(opts);
  if (opts.dryRun) {
    const { found, mainRaw, output, results } = checkWebBundleInMemory(paths.lsBinary, opts.indicatorMode);
    say(
      `dry-run: would re-extract ${found.entries.length} entries and apply ${results.length} patches ` +
        `to ${paths.ui} (${mainRaw.length} -> ${output.length} B); nothing written`
    );
    return 0;
  }
  const meta = buildPatchedUiAtomic(paths, { indicatorMode: opts.indicatorMode });
  reclaimUserOwnership(paths);
  say(C.bold('\nantigravity-uipatch · repair\n'));
  say(`  ui bundle   ${C.ok('re-extracted and re-patched')} ${C.dim(`(${paths.uiSource})`)}`);
  say(`              target: ${paths.ui}`);
  say(`              CL ${meta.lsVersion.cl}, ${meta.patches.length} patches (${meta.mainJsBytes.before} -> ${meta.mainJsBytes.after} B)`);
  say(`  app.asar    ${C.dim('untouched')}`);
  say('');
  say(C.ok('Done.') + ' Reload (Ctrl+R) or restart Antigravity.');
  return 0;
}

/**
 * Structured health verification.
 *
 * A warning printed on stdout must never be the only difference between a
 * healthy install and a broken one, so every check contributes to the exit
 * code: pairing, build alignment, real launcher path, patched-bundle hash and
 * patch markers are all validated, not merely displayed.
 */
function cmdVerify(opts) {
  const paths = makePaths(opts);
  const ls = readLsStamp(paths.lsBinary);
  const problems = [];
  say(`engine    : ${paths.lsBinary}`);
  say(`            CL ${ls.cl} (${ls.at})`);

  let asarHooked = false;
  let asarBuf = null;
  try {
    asarBuf = fs.readFileSync(paths.asar);
    asarHooked = asarEntryText(readAsar(asarBuf), ASAR_TARGET).includes(ENV_VAR);
    say(`asar      : ${paths.asar}`);
    say(`            sha256=${sha256(asarBuf)}`);
    say(`            state : ${asarHooked ? C.ok('PATCHED') : C.dim('PRISTINE')}`);
    if (!asarHooked) {
      problems.push('app.asar does not contain the hook (run \'install\' or \'sync\')');
    }
  } catch (exc) {
    say(`asar      : ${C.err(`ERROR - ${exc.message}`)}`);
    problems.push(`app.asar unreadable: ${exc.message}`);
  }

  const bakAsar = path.join(paths.backup, 'app.asar.orig');
  const bak = asarBuf ? inspectBackup(bakAsar, asarBuf) : { status: 'missing' };
  if (bak.status !== 'missing') {
    say(`backup    : ${bakAsar}`);
    say(`            sha256=${bak.digest}`);
    say(
      `            pairs : ${
        bak.status === 'corrupt'
          ? C.err(`CORRUPT - ${bak.reason}`)
          : bak.status === 'paired'
            ? C.ok('yes')
            : C.warn('NO (different build or external edit)')
      }`
    );
    if (bak.status === 'corrupt') problems.push(`backup ${bak.reason}`);
    else if (bak.status === 'mismatch') problems.push('backup does not pair with the installed app.asar');
  } else {
    say(`backup    : ${bakAsar} ${C.dim('(MISSING)')}`);
    problems.push('paired backup missing (restore would be impossible)');
  }

  const desktopText = fs.existsSync(paths.desktop) ? fs.readFileSync(paths.desktop, 'utf8') : '';
  const launcherUiDir = desktopText ? readDesktopBundleEnv(desktopText, ENV_VAR) : null;
  const uiDir = paths.ui;
  if (launcherUiDir) {
    say(`launcher  : ${C.ok('ON')} (${paths.desktop})`);
    say(`            bundle : ${launcherUiDir}`);
    if (!fs.existsSync(path.join(launcherUiDir, 'main.js'))) {
      problems.push(`launcher points at a missing bundle: ${launcherUiDir}`);
      say(`            resolve: ${C.err('MISSING')} (${launcherUiDir})`);
    } else if (path.resolve(launcherUiDir) !== path.resolve(uiDir)) {
      say(`            resolve: ${C.warn(`differs from target ui bundle (${uiDir})`)}`);
    } else {
      say(`            resolve: ${C.ok('bundle present')}`);
    }
  } else {
    say(`launcher  : ${C.dim(`not configured (pass ${ENV_VAR} manually via .desktop or terminal)`)}`);
  }

  const mainPath = path.join(uiDir, 'main.js');
  const metaPath = path.join(uiDir, 'uipatch.json');
  let uiOk = false;
  if (fs.existsSync(mainPath)) {
    const mainBuf = fs.readFileSync(mainPath);
    const js = mainBuf.toString('utf8');
    const hasMarkers = js.includes('__AGY_UNLOCKED=') && js.includes('__agy.bindStorage');
    const metaLines = [];
    let hashMatched = false;

    if (fs.existsSync(metaPath)) {
      let meta;
      let parseFailed = false;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (exc) {
        parseFailed = true;
        metaLines.push(`            meta  : ${C.err(`CORRUPT uipatch.json (${exc.message})`)}`);
        problems.push(`uipatch.json is corrupt: ${exc.message}`);
      }
      if (!parseFailed) {
        if (
          !meta ||
          typeof meta !== 'object' ||
          Array.isArray(meta) ||
          typeof meta.lsVersion?.cl !== 'string' ||
          !meta.mainJsSha256
        ) {
          metaLines.push(`            meta  : ${C.err('INVALID uipatch.json (missing required fields)')}`);
          problems.push('uipatch.json is invalid or missing lsVersion.cl / mainJsSha256');
        } else {
          const clMatch = meta.lsVersion.cl === ls.cl;
          metaLines.push(`            build : CL ${meta.lsVersion.cl} @ ${meta.patchedAt}`);
          metaLines.push(
            `            align : ${
              clMatch ? C.ok('matches installed engine') : C.warn(`STALE (engine is CL ${ls.cl})`)
            }`
          );
          if (!clMatch) problems.push(`stale UI bundle (built for CL ${meta.lsVersion.cl})`);

          hashMatched = sha256(mainBuf) === meta.mainJsSha256;
          if (!hashMatched) {
            metaLines.push(`            hash  : ${C.err('MISMATCH vs uipatch.json')}`);
            problems.push('UI main.js does not match the recorded sha256');
          } else {
            metaLines.push(`            hash  : ${C.ok('matches uipatch.json')}`);
          }
        }
      }
    } else {
      problems.push('uipatch.json missing (cannot prove bundle provenance)');
    }

    let syntaxOk = true;
    if (!hashMatched) {
      try {
        verifyJsSyntax(js, 'ui-main.js');
      } catch (exc) {
        syntaxOk = false;
        problems.push(`UI bundle failed V8 syntax validation: ${exc.message}`);
      }
    }
    uiOk = hasMarkers && syntaxOk;
    const hasEnhancedIndicator = js.includes('__AgyContextIndicator');
    say(`ui bundle : ${uiDir}`);
    say(`            state : ${uiOk ? C.ok('PATCHED') : C.err(hasMarkers ? 'BROKEN SYNTAX' : 'UNPATCHED')}`);
    say(
      `            ctxui : ${
        hasEnhancedIndicator ? C.ok('enhanced (__AgyContextIndicator)') : C.dim('upstream / stock')
      }`
    );
    if (!hasMarkers) problems.push('UI bundle is missing the patch markers');
    for (const line of metaLines) say(line);

    const indexPath = path.join(uiDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      problems.push('UI bundle is missing index.html (engine would serve a blank page)');
    }
  } else {
    say(`ui bundle : ${uiDir} ${C.err('(ABSENT)')}`);
    problems.push(`patched UI bundle absent at ${uiDir} (run 'install' or 'repair')`);
  }

  try {
    const out = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    const procs = out
      .split('\n')
      .filter((l) => l.includes('language_server') && l.includes(paths.install));
    if (procs.length > 0) {
      const active = procs.some((l) => l.includes('--web_bundle_path='));
      say(
        `live proc : ${procs.length} instance(s), ${
          active ? C.ok('--web_bundle_path active') : C.warn(`running stock UI (launch with ${ENV_VAR}="${uiDir}")`)
        }`
      );
    }
  } catch {}

  if (problems.length > 0) {
    say('');
    say(C.err(`unhealthy: ${problems.length} problem(s)`));
    for (const p of problems) say(`  - ${p}`);
    return 1;
  }

  return asarHooked && uiOk ? 0 : 1;
}

function cmdRestore(opts) {
  const paths = makePaths(opts);
  const bakAsar = path.join(paths.backup, 'app.asar.orig');
  if (!fs.existsSync(bakAsar)) {
    throw new PatchError(`no backup found at ${bakAsar}; cannot restore`, 1);
  }

  const bakBuf = fs.readFileSync(bakAsar);
  if (asarEntryText(readAsar(bakBuf), ASAR_TARGET).includes(ENV_VAR)) {
    throw new PatchError('backup archive itself contains the hook; refusing to restore', 3);
  }

  const curBuf = fs.readFileSync(paths.asar);
  const identical = sha256(curBuf) === sha256(bakBuf);

  if (!identical) {
    const paired = pairsWith(bakBuf, curBuf);
    if (!paired && !opts.force) {
      throw new PatchError(
        'backup does not pair with the currently installed app.asar (different build or external modification).\n' +
          'Refusing to overwrite. Pass --force only if you are certain.',
        3
      );
    }
  }

  if (opts.dryRun) {
    say(
      identical
        ? 'dry-run: app.asar already identical to backup (nothing written)'
        : `dry-run: would restore ${paths.asar} from ${bakAsar}`
    );
    return 0;
  }

  if (!identical) {
    ensureWritableAsar(paths.asar);
    atomicWriteFile(paths.asar, bakBuf);
    say(`restored  : ${paths.asar} (sha256=${sha256(bakBuf)})`);
  } else {
    say('asar      : already identical to backup');
  }

  reclaimUserOwnership(paths);
  return 0;
}

function cmdExtract(opts, destArg) {
  const paths = makePaths(opts);
  const dest = destArg ? path.resolve(destArg) : path.join(paths.account.home, 'antigravity-ui-extracted');
  assertEmptyOrAbsentDir(dest);

  const found = findWebBundleZip(fs.readFileSync(paths.lsBinary));
  if (!found) {
    throw new PatchError(`embedded Web UI ZIP not found in ${paths.lsBinary}`, 3);
  }

  if (opts.dryRun) {
    const fileCount = found.entries.filter((e) => !e.isDir).length;
    say(`dry-run: would extract ${fileCount} stock Web UI files to ${dest} (nothing written)`);
    return 0;
  }

  const stats = extractZipToDir(found.zip, dest);
  reclaimUserOwnership({ ...paths, ui: dest });
  say(`Extracted ${stats.files} stock Web UI files to ${dest} (offset 0x${found.offset.toString(16)})`);
  return 0;
}

/** Verify `targetPath` and every physical ancestor is root-owned and not group/world-writable. */
function auditRootOwnedChain(targetPath) {
  let cur = fs.realpathSync(path.resolve(targetPath));
  for (;;) {
    const st = fs.statSync(cur);
    if (st.uid !== 0 || (st.mode & 0o022) !== 0) {
      return { ok: false, offender: cur, uid: st.uid, mode: (st.mode & 0o777).toString(8) };
    }
    const parent = path.dirname(cur);
    if (parent === cur) return { ok: true };
    cur = parent;
  }
}

function cmdPacmanHook(opts) {
  const user = opts.user || process.env.SUDO_USER || process.env.AGY_TARGET_USER || os.userInfo().username;
  if (!user) {
    throw new PatchError('pacman-hook requires a non-root desktop account via --user <username>', 2);
  }
  // `resolveUserAccount` rejects UID 0 by resolved identity (`root`, `0`, aliases).
  const account = resolveUserAccount(user);
  const canonicalUser = account.user;

  const scriptPath = path.resolve(
    opts.scriptPath || '/usr/local/share/antigravity-uipatch/antigravity_uipatch.mjs'
  );

  const hookText = [
    '# Pacman PostTransaction hook for antigravity-uipatch (Arch Linux / EndeavourOS / CachyOS).',
    '# Generated by antigravity_uipatch.mjs pacman-hook.',
    '',
    '[Trigger]',
    'Operation = Install',
    'Operation = Upgrade',
    'Type = Path',
    'Target = opt/Antigravity/resources/app.asar',
    '',
    '[Action]',
    'Description = Synchronizing antigravity-uipatch (Web UI bundle & ASAR hook)...',
    'When = PostTransaction',
    `Exec = /usr/bin/node ${scriptPath} sync --user ${canonicalUser}`,
    '',
  ].join('\n');

  if (!opts.writePath) {
    process.stdout.write(hookText);
    return 0;
  }

  if (!fs.existsSync(scriptPath)) {
    throw new PatchError(
      `script does not exist at ${scriptPath}.\n` +
        `Install a root-owned copy (together with ./lib) first:\n` +
        `  sudo install -D -o root -g root -m 0755 antigravity_uipatch.mjs ${scriptPath}\n` +
        `  sudo install -d -o root -g root -m 0755 ${path.dirname(scriptPath)}/lib\n` +
        `  sudo install -o root -g root -m 0644 lib/*.mjs ${path.dirname(scriptPath)}/lib/`,
      2
    );
  }
  const audit = auditRootOwnedChain(scriptPath);
  if (!audit.ok) {
    throw new PatchError(
      `refusing to write root Pacman hook pointing to non-root-secured path:\n` +
        `  ${audit.offender} (uid=${audit.uid}, mode=0${audit.mode})` +
        `\nInstall the script under a root:root 0755 directory such as /usr/local/share/antigravity-uipatch/.`,
      2
    );
  }

  const target = path.resolve(opts.writePath);
  if (opts.dryRun) {
    say(`dry-run: would write Pacman hook to ${target} (script audit passed: ${scriptPath})`);
    return 0;
  }

  atomicWriteFile(target, hookText, { mode: 0o644 });
  say(C.ok(`Wrote Pacman hook to ${target}`));
  return 0;
}

// ---------------------------------------------------------------------------
// 7. Argument Parser & Entrypoint
// ---------------------------------------------------------------------------

const HELP_TEXT = `antigravity-uipatch
Unlock experiment-gated frontend UI in Antigravity Desktop without modifying the Go engine binary.

Usage:
  node antigravity_uipatch.mjs <command> [options]

Commands:
  self-test             Read-only check: ASAR round-trip, ZIP CRC32, anchors & V8 syntax
  install               Apply ASAR hook and extract & patch Web UI (alias: patch)
  sync                  Post-upgrade full sync for Pacman hooks (refreshes backup, hook & Web UI)
  repair                Re-extract & re-patch Web UI from current language_server only
  verify                Show engine CL, hook/UI states, backup pairing & launcher status (alias: status)
  restore               Atomically restore paired pristine app.asar (alias: uninstall)
  extract [dir]         Extract unpatched stock Web UI into a new or empty directory
  pacman-hook           Print (or --write <file>) a root-safe Pacman PostTransaction hook

Options:
  --user <username>     Target desktop account when running as root (or set AGY_TARGET_USER)
  --install-dir <dir>   Antigravity root directory (default: /opt/Antigravity)
  --ui-dir <dir>        Output directory for patched Web UI (default: ~/.local/share/antigravity-externalui)
  --indicator-mode <m>  Context indicator policy: custom (default) or stock
  --script-path <file>  (pacman-hook) Absolute path to root-owned antigravity_uipatch.mjs
  --write <file>        (pacman-hook) Write hook directly to /etc/pacman.d/hooks/...
  --dry-run             Every command: perform all checks, write nothing at all
  --force               (restore) Restore backup even if pairing check fails
  --quiet               (sync) Suppress normal stdout output
  -h, --help            Show this help message
`;

function parseArgs(argv) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseCliArgs({
      args: argv,
      allowPositionals: true,
      options: {
        user: { type: 'string' },
        'install-dir': { type: 'string' },
        'ui-dir': { type: 'string' },
        'indicator-mode': { type: 'string' },
        'script-path': { type: 'string' },
        write: { type: 'string' },
        'dry-run': { type: 'boolean' },
        force: { type: 'boolean' },
        quiet: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (exc) {
    throw new PatchError(exc.message, 2);
  }
  const indicatorMode = values['indicator-mode'] ?? DEFAULT_INDICATOR_MODE;
  if (!INDICATOR_MODES.has(indicatorMode)) {
    throw new PatchError(
      `invalid --indicator-mode ${JSON.stringify(indicatorMode)} (expected custom or stock)`,
      2
    );
  }
  return {
    cmd: positionals[0] ?? null,
    positional: positionals.slice(1),
    user: values.user,
    installDir: values['install-dir'],
    uiDir: values['ui-dir'],
    indicatorMode,
    scriptPath: values['script-path'],
    writePath: values.write,
    dryRun: values['dry-run'] ?? false,
    force: values.force ?? false,
    quiet: values.quiet ?? false,
    help: values.help ?? false,
  };
}

export function main(argv = process.argv.slice(2)) {
  try {
    const opts = parseArgs(argv);
    if (opts.help || !opts.cmd || opts.cmd === 'help') {
      process.stdout.write(HELP_TEXT);
      return 0;
    }

    switch (opts.cmd) {
      case 'self-test':
        return cmdSelfTest(opts);
      case 'install':
      case 'patch':
        return cmdInstallOrSync(opts, { mode: 'install' });
      case 'sync':
        return cmdInstallOrSync(opts, { mode: 'sync' });
      case 'repair':
        return cmdRepair(opts);
      case 'verify':
      case 'status':
        return cmdVerify(opts);
      case 'restore':
      case 'uninstall':
        return cmdRestore(opts);
      case 'extract':
        return cmdExtract(opts, opts.positional[0]);
      case 'pacman-hook':
        return cmdPacmanHook(opts);
      default:
        throw new PatchError(`unknown command "${opts.cmd}". Run with --help for usage.`, 2);
    }
  } catch (exc) {
    if (exc instanceof PatchError) {
      console.error(C.err(`error: ${exc.message}`));
      return exc.exitCode;
    }
    console.error(C.err(`error: ${exc.message}`));
    return 1;
  }
}

const isDirectRun = (() => {
  try {
    return (
      Boolean(process.argv[1]) &&
      import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
    );
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  process.exit(main());
}
