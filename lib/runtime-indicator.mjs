/**
 * Clean-room Context Window & Inference Telemetry indicator injected into `main.js`.
 * Helpers listed in `RUNTIME_FNS` are serialized via `.toString()` inside an IIFE,
 * so they must only reference parameters, built-ins, or fellow `RUNTIME_FNS`.
 */

function num(v) {
  if (typeof v === 'bigint') return Number(v);
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v ? Number(v) : 0);
  return Number.isFinite(n) ? n : 0;
}

function durSec(d) {
  if (!d || typeof d !== 'object') return 0;
  const s = num(d.seconds) + num(d.nanos) / 1e9;
  return s > 0 && Number.isFinite(s) ? s : 0;
}

function tsMs(t) {
  if (!t || typeof t !== 'object') return 0;
  const ms = num(t.seconds) * 1e3 + num(t.nanos) / 1e6;
  return ms > 0 && Number.isFinite(ms) ? ms : 0;
}

function fmtK(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtExact(n) {
  return Math.round(n).toLocaleString('en-US');
}

function fmtPct(part, tot) {
  if (tot <= 0 || part <= 0) return '0.0%';
  const p = (part / tot) * 100;
  return p < 0.1 ? '<0.1%' : `${p.toFixed(1)}%`;
}

function fmtCachePct(cacheRead, totIn) {
  if (!(totIn > 0)) return '\u2014';
  if (!(cacheRead > 0)) return '0.0%';
  if (cacheRead >= totIn) return '100.0%';
  const p = (cacheRead / totIn) * 100;
  if (p < 0.1) return '<0.1%';
  return p >= 99.95 ? '99.9%' : `${p.toFixed(1)}%`;
}

function fmtDur(s, approxPrefix) {
  if (!(s > 0) || !Number.isFinite(s)) return '\u2014';
  const pre = approxPrefix ? '~' : '';
  if (s >= 3599.5) {
    let h = Math.floor((s + 0.5) / 3600);
    let rem = Math.round(((s + 0.5) % 3600) / 60);
    if (rem >= 60) { h += 1; rem = 0; }
    return `${pre}${h}h ${rem < 10 ? '0' : ''}${rem}m`;
  }
  if (s >= 59.95) {
    let m = Math.floor((s + 0.05) / 60);
    let sec = Math.round(s % 60);
    if (sec >= 60) { m += 1; sec = 0; }
    return `${pre}${m}m ${sec < 10 ? '0' : ''}${sec}s`;
  }
  return `${pre}${s < 10 ? s.toFixed(2) : s.toFixed(1)}s`;
}

function fmtTps(tps) {
  if (!(tps > 0) || !Number.isFinite(tps)) return '\u2014';
  if (tps >= 1e6) return `${(tps / 1e6).toFixed(2)}M t/s`;
  if (tps >= 1e3) return `${(tps / 1e3).toFixed(1)}K t/s`;
  return `${tps.toFixed(1)} t/s`;
}

function extractErrStr(e) {
  if (!e) return '';
  if (typeof e === 'string') return e;
  if (typeof e === 'object') {
    if (typeof e.userErrorMessage === 'string' && e.userErrorMessage) return e.userErrorMessage;
    if (typeof e.shortError === 'string' && e.shortError) return e.shortError;
    if (typeof e.message === 'string' && e.message) return e.message;
    if (e.error) return extractErrStr(e.error);
  }
  return 'Generation failed';
}

// `plannerResponse.metadata.startedAt` is stamped on completion; fall back to `createdAt`.
function stepStartMs(md, msFirst, msEnd) {
  if (!md) return 0;
  const c = tsMs(md.createdAt);
  const s = tsMs(md.startedAt);
  if (s > 0 && (msFirst === 0 || s < msFirst) && (msEnd === 0 || s < msEnd)) return s;
  return c || s;
}

function stepIdxOf(st, fallback) {
  const idx = st.metadata?.sourceTrajectoryStepInfo?.stepIndex;
  return idx !== undefined ? num(idx) : fallback;
}

function getBounded(store, order, limit, cid, create) {
  const k = String(cid || '');
  if (!k) return null;
  if (!store[k]) {
    store[k] = create();
    order.push(k);
    if (order.length > limit) delete store[order.shift()];
  }
  return store[k];
}

export function parseCallMetrics(cm, pr, tm, genErr, stepIdx, errStatus) {
  const md = pr?.metadata;
  const u = cm?.usage || md?.modelUsage || null;
  const uncachedIn = num(u?.inputTokens);
  const cacheRead = num(u?.cacheReadTokens);
  const cacheWrite = num(u?.cacheWriteTokens);
  // Backend stores `inputTokens` excluding cache read/write; sum all three for true prompt size.
  const totIn = uncachedIn + cacheRead + cacheWrite;
  let outTok = num(u?.outputTokens);
  const thinkTok = num(u?.thinkingOutputTokens);
  let respTok = num(u?.responseOutputTokens);
  if (outTok === 0 && (thinkTok > 0 || respTok > 0)) outTok = thinkTok + respTok;
  if (respTok === 0 && outTok > thinkTok) respTok = outTok - thinkTok;

  const cmTtft = durSec(cm?.timeToFirstToken);
  const cmStream = durSec(cm?.streamingDuration);
  const tFirst = tm ? tm.tFirst : (md ? tsMs(md.viewableAt) : 0);
  const tEnd = tm ? tm.tEnd : (md ? (tsMs(md.finishedGeneratingAt) || tsMs(md.lastCompletedChunkAt) || tsMs(md.completedAt)) : 0);
  const tStart = tm ? tm.tStart : stepStartMs(md, tFirst, tEnd);
  const ttft = cmTtft > 0 ? cmTtft : (tStart > 0 && tFirst > tStart ? (tFirst - tStart) / 1e3 : 0);
  let sSec = 0;
  if (cmStream > 0) sSec = cmStream;
  else if (tFirst > 0 && tEnd > tFirst) sSec = (tEnd - tFirst) / 1e3;
  else if (!(ttft > 0) && tStart > 0 && tEnd > tStart) sSec = (tEnd - tStart) / 1e3;
  let dur = 0;
  if (cmTtft > 0 && cmStream > 0) dur = cmTtft + cmStream;
  else if (tStart > 0 && tEnd > tStart) dur = (tEnd - tStart) / 1e3;
  else dur = ttft > 0 && sSec > 0 ? ttft + sSec : (sSec || ttft);

  const hasCache = Boolean(u && (totIn > 0 || cacheRead > 0 || u.cacheReadTokens !== undefined));
  const rInfos = Array.isArray(cm?.retryInfos) ? cm.retryInfos : (Array.isArray(md?.retryInfos) ? md.retryInfos : []);
  // `retryInfos` counts total attempts (1 entry = 0 retries); prefer explicit `cm.retries`.
  const retries = num(cm?.retries) > 0 ? num(cm.retries) : (rInfos.length > 1 ? rInfos.length - 1 : 0);
  const retryWaitSec = rInfos.reduce((sum, r) => sum + durSec(r?.waitTime), 0);
  const stepErr = tm ? tm.err : (pr && (pr.status === errStatus || pr.error) ? extractErrStr(pr.error || 'Generation failed') : '');
  const errMsg = genErr || stepErr;
  const errs = errMsg ? 1 : 0;
  if (!(totIn > 0 || outTok > 0 || ttft > 0 || dur > 0 || hasCache || retries > 0 || errs > 0)) return null;

  return {
    stepIdx,
    inTps: totIn > 0 && ttft > 0.01 ? totIn / ttft : 0,
    ttftSec: ttft,
    outTps: outTok > 0 && sSec > 0.02 ? outTok / sSec : 0,
    sSec,
    durSec: dur,
    uncachedIn,
    cacheRead,
    cacheWrite,
    totIn,
    hasCache,
    cachePct: totIn > 0 ? (cacheRead / totIn) * 100 : null,
    respTok,
    outTok,
    thinkTok,
    retries,
    retryWaitSec,
    errs,
    errMsg,
  };
}

export function aggregateSession(calls) {
  if (calls.length === 0) return null;
  const s = {
    count: calls.length, uncachedIn: 0, cacheRead: 0, cacheWrite: 0, totIn: 0, hasCache: false,
    respTok: 0, outTok: 0, thinkTok: 0, retries: 0, retryWaitSec: 0, errs: 0, errMsg: '',
    timedTtftCount: 0, timedStreamCount: 0, timedDurCount: 0, totalDurSec: 0,
  };
  let sumTtft = 0;
  let pairedIn = 0;
  let pairedTtft = 0;
  let pairedOut = 0;
  let pairedStream = 0;
  for (const c of calls) {
    s.uncachedIn += c.uncachedIn;
    s.cacheRead += c.cacheRead;
    s.cacheWrite += c.cacheWrite;
    s.totIn += c.totIn;
    if (c.hasCache) s.hasCache = true;
    s.respTok += c.respTok;
    s.outTok += c.outTok;
    s.thinkTok += c.thinkTok;
    s.retries += c.retries;
    s.retryWaitSec += c.retryWaitSec;
    s.errs += c.errs;
    if (c.errMsg) s.errMsg = c.errMsg;
    if (c.ttftSec > 0.01) {
      s.timedTtftCount += 1;
      sumTtft += c.ttftSec;
      if (c.totIn > 0) { pairedIn += c.totIn; pairedTtft += c.ttftSec; }
    }
    if (c.sSec > 0.02 && c.outTok > 0) {
      s.timedStreamCount += 1;
      pairedOut += c.outTok;
      pairedStream += c.sSec;
    }
    if (c.durSec > 0) {
      s.timedDurCount += 1;
      s.totalDurSec += c.durSec;
    }
  }
  return {
    ...s,
    inTps: pairedIn > 0 && pairedTtft > 0.01 ? pairedIn / pairedTtft : 0,
    ttftSec: s.timedTtftCount > 0 ? sumTtft / s.timedTtftCount : 0,
    outTps: pairedOut > 0 && pairedStream > 0.02 ? pairedOut / pairedStream : 0,
    durSec: s.timedDurCount > 0 ? s.totalDurSec / s.timedDurCount : 0,
    cachePct: s.totIn > 0 ? (s.cacheRead / s.totIn) * 100 : null,
  };
}

export function deriveContextMetrics(agentState, rpcGens, cortexNs, timingMap = null) {
  const cwu = agentState?.contextWindowUsage;
  if (!cwu) return null;
  const used = num(cwu.estimatedTokensUsed);
  const max = num(cwu.maxContextTokens);
  if (max <= 0 || used <= 0) return null;

  const { TokenType: TT, CortexStepStatus: CS } = cortexNs;
  let rawChat = 0;
  const buckets = { System: 0, Tools: 0, MCP: 0, 'Rules/Skills': 0, 'Agents/Plugins': 0, Other: 0 };
  for (const g of Array.isArray(cwu.tokenGroups) ? cwu.tokenGroups : []) {
    const gn = num(g?.numTokens);
    if (gn <= 0) continue;
    const gt = g.type;
    if (gt === TT.CHAT_MESSAGES) rawChat += gn;
    else if (gt === TT.SYSTEM_PROMPT) buckets.System += gn;
    else if (gt === TT.TOOLS) buckets.Tools += gn;
    else if (gt === TT.MCP_TOOLS) buckets.MCP += gn;
    else if (gt === TT.RULES || gt === TT.SKILLS || gt === TT.WORKFLOWS) buckets['Rules/Skills'] += gn;
    else if (gt === TT.SUBAGENTS || gt === TT.PLUGINS || gt === TT.FLOWS) buckets['Agents/Plugins'] += gn;
    else buckets.Other += gn;
  }
  const chat = Math.min(used, Math.max(0, rawChat));
  const frac = Math.min(1, Math.max(0, used / max));
  const groups = Object.entries(buckets).filter(([, v]) => v > 0);

  const slice = agentState.trajectorySlice;
  const steps = Array.isArray(slice?.stepsInSlice) ? slice.stepsInSlice : [];
  const totalStepsLen = num(slice?.totalStepsLength);
  const rawStart = slice?.stepsSlice?.startIndex !== undefined ? num(slice.stepsSlice.startIndex) : 0;
  const sliceStart = rawStart < 0 ? Math.max(0, totalStepsLen + rawStart) : rawStart;
  const lastStepIdx = num(cwu.lastStepIndex);
  const isActive = (st) => st.status === CS.GENERATING || st.status === CS.RUNNING;
  let approx = Boolean(cwu.estimatedAfterCompaction);
  let isGenerating = false;
  const stepByIdx = Object.create(null);

  for (let k = steps.length - 1; k >= 0; k -= 1) {
    const st = steps[k];
    if (!st) continue;
    const sIdx = stepIdxOf(st, sliceStart + k);
    stepByIdx[sIdx] = st;
    if (!approx && sIdx >= lastStepIdx && st.step?.case === 'checkpoint' && st.status === CS.DONE && !st.step.value?.intentOnly) {
      approx = true;
    }
    if (st.step?.case !== 'plannerResponse') continue;
    if (isActive(st)) {
      isGenerating = true;
    } else if (timingMap && st.metadata) {
      const md = st.metadata;
      const ms1 = tsMs(md.viewableAt);
      const ms2 = tsMs(md.finishedGeneratingAt) || tsMs(md.lastCompletedChunkAt) || tsMs(md.completedAt);
      const ms0 = stepStartMs(md, ms1, ms2);
      const err = st.status === CS.ERROR || st.error ? extractErrStr(st.error || 'Generation failed') : '';
      if (ms1 > ms0 || ms2 > ms0 || err) timingMap[sIdx] = { tStart: ms0, tFirst: ms1, tEnd: ms2, err };
    }
  }

  const sliceGens = Array.isArray(slice?.generatorMetadatasInSlice) ? slice.generatorMetadatasInSlice : [];
  const gens = Array.isArray(rpcGens) && rpcGens.length > 0 ? rpcGens : sliceGens;
  const covered = Object.create(null);
  const calls = [];
  for (const item of gens) {
    const cm = item?.metadata?.case === 'chatModel' ? item.metadata.value : item?.chatModel;
    const genErr = extractErrStr(item?.error);
    if (!cm && !genErr) continue;
    let pr = null;
    let tm = null;
    let hintIdx = -1;
    for (const rawIdx of Array.isArray(item.stepIndices) ? item.stepIndices : []) {
      const idx = num(rawIdx);
      covered[idx] = true;
      if (hintIdx < 0 || idx > hintIdx) hintIdx = idx;
      const cand = stepByIdx[idx];
      if (cand?.step?.case === 'plannerResponse') { pr = cand; tm = timingMap?.[idx] ?? null; break; }
      if (!pr && cand) pr = cand;
      if (!tm && timingMap?.[idx]) tm = timingMap[idx];
    }
    const stepActive = Boolean(pr && isActive(pr));
    const hasUsage = Boolean(cm?.usage && (num(cm.usage.outputTokens) > 0 || num(cm.usage.inputTokens) > 0 || num(cm.usage.cacheReadTokens) > 0));
    if (stepActive && !hasUsage && !genErr) { isGenerating = true; continue; }
    const rec = parseCallMetrics(cm, stepActive ? null : pr, tm, genErr, hintIdx, CS.ERROR);
    if (rec) calls.push(rec);
  }

  let addedFallback = false;
  for (let p = 0; p < steps.length; p += 1) {
    const pst = steps[p];
    if (!pst?.step) continue;
    const pIdx = stepIdxOf(pst, sliceStart + p);
    if (covered[pIdx]) continue;
    if (pst.step.case === 'plannerResponse' && !isActive(pst)) {
      const rec = parseCallMetrics(null, pst, timingMap?.[pIdx] ?? null, '', pIdx, CS.ERROR);
      if (rec) { calls.push(rec); addedFallback = true; }
    } else if (pst.step.case === 'errorMessage') {
      calls.push({
        stepIdx: pIdx, inTps: 0, ttftSec: 0, outTps: 0, sSec: 0, durSec: 0,
        uncachedIn: 0, cacheRead: 0, cacheWrite: 0, totIn: 0, hasCache: false, cachePct: null,
        respTok: 0, outTok: 0, thinkTok: 0, retries: 0, retryWaitSec: 0,
        errs: 1, errMsg: extractErrStr(pst.step.value?.error) || 'Error',
      });
      addedFallback = true;
    }
  }
  if (addedFallback && calls.length > 1) {
    calls.sort((a, b) => (a.stepIdx >= 0 && b.stepIdx >= 0 ? a.stepIdx - b.stepIdx : 0));
  }

  return {
    used, max, frac, isWarn: frac >= 0.8, approx,
    sys: Math.max(0, used - chat), chat, free: Math.max(0, max - used), groups,
    generating: isGenerating, t: calls.at(-1) ?? null, s: aggregateSession(calls),
  };
}

export function createContextIndicator({ R, portalNs, useConvState, cortexNs, pbCreateGen, genMetaReqSchema, getStorage }) {
  const h = R.createElement;
  const PIN_KEY = 'agy.uipatch.indicatorPinTps';
  const SUB_KEY = 'agy.uipatch.indicatorSubOpen';
  const CIRC = 2 * Math.PI * 6;
  const CTX_SEL = { selector: (s) => s?.agentState };
  const WARN_COL = 'var(--warning, #d97706)';
  const ERR_COL = 'var(--destructive, #dc2626)';
  const PIN_OPTS = [
    ['off', 'Off', 'Hide output speed in bottom toolbar'],
    ['turn', 'Turn', 'Show Last Turn output speed (t/s) in bottom toolbar'],
    ['avg', 'Avg', 'Show Session average output speed (t/s) in bottom toolbar'],
  ];
  const prefSubs = [];
  const convTimings = Object.create(null);
  const convTimingOrder = [];
  const rpcGenStore = Object.create(null);
  const rpcGenOrder = [];

  const getTiming = (cid) => getBounded(convTimings, convTimingOrder, 24, cid, () => Object.create(null));
  const getRpcEntry = (cid) => getBounded(rpcGenStore, rpcGenOrder, 16, cid, () => ({ items: [], fetching: false, settledLen: -1 }));
  const readRaw = (k) => { try { const v = getStorage()?.get?.(k); return typeof v === 'string' ? v : ''; } catch { return ''; } };
  const readPref = (k, def) => { const v = readRaw(k); return v === 'true' ? true : (v === 'false' ? false : def); };
  const readPinMode = () => { const v = readRaw(PIN_KEY); return v === 'turn' || v === 'avg' || v === 'off' ? v : 'off'; };
  const writePref = (k, val) => {
    try { getStorage()?.store?.(k, typeof val === 'string' ? val : String(Boolean(val))); } catch {}
    for (const fn of prefSubs) { try { fn(); } catch {} }
  };

  const renderCell = (tag, name, val, tip, cls = 'text-foreground') =>
    h('div', { className: 'flex items-center justify-between', title: tip },
      h('span', { className: 'text-muted-foreground' }, tag ? h('span', { style: { opacity: 0.62, marginRight: '3px' } }, tag) : null, name),
      h('span', { className: cls }, val));

  const renderSection = (title, subText, d, isSession) => {
    if (!d) return null;
    const avg = isSession ? 'Avg' : '';
    const sum = isSession ? '\u03a3' : '';
    const timed = (n) => (isSession && n < d.count ? ` (across ${n} timed calls)` : '');
    const inTip = d.totIn > 0 ? `${fmtExact(d.totIn)} total input tokens (${fmtExact(d.cacheRead)} cached + ${fmtExact(d.uncachedIn + d.cacheWrite)} uncached)` : undefined;
    const cacheTip = d.totIn > 0 ? `Prefix cache: ${fmtExact(d.cacheRead)} hit / ${fmtExact(d.totIn)} total input tokens (${fmtExact(d.uncachedIn)} new${d.cacheWrite > 0 ? `, ${fmtExact(d.cacheWrite)} written` : ''})` : undefined;
    const respTip = d.outTok > 0 || d.respTok > 0 ? `${fmtExact(d.respTok)} response tokens${d.thinkTok > 0 ? ` (excl. ${fmtExact(d.thinkTok)} thinking)` : ''}` : undefined;
    const outTip = d.outTok > 0 ? `${fmtExact(d.outTok)} total output tokens (${fmtExact(d.respTok)} response + ${fmtExact(d.thinkTok)} thinking)` : undefined;
    const ttftTip = isSession && d.timedTtftCount > 0 && d.timedTtftCount < d.count ? `Average across ${d.timedTtftCount} / ${d.count} timed calls` : undefined;
    const durTip = isSession && d.totalDurSec > 0 ? `Total observed: ${fmtDur(d.totalDurSec, false)}${d.timedDurCount < d.count ? ` (across ${d.timedDurCount} / ${d.count} timed calls)` : ` (across ${d.timedDurCount} calls)`}` : undefined;

    return h('div', { className: 'flex flex-col border-border', style: { marginTop: '9px', paddingTop: '8px', gap: '5px', borderTopWidth: '1px', borderTopStyle: 'solid' } },
      h('div', { className: 'flex items-center justify-between', style: { gap: '6px' } },
        h('div', { className: 'flex items-center', style: { gap: '6px', minWidth: 0 } },
          h('span', { className: 'text-muted-foreground font-medium shrink-0' }, title),
          subText && h('span', { className: 'text-muted-foreground truncate', style: { opacity: 0.68 } }, subText)),
        (d.errs > 0 || d.retries > 0) && h('div', { className: 'flex items-center shrink-0', style: { gap: '4px' } },
          d.errs > 0 && h('span', { className: 'rounded text-xs font-medium tabular-nums shrink-0', title: d.errMsg || `${d.errs} failed generation(s)`, style: { padding: '1px 6px', color: ERR_COL, background: `color-mix(in srgb, ${ERR_COL} 14%, transparent)` } }, `! ${d.errs}${d.errs === 1 ? ' error' : ' errors'}`),
          d.retries > 0 && h('span', { className: 'rounded text-xs font-medium tabular-nums shrink-0', title: `Backend auto-retried ${d.retries} time(s)${d.retryWaitSec > 0 ? `, waited ${fmtDur(d.retryWaitSec, false)}` : ''}`, style: { padding: '1px 6px', color: WARN_COL, background: `color-mix(in srgb, ${WARN_COL} 14%, transparent)` } }, `\u21bb ${d.retries}${d.retries === 1 ? ' retry' : ' retries'}`))),
      h('div', { className: 'text-xs tabular-nums', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '14px', rowGap: '3px' } },
        renderCell(sum, 'Input', d.totIn > 0 ? fmtK(d.totIn) : '\u2014', inTip),
        renderCell(sum, 'Output', d.outTok > 0 ? fmtK(d.outTok) : '\u2014', outTip),
        renderCell(sum, 'Cache hit', d.hasCache ? fmtCachePct(d.cacheRead, d.totIn) : '\u2014', cacheTip),
        renderCell(sum, 'Response', d.outTok > 0 || d.respTok > 0 ? fmtK(d.respTok) : '\u2014', respTip),
        renderCell(avg, 'In speed', fmtTps(d.inTps), d.inTps > 0 ? `${fmtExact(d.inTps)} input tokens/s${timed(d.timedTtftCount)}` : undefined),
        renderCell(avg, 'Out speed', fmtTps(d.outTps), d.outTps > 0 ? `${d.outTps.toFixed(1)} output tokens/s${timed(d.timedStreamCount)}` : undefined, 'font-medium text-foreground'),
        renderCell(avg, 'TTFT', fmtDur(d.ttftSec, false), ttftTip),
        renderCell(avg, 'Duration', fmtDur(d.durSec, false), durTip)));
  };

  function __AgyContextIndicator(props) {
    const convId = props?.conversationId;
    const agentState = useConvState(convId, CTX_SEL);
    const [open, setOpen] = R.useState(false);
    const [, setPrefVer] = R.useState(0);
    const [genVer, setGenVer] = R.useState(0);
    const [pos, setPos] = R.useState(null);
    const trigRef = R.useRef(null);
    const popRef = R.useRef(null);
    const totalGenLen = num(agentState?.trajectorySlice?.totalGeneratorMetadataLength);
    const rpcEntry = convId ? getRpcEntry(convId) : null;
    const m = R.useMemo(() => deriveContextMetrics(agentState, rpcEntry?.items ?? null, cortexNs, getTiming(agentState?.conversationId)), [agentState, genVer, convId]);

    R.useEffect(() => {
      const fn = () => setPrefVer((v) => v + 1);
      prefSubs.push(fn);
      return () => { const i = prefSubs.indexOf(fn); if (i >= 0) prefSubs.splice(i, 1); };
    }, []);

    // Hydrate full untruncated generator metadata incrementally via RPC (`PROD_UI` stream strips `chatModel`).
    R.useEffect(() => {
      const cli = globalThis.__agyLsClient;
      if (!convId || !(totalGenLen > 0) || typeof cli?.getCascadeTrajectoryGeneratorMetadata !== 'function') return;
      const ent = getRpcEntry(convId);
      if (!ent || ent.fetching || ent.items.length >= totalGenLen || ent.settledLen === totalGenLen) return;
      ent.fetching = true;
      (async () => {
        try {
          for (let guard = 0; ent.items.length < totalGenLen && guard < 64; guard += 1) {
            const res = await cli.getCascadeTrajectoryGeneratorMetadata(pbCreateGen(genMetaReqSchema, { cascadeId: convId, generatorMetadataOffset: ent.items.length }));
            const arr = Array.isArray(res?.generatorMetadata) ? res.generatorMetadata : [];
            if (arr.length === 0) { ent.settledLen = totalGenLen; break; }
            ent.items.push(...arr);
          }
          if (ent.items.length >= totalGenLen) ent.settledLen = totalGenLen;
        } catch {
          ent.settledLen = totalGenLen;
        } finally {
          ent.fetching = false;
          setGenVer((v) => v + 1);
        }
      })();
    }, [convId, totalGenLen, genVer]);

    R.useEffect(() => {
      if (!open) return;
      const syncPos = () => {
        if (!trigRef.current) return;
        const r = trigRef.current.getBoundingClientRect();
        const right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
        const above = r.top >= 420 || r.top >= window.innerHeight - r.bottom;
        setPos(above ? { position: 'fixed', zIndex: 9999, right, bottom: `${Math.round(window.innerHeight - r.top + 8)}px` } : { position: 'fixed', zIndex: 9999, right, top: `${Math.round(r.bottom + 8)}px` });
      };
      const onDown = (e) => { if (!trigRef.current?.contains(e.target) && !popRef.current?.contains(e.target)) setOpen(false); };
      const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
      syncPos();
      document.addEventListener('mousedown', onDown);
      document.addEventListener('keydown', onKey);
      window.addEventListener('resize', syncPos);
      window.addEventListener('scroll', syncPos, true);
      return () => {
        document.removeEventListener('mousedown', onDown);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('resize', syncPos);
        window.removeEventListener('scroll', syncPos, true);
      };
    }, [open]);

    if (!m) return null;
    const pinMode = readPinMode();
    const subOpen = readPref(SUB_KEY, true);
    const prefix = m.approx ? '~' : '';
    const chatCol = m.isWarn ? WARN_COL : 'color-mix(in srgb, var(--primary) 82%, var(--foreground))';
    const sysCol = 'color-mix(in srgb, var(--foreground) 78%, transparent)';
    const pinnedTps = pinMode === 'turn' ? (m.t?.outTps || 0) : (pinMode === 'avg' ? (m.s?.outTps || m.t?.outTps || 0) : 0);
    const shortTps = pinnedTps > 0 ? (pinnedTps >= 1e3 ? `${(pinnedTps / 1e3).toFixed(1)}K t/s` : `${Math.round(pinnedTps)} t/s`) : '';
    const trigLabel = pinMode !== 'off' && shortTps ? `${prefix}${Math.round(m.frac * 100)}% \u00b7 ${shortTps}` : `${prefix}${Math.round(m.frac * 100)}%`;
    const hasGroups = m.groups.length > 0;
    const dot = (bg, cls = '') => h('span', { className: `rounded shrink-0 ${cls}`.trim(), style: { display: 'inline-block', width: '8px', height: '8px', background: bg } });

    const popoverEl = open && pos && document.body ? portalNs.createPortal(
      h('div', { ref: popRef, role: 'dialog', 'aria-label': 'Context window usage and inference telemetry', className: 'bg-card border border-border rounded-lg shadow-lg text-xs text-foreground select-none', style: { ...pos, width: '23.5rem', maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 56px)', overflowY: 'auto', padding: '12px' } },
        h('div', { className: 'flex items-center justify-between', style: { gap: '8px', marginBottom: '6px' } },
          h('div', { className: 'flex items-center', style: { gap: '6px' } },
            h('span', { className: 'font-semibold text-foreground' }, 'Context Window'),
            m.approx && h('span', { className: 'bg-secondary text-muted-foreground rounded text-xs', title: 'Approximate post-compaction token estimate', style: { padding: '1px 6px' } }, '~ Approx')),
          h('div', { className: 'flex items-center shrink-0', style: { gap: '8px' } },
            h('div', { className: 'flex items-center', style: { gap: '4px' } },
              h('span', { className: 'text-xs text-muted-foreground' }, 't/s'),
              h('div', { role: 'group', 'aria-label': 'Bottom toolbar output speed mode', className: 'flex items-center bg-secondary border border-border rounded-md', style: { padding: '1px', gap: '1px' } },
                PIN_OPTS.map(([val, label, title]) => {
                  const act = pinMode === val;
                  return h('button', { key: val, type: 'button', 'aria-pressed': act, title, onClick: () => { if (!act) writePref(PIN_KEY, val); }, className: `rounded text-xs cursor-pointer transition-colors ${act ? 'bg-card text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}`, style: { padding: '1px 5px', lineHeight: '14px', boxShadow: act ? '0 1px 2px rgba(0,0,0,0.18)' : undefined } }, label);
                }))),
            h('span', { className: 'font-semibold tabular-nums', style: { color: m.isWarn ? WARN_COL : 'var(--foreground)' } }, `${prefix}${(m.frac * 100).toFixed(1)}%`))),
        h('div', { className: 'bg-secondary rounded-full flex', style: { width: '100%', height: '8px', overflow: 'hidden', marginBottom: '6px' } },
          h('div', { style: { height: '100%', width: `${((m.sys / m.max) * 100).toFixed(2)}%`, background: sysCol } }),
          h('div', { style: { height: '100%', width: `${((m.chat / m.max) * 100).toFixed(2)}%`, background: chatCol } })),
        h('div', { className: 'text-xs text-muted-foreground tabular-nums', title: `${fmtExact(m.used)} / ${fmtExact(m.max)} tokens`, style: { marginBottom: '8px' } }, `${prefix}${fmtK(m.used)} / ${fmtK(m.max)} tokens used`),
        h('div', { className: 'flex flex-col border-border', style: { gap: '4px', paddingTop: '6px', borderTopWidth: '1px', borderTopStyle: 'solid' } },
          h('div', null,
            h('button', { type: 'button', onClick: () => { if (hasGroups) writePref(SUB_KEY, !subOpen); }, className: `flex items-center justify-between text-foreground ${hasGroups ? 'cursor-pointer' : ''}`, style: { width: '100%', padding: '2px 0', background: 'transparent' } },
              h('span', { className: 'flex items-center', style: { gap: '6px' } }, dot(sysCol), h('span', null, 'Instructions & tools'), hasGroups && h('span', { className: 'text-muted-foreground text-xs' }, subOpen ? '\u25be' : '\u25b8')),
              h('span', { className: 'tabular-nums text-muted-foreground' }, `${fmtK(m.sys)} \u00b7 ${fmtPct(m.sys, m.max)}`)),
            hasGroups && subOpen && h('div', { className: 'border-border', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '12px', rowGap: '2px', marginTop: '4px', marginLeft: '14px', paddingLeft: '10px', borderLeftWidth: '1px', borderLeftStyle: 'solid' } },
              m.groups.map(([label, val]) => h('div', { key: label, className: 'flex items-center justify-between text-xs text-muted-foreground' }, h('span', { className: 'truncate' }, label), h('span', { className: 'tabular-nums' }, fmtK(val)))))),
          h('div', { className: 'flex items-center justify-between', style: { padding: '2px 0' } },
            h('span', { className: 'flex items-center text-foreground', style: { gap: '6px' } }, dot(chatCol), h('span', null, 'Conversation')),
            h('span', { className: 'tabular-nums text-muted-foreground' }, `${fmtK(m.chat)} \u00b7 ${fmtPct(m.chat, m.max)}`)),
          h('div', { className: 'flex items-center justify-between', style: { padding: '2px 0' } },
            h('span', { className: 'flex items-center text-muted-foreground', style: { gap: '6px' } }, dot(undefined, 'border border-border bg-secondary'), h('span', null, 'Available')),
            h('span', { className: 'tabular-nums text-muted-foreground' }, `${fmtK(m.free)} \u00b7 ${fmtPct(m.free, m.max)}`))),
        renderSection('Last Turn', m.generating ? '\u00b7 Generating\u2026' : '', m.t, false),
        renderSection(m.s ? `\u03a3 Session \u00b7 ${m.s.count}${m.s.count === 1 ? ' turn' : ' turns'}` : '', null, m.s, true)),
      document.body
    ) : null;

    return h(R.Fragment, null,
      h('button', { ref: trigRef, type: 'button', 'data-testid': 'agy-context-usage-indicator', 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-label': `Context window usage: ${trigLabel}`, onClick: () => setOpen((v) => !v), className: `flex items-center h-7 pl-1.5 pr-2 rounded-full text-sm cursor-pointer shrink-0 select-none outline-none whitespace-nowrap hover:bg-secondary transition-colors ${open ? 'bg-secondary text-foreground' : 'text-secondary-foreground'}`, style: { gap: '5px', color: m.isWarn ? WARN_COL : undefined } },
        h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', className: 'w-4 h-4 shrink-0', style: { transform: 'rotate(-90deg)' } },
          h('circle', { cx: 8, cy: 8, r: 6, fill: 'none', stroke: 'currentColor', strokeWidth: 2, style: { opacity: 0.22 } }),
          h('circle', { cx: 8, cy: 8, r: 6, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeDasharray: CIRC, strokeDashoffset: CIRC * (1 - m.frac), strokeLinecap: 'round' })),
        h('span', { className: 'tabular-nums' }, trigLabel)),
      popoverEl);
  }

  return { Indicator: __AgyContextIndicator, _derive: (st, gens) => deriveContextMetrics(st, gens, cortexNs, getTiming(st?.conversationId)) };
}

const RUNTIME_FNS = [
  num, durSec, tsMs, fmtK, fmtExact, fmtPct, fmtCachePct, fmtDur, fmtTps,
  extractErrStr, stepStartMs, stepIdxOf, getBounded,
  parseCallMetrics, aggregateSession, deriveContextMetrics, createContextIndicator,
];

export function serializeContextIndicator({ reactIdent, portalNs, useConvStateSym, cortexNs, pbCreateGen, genMetaReqSchema }) {
  const body = RUNTIME_FNS.map((fn) => fn.toString()).join('\n');
  return `(()=>{\n${body}\nreturn createContextIndicator({R:${reactIdent},portalNs:${portalNs},useConvState:${useConvStateSym},cortexNs:${cortexNs},pbCreateGen:${pbCreateGen},genMetaReqSchema:${genMetaReqSchema},getStorage:()=>__agy.getStorage()});\n})()`;
}
