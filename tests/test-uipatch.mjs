#!/usr/bin/env node
/**
 * Offline unit tests for `antigravity-uipatch`.
 *
 * Run:
 *   node --test tests/
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';

import { commitPatchedUi, ensurePairedBackup, readDesktopBundleEnv } from '../antigravity_uipatch.mjs';
import {
  ASAR_HOOK_ANCHOR, asarEntryText, crc32, extractZipToDir, findWebBundleZip,
  listZipEntries, pairsWith, patchAsarBuffer, readAsar, readEntry, readZipEntry, repack,
} from '../lib/archive.mjs';
import {
  ASAR_TARGET, FLAGS, NATIVE_MENDEL_BOOL_FLAGS, NATIVE_MENDEL_STRING_FLAGS,
  PatchError, flexRe, sha256,
} from '../lib/flags.mjs';
import {
  PATCH_CONTEXT_INDICATOR, PATCH_FLAG_PICKER, applyPatches, verifyJsSyntax,
} from '../lib/patches.mjs';
import {
  aggregateSession, createContextIndicator, deriveContextMetrics, parseCallMetrics,
} from '../lib/runtime-indicator.mjs';
import { createMendelRuntime } from '../lib/runtime-mendel.mjs';

const CORTEX_NS = {
  TokenType: {
    UNSPECIFIED: 0, SYSTEM_PROMPT: 1, TOOLS: 2, RULES: 3, MCP_TOOLS: 4,
    SKILLS: 5, SUBAGENTS: 6, CHAT_MESSAGES: 7, WORKFLOWS: 8, PLUGINS: 9, FLOWS: 10,
  },
  CortexStepStatus: { UNSPECIFIED: 0, RUNNING: 2, DONE: 3, ERROR: 7, GENERATING: 8 },
};

function makeSyntheticAsar(files) {
  const header = { files: {} };
  const chunks = [];
  let off = 0;
  for (const [rel, spec] of Object.entries(files)) {
    const parts = rel.split('/');
    let node = header;
    for (const p of parts.slice(0, -1)) {
      node.files[p] ??= { files: {} };
      node = node.files[p];
    }
    const leaf = parts.at(-1);
    if (spec && typeof spec === 'object' && spec.unpacked) {
      node.files[leaf] = { size: spec.size ?? 10, unpacked: true };
      continue;
    }
    const data = Buffer.from(typeof spec === 'string' ? spec : spec.content);
    const entry = { size: data.length, offset: String(off) };
    if (spec?.withIntegrity) {
      const h = sha256(data);
      entry.integrity = { algorithm: 'SHA256', hash: h, blockSize: 4194304, blocks: [h] };
    }
    node.files[leaf] = entry;
    chunks.push(data);
    off += data.length;
  }
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const dataOffset = (16 + json.length + 3) & ~3;
  const head = Buffer.alloc(dataOffset);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(dataOffset - 8, 4);
  head.writeUInt32LE(dataOffset - 12, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return Buffer.concat([head, ...chunks], dataOffset + off);
}

function makeSyntheticZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, content = '', method = 8 } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const sum = crc32(raw);

    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(sum, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(lh, comp);
    cdParts.push(cd);
    offset += lh.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

const SYNTH_BUNDLE = [
  'var _expRef=E.ExperimentWithVariantSchema',
  'async function Ola(a){var b=e,c=e;try{try{let d=c(await b(a.getMendelFlags(Wb(Uia,{})))).experimentConfig?.experiments??[];a={};for(let f of d)f.keyString&&(a[f.keyString]=f);return a}catch(d){c(),console.error("Failed to fetch Mendel flags",d)}}finally{b()}}',
  'var I={};I.TokenType={UNSPECIFIED:0,SYSTEM_PROMPT:1,TOOLS:2,RULES:3,MCP_TOOLS:4,SKILLS:5,SUBAGENTS:6,CHAT_MESSAGES:7,WORKFLOWS:8,PLUGINS:9,FLOWS:10};I.CortexStepStatus={UNSPECIFIED:0,GENERATING:8,RUNNING:2,DONE:3,ERROR:7}',
  'var E1a={startIndex:-50},F1a={startIndex:-1},G1a={startIndex:0,endIndexExclusive:0}',
  'var $7a=a=>({optimisticState:{},trueState:{}}),$B=(a,b)=>{var c=[],{optimisticState:d,trueState:f}=$7a(a);return b.selector(f)}',
  'async function mla(a,b,c){return a.getCascadeTrajectoryGeneratorMetadata(Wb(dia,{cascadeId:b,generatorMetadataOffset:c}))}',
  'var yna=class{constructor(a){this.lsClient=a;this.experimentEnabledProviders=new Map;this.stateProvider={getState:()=>({}),setState:()=>{},dispose:()=>{}};this.flagOverrideSync=new rna(async b=>{var c=e,d=e;try{d(await c(this.lsClient.setMendelFlagOverrides(Wb(yia,{overrides:b}))))}finally{c()}});}get experiments(){return this.stateProvider.getState()}getExperimentEnabled(a){return(a=this.experiments[a])?!a.disabled:!1}getExperimentEnabledProvider(a){var b=this.experimentEnabledProviders.get(a);b||(b=ci(this.stateProvider,c=>(c=c[a])?!c.disabled:!1),this.experimentEnabledProviders.set(a,b));return b}dispose(){wna(this);this.stateProvider.dispose();}}',
  'var svc={getMendelFlags:async()=>g(async w=>{var x=e,y=e;try{let z=y(await x(w.getMendelFlags(Wb(Uia,{}))));return{experimentConfig:z.experimentConfig?{experiments:z.experimentConfig.experiments}:void 0}}finally{x()}})};',
  'var mN=a=>{var b=btb(),c=oLb(a);return(a=b?b[a]:c)?!a.disabled:!1};\nfunction pLb(a){if(a&&!a.disabled&&(a=Number.parseInt(a.payload?.value??"",10),!isNaN(a)))return a}var nN=(a,b)=>{var c=btb(),d=oLb(a);return b};',
  'var fgd=class{constructor(a=window.nativeStorage){this.bridge=a;this.cache=new Map;this.listeners=new Set}async init(){let c=(await this.bridge.getItems())||{};for(let [d,f]of Object.entries(c))this.cache.set(d,f)}notify(a){for(let b of this.listeners)b(a)}get(a,b){return this.cache.get(a)??b}store(a,b){this.cache.set(a,b);this.notify({[a]:b});return this.bridge.updateItems({[a]:b})}onDidChange(a){this.listeners.add(a);return()=>{this.listeners.delete(a)}}};',
  'async function hhd(a){var b=e,c=e;try{if(typeof window!=="undefined"&&window.nativeStorage)try{let f=new fgd(window.nativeStorage);c(await b(f.init()));return{backend:"native-bridge",storageService:f}}catch(f){}return{backend:"web",storageService:null}}finally{b()}}',
  'function EGb({suggestedFlags:a,onAdd:b}){var [c,d]=B.useState("");var r=B.createElement("datalist",{id:"custom-flag-suggestions"},a.map(function(g){return B.createElement("option",{key:g,value:g})}));return B.createElement("div",null,r,B.createElement(Uy,{variant:"outline",size:"sm",disabled:!c.trim(),onClick:function(){}},"Add"))}',
  'function Lyd({conversationId:a}){return "native:"+a}',
  'function _composer(Sc,d){return {portal:nw.createPortal(null,null),contextUsageIndicator:Sc&&d?B.createElement(Lyd,{conversationId:d}):void 0}}',
].join(';\n');

function makeVmContext(overrides = {}) {
  return vm.createContext({
    E: { ExperimentWithVariantSchema: 'SchemaStub' },
    Wb: (_s, init) => ({ ...init }),
    dia: 'GenReqSchema',
    yia: 'OverrideSchema',
    Uia: 'ReqSchema',
    B: { createElement: (type, props) => ({ type, props }) },
    nw: { createPortal: () => null },
    Uy: 'ButtonStub',
    wna: () => {},
    g: (fn) => fn({ getMendelFlags: async () => ({ experimentConfig: { experiments: [] } }) }),
    ci: (_sp, mapper) => ({ evalWith: mapper }),
    btb: () => undefined,
    oLb: () => undefined,
    rna: class { set() {} },
    e: (x) => x,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    window: undefined,
    ...overrides,
  });
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const listeners = new Set();
  return {
    map,
    get: (k) => map.get(k),
    store: (k, v) => {
      map.set(k, v);
      for (const fn of listeners) fn({ [k]: v });
    },
    onDidChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

// ---------------------------------------------------------------------------
// Archive, Backup & CLI Helper Tests
// ---------------------------------------------------------------------------

test('synthetic ASAR round-trips byte-for-byte, isolates replaced entries, and tolerates link nodes', () => {
  const buf = makeSyntheticAsar({
    'a.js': 'aaaa',
    'b.js': { content: 'bbbb', withIntegrity: true },
    'c.js': 'cccc',
    'u.js': { unpacked: true, size: 99 },
  });
  assert.equal(sha256(repack(readAsar(buf), new Map())), sha256(buf));

  const after = readAsar(repack(readAsar(buf), new Map([['b.js', Buffer.from('REPLACED!')]])));
  assert.equal(after.header.files['a.js'].offset, '0');
  assert.equal(after.header.files['c.js'].offset, '8');
  assert.equal('offset' in after.header.files['u.js'], false);
  assert.equal(after.header.files['b.js'].integrity.hash, sha256(Buffer.from('REPLACED!')));
  assert.equal(asarEntryText(after, 'b.js'), 'REPLACED!');

  const header = Buffer.from(JSON.stringify({ files: { 'a.js': { size: 4, offset: '0' }, 'l.js': { link: 'a.js' } } }));
  const off = (16 + header.length + 3) & ~3;
  const head = Buffer.alloc(off);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(off - 8, 4);
  head.writeUInt32LE(off - 12, 8);
  head.writeUInt32LE(header.length, 12);
  header.copy(head, 16);
  const withLink = Buffer.concat([head, Buffer.from('aaaa')]);
  const repacked = readAsar(repack(readAsar(withLink), new Map([['a.js', Buffer.from('NEXT')]])));
  assert.equal(asarEntryText(repacked, 'a.js'), 'NEXT');
  assert.throws(() => readEntry(repacked, 'l.js'), PatchError);
});

test('patchAsarBuffer is idempotent and pairsWith validates build pairing', () => {
  const src = `const args = [\n${ASAR_HOOK_ANCHOR}\nspawn(cmd, args);\n`;
  const pristine = makeSyntheticAsar({ [ASAR_TARGET]: { content: src, withIntegrity: true }, 'x.js': '1' });
  const { buf: patched, changed } = patchAsarBuffer(pristine);
  assert.equal(changed, true);
  assert.equal(patchAsarBuffer(patched).changed, false);
  assert.equal(pairsWith(pristine, pristine), true);
  assert.equal(pairsWith(pristine, patched), true);
  assert.equal(pairsWith(patched, patched), false);
  const other = makeSyntheticAsar({ [ASAR_TARGET]: { content: src, withIntegrity: true }, 'x.js': '2' });
  assert.equal(pairsWith(pristine, other), false);
});

test('ZIP reader handles STORE/DEFLATE, detects CRC32 corruption, rejects path traversal, and skips tzdata', () => {
  const payload = 'console.log("hello");'.repeat(20);
  const zip = makeSyntheticZip([
    { name: 'index.html', content: '<!doctype html>', method: 0 },
    { name: 'sub/main.js', content: payload, method: 8 },
  ]);
  const entries = listZipEntries(zip);
  assert.equal(readZipEntry(zip, entries[0]).toString('utf8'), '<!doctype html>');

  const corrupted = Buffer.from(zip);
  corrupted[42] ^= 0xff;
  assert.throws(() => readZipEntry(corrupted, entries[0]), PatchError);
  assert.throws(() => listZipEntries(makeSyntheticZip([{ name: '../evil.sh', content: 'x', method: 0 }])), PatchError);

  const tzZip = makeSyntheticZip([{ name: 'Asia/Shanghai', content: 'TZif2', method: 0 }]);
  const uiZip = makeSyntheticZip([
    { name: 'index.html', content: '<html></html>', method: 0 },
    { name: 'main.js', content: 'var x=1;', method: 8 },
  ]);
  const fakeElf = Buffer.concat([Buffer.alloc(128, 0x7f), tzZip, Buffer.alloc(64, 0), uiZip, Buffer.alloc(32, 0)]);
  assert.equal(findWebBundleZip(fakeElf)?.offset, 128 + tzZip.length + 64);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uipatch-zip-'));
  try {
    const occupied = path.join(tmp, 'occupied');
    fs.mkdirSync(occupied);
    fs.writeFileSync(path.join(occupied, 'keep.txt'), 'user data');
    assert.throws(() => extractZipToDir(zip, occupied), PatchError);

    const realRoot = path.join(tmp, 'real');
    fs.mkdirSync(realRoot);
    fs.symlinkSync(realRoot, path.join(tmp, 'link'));
    assert.equal(extractZipToDir(zip, path.join(tmp, 'link', 'nested')).files, 2);
    assert.equal(fs.readFileSync(path.join(realRoot, 'nested/sub/main.js'), 'utf8'), payload);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('readDesktopBundleEnv parses standard env assignments and ignores non-env or post-program values', () => {
  assert.equal(readDesktopBundleEnv('[Desktop Entry]\nExec=env AGY_UI_BUNDLE=/a /usr/bin/x %U\n'), '/a');
  assert.equal(readDesktopBundleEnv('Exec=/usr/bin/env "AGY_UI_BUNDLE=/tmp/UI with spaces/a%%b" /usr/bin/x'), '/tmp/UI with spaces/a%b');
  assert.equal(readDesktopBundleEnv('Exec=env AGY_UI_BUNDLE=/a AGY_UI_BUNDLE=/b /usr/bin/x'), '/b');
  assert.equal(readDesktopBundleEnv('Exec=env AGY_UI_BUNDLE=/real /usr/bin/x AGY_UI_BUNDLE=/decoy'), '/real');
  assert.equal(readDesktopBundleEnv('Exec=/usr/bin/x AGY_UI_BUNDLE=/decoy'), null);
  assert.equal(readDesktopBundleEnv('Exec=env -S "A=1" /usr/bin/x'), null);
  assert.equal(readDesktopBundleEnv('[Desktop Entry]\nName=NoExec\n'), null);
});

test('commitPatchedUi removes aside directory after promotion and ensurePairedBackup rejects corrupt backup when hooked', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uipatch-ops-'));
  try {
    const ui = path.join(tmp, 'ui');
    const staging = path.join(tmp, 'staging');
    const old = path.join(tmp, 'old');
    fs.mkdirSync(ui);
    fs.mkdirSync(staging);
    fs.writeFileSync(path.join(ui, 'OLD.txt'), 'old');
    fs.writeFileSync(path.join(staging, 'NEW.txt'), 'new');
    assert.equal(commitPatchedUi({ ui }, { staging, old, meta: { ok: true } }).ok, true);
    assert.equal(fs.readFileSync(path.join(ui, 'NEW.txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(old), false);

    const backup = path.join(tmp, 'backup');
    fs.mkdirSync(backup);
    fs.writeFileSync(path.join(backup, 'app.asar.orig'), 'CORRUPT');
    assert.throws(() => ensurePairedBackup({ backup }, makeSyntheticAsar({ [ASAR_TARGET]: 'x' }), true), PatchError);
    assert.equal(fs.readFileSync(path.join(backup, 'app.asar.orig'), 'utf8'), 'CORRUPT');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Direct Mendel Runtime Unit Tests
// ---------------------------------------------------------------------------

test('createMendelRuntime seeds baseline on empty list, preserves live OAuth list, and clears last-known-good on empty response', () => {
  const rt = createMendelRuntime({
    unlocked: ['enable-developer-mode'],
    nativeBools: [...NATIVE_MENDEL_BOOL_FLAGS, ...FLAGS],
    nativeStrs: NATIVE_MENDEL_STRING_FLAGS,
    mkExp: (k, s) => (s !== undefined ? { keyString: k, disabled: false, payload: { value: s } } : { keyString: k, disabled: false }),
  });

  const gw = new Map(rt.normalizeMendel([]).map((x) => [x.keyString, x]));
  assert.equal(gw.size, NATIVE_MENDEL_BOOL_FLAGS.length + 1 + Object.keys(NATIVE_MENDEL_STRING_FLAGS).length);
  assert.equal(gw.get('enable-developer-mode')?.disabled, false);
  assert.equal(gw.get('enable-hub-builtin-browser')?.disabled, false);
  assert.equal(gw.get('max-media-attachments')?.payload?.value, '15');

  const live = [
    { keyString: 'enable-developer-mode', disabled: true },
    { keyString: 'oauth-only', disabled: false },
  ];
  const liveMap = new Map(rt.normalizeMendel(rt.resolveExperiments(live)).map((x) => [x.keyString, x]));
  assert.equal(liveMap.get('enable-developer-mode')?.disabled, false);
  assert.equal(liveMap.get('oauth-only')?.disabled, false);
  // Error (`undefined`) preserves last-known-good; explicit empty list clears it.
  assert.deepEqual(rt.resolveExperiments(undefined), live);
  assert.deepEqual(rt.resolveExperiments([]), []);
  assert.deepEqual(rt.resolveExperiments(undefined), []);
});

test('createMendelRuntime binds storageService, seeds indicator preference once, notifies immediately, and retries failed hydration', async () => {
  const origWindow = globalThis.window;
  let calls = 0;
  globalThis.window = {
    nativeStorage: {
      getItems: async () => {
        calls += 1;
        if (calls === 1) throw new Error('transient IPC failure');
        return { 'jetski.developer.customFlagOverrides': '{"recovered":true}' };
      },
    },
  };
  try {
    const rt = createMendelRuntime({ unlocked: FLAGS, nativeBools: [], nativeStrs: {}, mkExp: (k) => ({ keyString: k, disabled: false }) });
    await rt.hydrateDevStorage();
    assert.equal(calls, 1);
    assert.equal(rt.hydrateState, 'idle');

    await rt.hydrateDevStorage();
    assert.equal(calls, 2);
    assert.equal(rt.hydrateState, 'done');
    assert.equal(rt.ovr('recovered', false), true);

    const storage = makeMemoryStorage();
    let notifications = 0;
    const dispose = rt.registerNotifier(() => { notifications += 1; });
    rt.bindStorage({ storageService: storage });
    assert.equal(storage.get('contextUsageIndicatorEnabled'), 'true');
    const afterBind = notifications;
    storage.store('jetski.developer.customFlagOverrides', '{"enable-pdf-viewer":false}');
    storage.store('jetski.developer.customFlagOverrides', '{}');
    assert.equal(notifications - afterBind, 2);
    assert.equal(rt.ovr('enable-pdf-viewer', true), true);
    dispose();
    rt.setOvrMap({ 'enable-pdf-viewer': false });
    assert.equal(notifications - afterBind, 2);

    // Explicit user `false` is preserved across re-bind.
    storage.store('contextUsageIndicatorEnabled', 'false');
    createMendelRuntime({ unlocked: FLAGS, nativeBools: [], nativeStrs: {}, mkExp: (k) => ({ keyString: k }) }).bindStorage({ storageService: storage });
    assert.equal(storage.get('contextUsageIndicatorEnabled'), 'false');
  } finally {
    globalThis.window = origWindow;
  }
});

// ---------------------------------------------------------------------------
// Direct Context Indicator Metrics & Component Tests
// ---------------------------------------------------------------------------

test('parseCallMetrics handles total cache denominator, post-stream startedAt fallback, and attempt-based retryInfos', () => {
  const md = {
    createdAt: { seconds: 100n, nanos: 0 },
    viewableAt: { seconds: 101n, nanos: 600000000 },
    finishedGeneratingAt: { seconds: 104n, nanos: 220000000 },
    startedAt: { seconds: 104n, nanos: 220000000 }, // stamped at completion by executor
  };
  const rec = parseCallMetrics(
    {
      retries: 0,
      retryInfos: [{ usage: {} }], // 1 attempt = 0 retries
      usage: { inputTokens: 6505n, cacheReadTokens: 637555n, outputTokens: 379n, thinkingOutputTokens: 149n },
    },
    { status: 3, metadata: md },
    null,
    '',
    5,
    7
  );
  assert.equal(rec.totIn, 644060);
  assert.equal(rec.respTok, 230);
  assert.equal(rec.retries, 0);
  assert.ok(Math.abs(rec.ttftSec - 1.6) < 1e-6);
  assert.ok(Math.abs(rec.durSec - 4.22) < 1e-6);
  assert.ok(Math.abs(rec.inTps - 644060 / 1.6) < 1e-3);
  assert.ok(Math.abs(rec.outTps - 379 / 2.62) < 1e-3);
});

test('deriveContextMetrics aggregates token groups, caches timing across in-flight generation, and pairs only timed calls', () => {
  assert.equal(deriveContextMetrics(undefined, null, CORTEX_NS), null);
  assert.equal(deriveContextMetrics({ contextWindowUsage: { estimatedTokensUsed: 0, maxContextTokens: 1000 } }, null, CORTEX_NS), null);

  const timingMap = Object.create(null);
  const turn1 = {
    stepIndices: [2],
    metadata: {
      case: 'chatModel',
      value: { usage: { inputTokens: 50000n, cacheReadTokens: 450000n, outputTokens: 5000n, thinkingOutputTokens: 3000n } },
    },
  };
  const turn2 = {
    stepIndices: [5],
    metadata: {
      case: 'chatModel',
      value: { retries: 2, usage: { inputTokens: 10000n, cacheReadTokens: 90000n, outputTokens: 400n, thinkingOutputTokens: 100n } },
    },
  };
  const baseState = {
    conversationId: 'c1',
    contextWindowUsage: {
      lastStepIndex: 5,
      estimatedTokensUsed: 241620,
      maxContextTokens: 983040,
      tokenGroups: [{ type: 1, numTokens: 24800 }, { type: 3, numTokens: 4000 }, { type: 5, numTokens: 2400 }, { type: 7, numTokens: 178400 }],
    },
    trajectorySlice: {
      stepsInSlice: [
        { status: 7, metadata: { sourceTrajectoryStepInfo: { stepIndex: 4 } }, step: { case: 'errorMessage', value: { error: '429' } } },
        {
          status: 3,
          metadata: { sourceTrajectoryStepInfo: { stepIndex: 5 }, createdAt: { seconds: 500n, nanos: 0 }, viewableAt: { seconds: 502n, nanos: 0 }, finishedGeneratingAt: { seconds: 506n, nanos: 0 } },
          step: { case: 'plannerResponse' },
        },
      ],
      generatorMetadatasInSlice: [turn1, turn2],
    },
  };
  const res = deriveContextMetrics(baseState, null, CORTEX_NS, timingMap);
  assert.deepEqual(res.groups, [['System', 24800], ['Rules/Skills', 6400]]);
  assert.equal(res.t.stepIdx, 5);
  assert.equal(res.s.count, 3);
  assert.equal(res.s.errs, 1);
  assert.equal(res.s.retries, 2);
  assert.equal(res.s.inTps, 100000 / 2.0);
  assert.equal(res.s.outTps, 400 / 4.0);

  // In-flight turn keeps previous Last Turn snapshot & cached timing, while checkpoint flips approx.
  const duringGen = deriveContextMetrics(
    {
      ...baseState,
      contextWindowUsage: { lastStepIndex: 5, estimatedTokensUsed: 800000, maxContextTokens: 983040 },
      trajectorySlice: {
        stepsInSlice: [
          { status: 3, metadata: { sourceTrajectoryStepInfo: { stepIndex: 6 } }, step: { case: 'checkpoint', value: { intentOnly: false } } },
          { status: 8, metadata: { sourceTrajectoryStepInfo: { stepIndex: 8 } }, step: { case: 'plannerResponse' } },
        ],
        generatorMetadatasInSlice: [turn1, turn2, { stepIndices: [8], metadata: { case: 'chatModel', value: {} } }],
      },
    },
    null,
    CORTEX_NS,
    timingMap
  );
  assert.equal(duringGen.isWarn, true);
  assert.equal(duringGen.approx, true);
  assert.equal(duringGen.generating, true);
  assert.equal(duringGen.t.outTok, 400);
  assert.equal(duringGen.t.ttftSec, 2.0);
  assert.equal(aggregateSession([]), null);
});

test('createContextIndicator keeps hook count invariant, renders telemetry matrices, and persists t/s pin mode', () => {
  const storage = makeMemoryStorage();
  const origDoc = globalThis.document;
  globalThis.document = { body: {} };
  let convState;
  const states = [];
  const refs = [];
  let cursor = 0;
  const mockReact = {
    Fragment: 'Fragment',
    useState: (init) => {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef: (init) => (refs[cursor++] ??= { current: init }),
    useMemo: (fn) => (cursor++, fn()),
    useEffect: () => { cursor++; },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
  };
  const find = (n, pred) => (!n || typeof n !== 'object' ? [] : [...(pred(n) ? [n] : []), ...(n.children?.flatMap((c) => find(c, pred)) ?? [])]);
  const text = (n) => (typeof n === 'string' || typeof n === 'number' ? String(n) : (n?.children ? n.children.map(text).join('') : ''));
  const render = (Comp) => { cursor = 0; return { tree: Comp({ conversationId: 'c1' }), hooks: cursor }; };

  try {
    const { Indicator } = createContextIndicator({
      R: mockReact,
      portalNs: { createPortal: (el) => el },
      useConvState: (_id, sel) => sel.selector(convState),
      cortexNs: CORTEX_NS,
      pbCreateGen: (_s, init) => init,
      genMetaReqSchema: 'S',
      getStorage: () => storage,
    });
    const empty = render(Indicator);
    assert.equal(empty.tree, null);

    convState = {
      agentState: {
        conversationId: 'c1',
        contextWindowUsage: { lastStepIndex: 1, estimatedTokensUsed: 250000, maxContextTokens: 1000000 },
        trajectorySlice: {
          stepsInSlice: [],
          generatorMetadatasInSlice: [
            { stepIndices: [1], error: 'boom', metadata: { case: 'chatModel', value: { timeToFirstToken: { seconds: 1n, nanos: 0 }, streamingDuration: { seconds: 62n, nanos: 0 }, retries: 2, usage: { inputTokens: 100n, cacheReadTokens: 299900n, outputTokens: 1500n } } } },
            { stepIndices: [3], metadata: { case: 'chatModel', value: { timeToFirstToken: { seconds: 1n, nanos: 0 }, streamingDuration: { seconds: 2n, nanos: 0 }, usage: { inputTokens: 20000n, cacheReadTokens: 180000n, outputTokens: 150n } } } },
          ],
        },
      },
    };
    const closed = render(Indicator);
    assert.equal(closed.hooks, empty.hooks);
    const trig = find(closed.tree, (n) => n.props['data-testid'] === 'agy-context-usage-indicator')[0];
    assert.equal(text(trig), '25%');

    trig.props.onClick();
    states[3] = { position: 'fixed', zIndex: 9999, right: '16px', bottom: '48px' };
    const opened = render(Indicator);
    assert.equal(opened.hooks, empty.hooks);
    const dlg = find(opened.tree, (n) => n.props.role === 'dialog')[0];
    const dlgText = text(dlg);
    assert.ok(dlgText.includes('200.0K t/s') && dlgText.includes('75.0 t/s') && dlgText.includes('90.0%') && dlgText.includes('96.0%'));
    assert.ok(dlgText.includes('! 1 error') && dlgText.includes('\u21bb 2 retries'));

    const btn = (tree, label) => find(tree, (n) => n.type === 'button' && text(n) === label)[0];
    btn(dlg, 'Turn').props.onClick();
    assert.equal(storage.get('agy.uipatch.indicatorPinTps'), 'turn');
    assert.equal(text(find(render(Indicator).tree, (n) => n.props['data-testid'] === 'agy-context-usage-indicator')[0]), '25% \u00b7 75 t/s');
    btn(dlg, 'Avg').props.onClick();
    const avgTree = render(Indicator).tree;
    assert.equal(text(find(avgTree, (n) => n.props['data-testid'] === 'agy-context-usage-indicator')[0]), '25% \u00b7 26 t/s');
    btn(avgTree, 'Off').props.onClick();
    assert.equal(text(find(render(Indicator).tree, (n) => n.props['data-testid'] === 'agy-context-usage-indicator')[0]), '25%');
  } finally {
    globalThis.document = origDoc;
  }
});

// ---------------------------------------------------------------------------
// Patch Pipeline, Anchor Resilience & Serialized VM Integration Smoke Tests
// ---------------------------------------------------------------------------

test('applyPatches transforms all 5 sites, passes V8 syntax check, rejects double-patching, and honors stock/fail-closed modes', () => {
  const { output, results } = applyPatches(`${SYNTH_BUNDLE};function tail(){return 7}`, { flags: FLAGS });
  assert.equal(results.length, 5);
  assert.equal(results[4].mode, 'enhanced-override');
  assert.equal(output.includes('custom-flag-suggestions'), false);
  assert.ok(output.includes('agy-flag-picker-listbox') && output.includes('__AgyContextIndicator'));
  assert.ok(output.endsWith(';function tail(){return 7}'));
  assert.doesNotThrow(() => verifyJsSyntax(output));
  assert.throws(() => applyPatches('function unrelated(){}'), PatchError);
  assert.throws(() => applyPatches(output), PatchError);

  assert.equal(applyPatches(SYNTH_BUNDLE, { indicatorMode: 'stock' }).results[4].mode, 'stock-native');
  const broken = SYNTH_BUNDLE.replace('optimisticState:d,trueState:f', 'renamed:d');
  assert.throws(() => applyPatches(broken, { indicatorMode: 'custom' }), (e) => e instanceof PatchError && e.exitCode === 3);
  assert.throws(() => applyPatches(SYNTH_BUNDLE, { indicatorMode: 'polyfill' }), (e) => e instanceof PatchError && e.exitCode === 2);

  const trickyPicker = 'function EGb({suggestedFlags:a,onAdd:b}){return B.createElement("div",null,"{",B.createElement(Uy,{variant:"outline",size:"sm"},"Add"))};function end(){return 1}';
  assert.ok(applyPatches(trickyPicker, { patches: [PATCH_FLAG_PICKER] }).output.endsWith(';function end(){return 1}'));
});

test('structural anchors survive identifier re-minification, line wraps, and coalesced var declarators', () => {
  const reminified = SYNTH_BUNDLE
    .replace(/\bOla\b/g, 'Zza').replace(/\bWb\b/g, 'mkPb').replace(/\bUia\b/g, 'ReqPb')
    .replace(/\bE\.ExperimentWithVariantSchema\b/g, '$$P9.ExperimentWithVariantSchema')
    .replace(/\bI\./g, '$$CxPb.').replace(/var I=\{\}/g, 'var $$CxPb={}')
    .replace(/\$7a/g, '$$OptHook').replace(/\$B/g, '$$ConvHook')
    .replace(/\bE1a\b/g, '$$StepSl').replace(/\bF1a\b/g, '$$GenSl').replace(/\bG1a\b/g, '$$ExecSl')
    .replace(/\bdia\b/g, '$$GenReqPb').replace(/\bnw\./g, '$$PortalNs.').replace(/getExperimentEnabled\(/g, 'syncR(')
    .replace(/\bci\b/g, 'mapSt').replace(/\brna\b/g, 'SyncQ').replace(/\byia\b/g, 'OvrPb')
    .replace(/\bwna\b/g, 'stopT').replace(/\bmN\b/g, 'secB').replace(/\bnN\b/g, 'secI')
    .replace(/\bbtb\b/g, 'scopeFn').replace(/\boLb\b/g, 'secCache').replace(/\bhhd\b/g, 'initStore')
    .replace(/\bfgd\b/g, 'StoreImpl').replace(/\bEGb\b/g, 'FlagCombo').replace(/\bLyd\b/g, 'NativeInd')
    .replace(/\bB\./g, '$$ReactNs.').replace(/\bUy\b/g, 'OutlineBtn');
  const rem = applyPatches(reminified, { flags: FLAGS });
  assert.ok(rem.output.includes('async function Zza(a)') && rem.output.includes('$GenSl={startIndex:0}'));
  assert.doesNotThrow(() => verifyJsSyntax(rem.output));

  const wrapped = SYNTH_BUNDLE
    .replace('experimentConfig?.experiments??[]', 'experimentConfig?.\nexperiments??\n[]')
    .replace('z.experimentConfig?{experiments:', 'z.experimentConfig?\n{experiments:')
    .replace('var mN=a=>{', 'var ZPb=null,aQb=a=>oLb(a),mN=a=>\n{')
    .replace('contextUsageIndicator:Sc&&d?', 'contextUsageIndicator:\nSc&&d?\n')
    .replace('F1a={startIndex:-1}', 'F1a={startIndex:\n-1}');
  const wr = applyPatches(wrapped, { flags: FLAGS });
  assert.ok(wr.output.includes(',mN=a=>{') && wr.output.includes('F1a={startIndex:\n0}'));
  assert.doesNotThrow(() => verifyJsSyntax(wr.output));

  const quoted = flexRe(String.raw`console \. error \( "Failed to fetch" , d \)`);
  assert.equal(quoted.test('console.\nerror("Failed to fetch",\nd)'), true);
  assert.equal(quoted.test('console.error("Failedtofetch",d)'), false);
  assert.equal(flexRe(String.raw`var\s+c = \[ \] , x = [A-Za-z0-9_$]+ \( a \)`).test('var c=[\n],x=\nfoo(a)'), true);
});

test('structural anchors preserve provider hook adapters and context-scoped secondary readers', () => {
  const latest = SYNTH_BUNDLE
    .replace(
      'var yna=class{constructor(a){this.lsClient=a;this.experimentEnabledProviders=new Map;this.stateProvider={getState:()=>({}),setState:()=>{},dispose:()=>{}};this.flagOverrideSync=new rna(async b=>{var c=e,d=e;try{d(await c(this.lsClient.setMendelFlagOverrides(Wb(yia,{overrides:b}))))}finally{c()}});}',
      'var yna=class{constructor(a,b){this.lsClient=a;this.experimentEnabledProviders=new Map;this.stateProvider={getState:()=>({}),setState:()=>{},dispose:()=>{}};this.flagOverrideSync=new rna(async c=>{var d=e,f=e;try{f(await d(this.lsClient.setMendelFlagOverrides(Wb(yia,{overrides:c}))))}finally{d()}},b?.onFlagOverridesApplied);}'
    )
    .replace(
      'var mN=a=>{var b=btb(),c=oLb(a);return(a=b?b[a]:c)?!a.disabled:!1};\nfunction pLb(a){if(a&&!a.disabled&&(a=Number.parseInt(a.payload?.value??"",10),!isNaN(a)))return a}var nN=(a,b)=>{var c=btb(),d=oLb(a);return b};',
      'var DO=a=>{var b=(0,H.useContext)(oI)?.scope?.experiments,c=(b?void 0:N3b())?.getExperimentEnabledProvider(a);c=O3b(c)??!1;return b?(a=b[a])?!a.disabled:!1:c},EO=(a,b)=>{var c=(0,H.useContext)(oI)?.scope?.experiments,d=(c?void 0:N3b())?.getExperimentProvider(a);d=O3b(d);a:{if((a=c?c[a]:d)&&!a.disabled&&(a=Number.parseInt(a.payload?.value??"",10),!isNaN(a)))break a;a=void 0}return a??b};'
    )
    .replace(
      'async function hhd(a){var b=e,c=e;try{if(typeof window!=="undefined"&&window.nativeStorage)try{let f=new fgd(window.nativeStorage);c(await b(f.init()));return{backend:"native-bridge",storageService:f}}catch(f){}return{backend:"web",storageService:null}}finally{b()}}',
      'async function k3e(a,b){var c=e,d=e;try{if(typeof window!=="undefined"&&window.nativeStorage)try{let f=new fgd(window.nativeStorage);d(await c(f.init()));return{backend:"native-bridge",storageService:f}}catch(f){}return{backend:"web",storageService:null}}finally{c()}}'
    );
  const { output, results } = applyPatches(latest, { flags: FLAGS });
  assert.equal(results.length, 5);
  assert.ok(output.includes(',b?.onFlagOverridesApplied);'));
  assert.ok(output.includes('return __agy.ovr(a,b?(a=b[a])?!a.disabled:!1:c)'));
  assert.ok(output.includes('async function k3e(a,b){return __agy.bindStorage(await __agyRawStorageInit(a,b))}async function __agyRawStorageInit(a,b){'));
  assert.doesNotThrow(() => verifyJsSyntax(output));
});

test('serialized bundle runs end-to-end inside V8 vm with live overrides, storage bridge, and stable indicator identity', async () => {
  const { output } = applyPatches(SYNTH_BUNDLE, { flags: FLAGS });
  assert.throws(() => PATCH_CONTEXT_INDICATOR.apply(output), PatchError);

  const disk = {};
  let scopeMap;
  let setStateCalls = 0;
  let resolveRpc;
  const ctx = makeVmContext({
    btb: () => scopeMap,
    oLb: (k) => (k === 'jetski-generative-ui' ? { keyString: k, disabled: false } : undefined),
    rna: class {
      constructor(fn) { this.run = fn; }
      set(m) { return this.run(m); }
    },
    window: {
      nativeStorage: {
        getItems: async () => ({ ...disk }),
        updateItems: async (ch) => { Object.assign(disk, ch); },
      },
    },
  });
  vm.runInContext(output, ctx);

  const { storageService } = await ctx.hhd({});
  assert.equal(disk.contextUsageIndicatorEnabled, 'true');
  await storageService.store('jetski.developer.customFlagOverrides', '{"jetski-generative-ui":false}');
  assert.equal(ctx.mN('jetski-generative-ui'), false);
  scopeMap = { 'jetski-generative-ui': { disabled: false } };
  assert.equal(ctx.mN('jetski-generative-ui'), false);

  const secRes = await ctx.svc.getMendelFlags();
  assert.ok(secRes.experimentConfig.experiments.some((x) => x.keyString === 'enable-developer-mode'));
  assert.ok((await ctx.Ola({ getMendelFlags: async () => ({ experimentConfig: { experiments: [] } }) }))['enable-hub-builtin-browser']);

  const provider = new ctx.yna({ setMendelFlagOverrides: () => new Promise((r) => { resolveRpc = r; }) });
  provider.stateProvider = { getState: () => ({}), setState: () => { setStateCalls += 1; }, dispose: () => {} };
  const reactive = provider.getExperimentEnabledProvider('enable-ui-sidecars');
  const pending = provider.flagOverrideSync.set({ 'enable-ui-sidecars': false });
  assert.equal(reactive.evalWith({ 'enable-ui-sidecars': { disabled: false } }), false);
  assert.ok(setStateCalls >= 1);
  resolveRpc({});
  await pending;
  const beforeDispose = setStateCalls;
  provider.dispose();
  ctx.__agy.setOvrMap({ 'enable-ui-sidecars': true });
  assert.equal(setStateCalls, beforeDispose);

  const r1 = ctx._composer(true, 'c1').contextUsageIndicator;
  const r2 = ctx._composer(true, 'c1').contextUsageIndicator;
  assert.equal(r1.type, ctx.__agyCtxBinding.Indicator);
  assert.equal(r1.type, r2.type);
  assert.equal(typeof ctx.__agyCtxBinding._derive, 'function');
  assert.equal(ctx.__agyCtxBinding._derive(undefined), null);
});
