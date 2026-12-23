import vm from 'node:vm';

import {
  DEFAULT_INDICATOR_MODE, FLAGS, INDICATOR_MODES, NATIVE_MENDEL_BOOL_FLAGS,
  NATIVE_MENDEL_STRING_FLAGS, PatchError, SCOPED_SEC_BOOL_RE,
  SCOPED_SEC_CONTEXT_BOOL_RE, SYNC_BOOL_RE, countAnchorMatches, flexRe,
  matchUnique, resolveUniqueIdentifier,
} from './flags.mjs';
import { serializeContextIndicator } from './runtime-indicator.mjs';
import { createMendelRuntime, renderFlagPicker } from './runtime-mendel.mjs';

export const PATCH_MENDEL_BASELINE = {
  id: 'mendel-native-baseline',
  occurrences: 1,
  anchor: flexRe(
    String.raw`async\s+function\s+([A-Za-z0-9_$]+) \( a \) \{ var\s+b = e , c = e ; try \{ try \{ let\s+d = c \( await\s+b \( a \. getMendelFlags \( ([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) , \{ \} \) \) \) \) \. experimentConfig \?\. experiments \?\? \[ \] ; a = \{ \} ; for \( let\s+f\s+of\s+d \) f \. keyString && \( a \[ f \. keyString \] = f \) ; return\s+a \} catch \( d \) \{ c \( \) , console \. error \( "Failed to fetch Mendel flags" , d \) \} \} finally \{ b \( \) \} \}`
  ),
  apply(js, { flags = FLAGS, boolFlags = NATIVE_MENDEL_BOOL_FLAGS, stringFlags = NATIVE_MENDEL_STRING_FLAGS } = {}) {
    const [fullMatch, fnName, pbCreate, reqSchema] = matchUnique(js, this.anchor, 'PATCH_MENDEL_BASELINE');
    const expNs = resolveUniqueIdentifier(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \. ExperimentWithVariantSchema\b`, 'g'),
      'PATCH_MENDEL_BASELINE:ExperimentWithVariantSchema'
    );
    const allBools = Array.from(new Set([...boolFlags, ...flags]));
    const replacement =
      `var __AGY_UNLOCKED=${JSON.stringify(flags)},` +
      `__agy=(${createMendelRuntime})({unlocked:__AGY_UNLOCKED,nativeBools:${JSON.stringify(allBools)},nativeStrs:${JSON.stringify(stringFlags)},` +
      `mkExp:(k,s)=>${pbCreate}(${expNs}.ExperimentWithVariantSchema,s!==void 0?{keyString:k,disabled:!1,payload:{case:"string",value:s}}:{keyString:k,disabled:!1})});` +
      `async function ${fnName}(a){var b=e,c=e;try{await __agy.hydrateDevStorage();var raw,ok=!1;` +
      `try{raw=c(await b(a.getMendelFlags(${pbCreate}(${reqSchema},{})))).experimentConfig?.experiments;ok=!0}` +
      `catch(d){c(),console.error("Failed to fetch Mendel flags",d)}` +
      `var out={};for(const f of __agy.normalizeMendel(__agy.resolveExperiments(ok?raw:void 0)))if(f.keyString)out[f.keyString]=f;return out}finally{b()}}`;
    return js.replace(fullMatch, () => replacement);
  },
};

export const PATCH_MENDEL_SERVICE = {
  id: 'mendel-service-wrapper',
  occurrences: 1,
  anchor: flexRe(
    String.raw`getMendelFlags : async \( \) => ([A-Za-z0-9_$]+) \( async\s+([A-Za-z0-9_$]+) => \{ var\s+([A-Za-z0-9_$]+) = e , ([A-Za-z0-9_$]+) = e ; try \{ let\s+([A-Za-z0-9_$]+) = \4 \( await\s+\3 \( \2 \. getMendelFlags \( ([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) , \{ \} \) \) \) \) ; return \{ experimentConfig : \5 \. experimentConfig \? \{ experiments : \5 \. experimentConfig \. experiments \} : void\s+0 \} \} finally \{ \3 \( \) \} \} \)`
  ),
  apply(js) {
    const [fullMatch, wrapFn, clientParam, vVar, wVar, , pbCreate, reqSchema] = matchUnique(
      js,
      this.anchor,
      'PATCH_MENDEL_SERVICE'
    );
    const replacement =
      `getMendelFlags:async()=>${wrapFn}(async ${clientParam}=>{var ${vVar}=e,${wVar}=e;let __agyRaw,__agyOk=!1;` +
      `try{try{__agyRaw=${wVar}(await ${vVar}(${clientParam}.getMendelFlags(${pbCreate}(${reqSchema},{})))).experimentConfig?.experiments;__agyOk=!0}` +
      `catch(__agyErr){console.error("Failed to fetch Mendel flags (secondary)",__agyErr)}}finally{${vVar}()}` +
      `return{experimentConfig:{experiments:__agy.normalizeMendel(__agy.resolveExperiments(__agyOk?__agyRaw:void 0))}}})`;
    return js.replace(fullMatch, () => replacement);
  },
};

export const PATCH_MENDEL_OVERRIDES = {
  id: 'mendel-local-overrides',
  occurrences: 1,
  anchor: SYNC_BOOL_RE,
  apply(js) {
    const [syncFull, syncFn, syncKey] = matchUnique(js, this.anchor, 'PATCH_MENDEL_OVERRIDES:syncBool');
    const [reactiveFull, cacheVar, mapFn, stateVar, flagVar] = matchUnique(
      js,
      flexRe(
        String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \|\| \( \1 = ([A-Za-z0-9_$]+) \( this \. stateProvider , ([A-Za-z0-9_$]+) => \( \3 = \3 \[ ([A-Za-z0-9_$]+) \] \) \? ! \3 \. disabled : !1 \) , this \. experimentEnabledProviders \. set \( \4 , \1 \) \) ;`
      ),
      'PATCH_MENDEL_OVERRIDES:reactiveBool'
    );
    const [syncPropFull, syncClass, syncArg, syncVarA, syncVarB, pbCreate, ovrSchema, syncExtraArg] = matchUnique(
      js,
      flexRe(
        String.raw`this \. flagOverrideSync = new\s+([A-Za-z0-9_$]+) \( async\s+([A-Za-z0-9_$]+) => \{ var\s+([A-Za-z0-9_$]+) = e , ([A-Za-z0-9_$]+) = e ; try \{ \4 \( await\s+\3 \( this \. lsClient \. setMendelFlagOverrides \( ([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) , \{ overrides : \2 \} \) \) \) \) \} finally \{ \3 \( \) \} \} (?: , ([^()]+) )? \) ;`
      ),
      'PATCH_MENDEL_OVERRIDES:flagOverrideSync'
    );
    const [disposeFull, stopPollFn] = matchUnique(
      js,
      flexRe(String.raw`dispose \( \) \{ ([A-Za-z0-9_$]+) \( this \) ; this \. stateProvider \. dispose \( \) ;`),
      'PATCH_MENDEL_OVERRIDES:providerDispose'
    );
    const useContextSec = countAnchorMatches(js, SCOPED_SEC_CONTEXT_BOOL_RE) === 1;
    const secArr = useContextSec
      ? matchUnique(js, SCOPED_SEC_CONTEXT_BOOL_RE, 'PATCH_MENDEL_OVERRIDES:secondaryBool')
      : matchUnique(js, SCOPED_SEC_BOOL_RE, 'PATCH_MENDEL_OVERRIDES:secondaryBool');
    const [secFull] = secArr;
    let secReplacement;
    if (useContextSec) {
      const [, secPrefix, secFn, secArg, scopeVar, reactNs, ctxNs, resVar, providerFn, hookFn, secTerm] = secArr;
      secReplacement =
        `${secPrefix}${secFn}=${secArg}=>{var ${scopeVar}=(0,${reactNs}.useContext)(${ctxNs})?.scope?.experiments,` +
        `${resVar}=(${scopeVar}?void 0:${providerFn}())?.getExperimentEnabledProvider(${secArg});` +
        `${resVar}=${hookFn}(${resVar})??!1;` +
        `return __agy.ovr(${secArg},${scopeVar}?(${secArg}=${scopeVar}[${secArg}])?!${secArg}.disabled:!1:${resVar})}${secTerm}`;
    } else {
      const [, secPrefix, secFn, secArg, scopeVar, scopeFn, resVar, secHook, secTerm] = secArr;
      secReplacement =
        `${secPrefix}${secFn}=${secArg}=>{var ${scopeVar}=${scopeFn}(),${resVar}=${secHook}(${secArg});` +
        `return __agy.ovr(${secArg},(${secArg}=${scopeVar}?${scopeVar}[${secArg}]:${resVar})?!${secArg}.disabled:!1)}${secTerm}`;
    }
    const [storageFull, storageInitFn, storageParams] = matchUnique(
      js,
      flexRe(
        String.raw`async\s+function\s+([A-Za-z0-9_$]+) \( ([^()]*) \) \{ (?=var\s+[A-Za-z0-9_$]+ = e , [A-Za-z0-9_$]+ = e ; try \{ if \( typeof\s+window !== "undefined" && window \. nativeStorage \) try \{ let\s+[A-Za-z0-9_$]+ = new\s+[A-Za-z0-9_$]+ \( window \. nativeStorage \) ;)`
      ),
      'PATCH_MENDEL_OVERRIDES:storageInit'
    );
    const storageArgNames = storageParams
      .split(',')
      .map((p) => p.trim().split('=')[0].trim())
      .join(',');
    const syncExtra = syncExtraArg ? `,${syncExtraArg}` : '';

    const replacements = [
      [syncFull, `${syncFn}(${syncKey}){return __agy.ovr(${syncKey},(${syncKey}=this.experiments[${syncKey}])?!${syncKey}.disabled:!1)}`],
      [reactiveFull, `${cacheVar}||(${cacheVar}=${mapFn}(this.stateProvider,${stateVar}=>__agy.ovr(${flagVar},(${stateVar}=${stateVar}[${flagVar}])?!${stateVar}.disabled:!1)),this.experimentEnabledProviders.set(${flagVar},${cacheVar}));`],
      [
        syncPropFull,
        `this.flagOverrideSync=new ${syncClass}(async ${syncArg}=>{var ${syncVarA}=e,${syncVarB}=e;` +
          `this.stateProvider.setState(this.stateProvider.getState());` +
          `try{try{${syncVarB}(await ${syncVarA}(this.lsClient.setMendelFlagOverrides(${pbCreate}(${ovrSchema},{overrides:${syncArg}}))))}catch{${syncVarB}()}}` +
          `finally{${syncVarA}();this.stateProvider.setState(this.stateProvider.getState())}}${syncExtra});` +
          `try{var __agySelf=this;globalThis.__agyLsClient=__agySelf.lsClient;` +
          `this.__agyDisposeNotifier=__agy.registerNotifier(()=>{__agySelf.stateProvider.setState(__agySelf.stateProvider.getState())});` +
          `if(typeof this.flagOverrideSync?.set==="function"){var __agyOrigSet=this.flagOverrideSync.set.bind(this.flagOverrideSync);` +
          `this.flagOverrideSync.set=(m)=>{__agy.setOvrMap(m);return __agyOrigSet(m)}}}catch{}`,
      ],
      [disposeFull, `dispose(){try{this.__agyDisposeNotifier?.();this.__agyDisposeNotifier=null}catch{}${stopPollFn}(this);this.stateProvider.dispose();`],
      [secFull, secReplacement],
      [storageFull, `async function ${storageInitFn}(${storageParams}){return __agy.bindStorage(await __agyRawStorageInit(${storageArgNames}))}async function __agyRawStorageInit(${storageParams}){`],
    ];
    let out = js;
    for (const [from, to] of replacements) out = out.replace(from, () => to);
    return out;
  },
};

function findMatchingBrace(js, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < js.length; i += 1) {
    const ch = js[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

export const PATCH_FLAG_PICKER = {
  id: 'flag-picker-scrollable',
  occurrences: 1,
  anchor: flexRe(String.raw`function\s+([A-Za-z0-9_$]+) \( \{ suggestedFlags : a , onAdd : b \} \) \{`),
  apply(js) {
    const m = matchUnique(js, this.anchor, 'PATCH_FLAG_PICKER');
    const fnName = m[1];
    const start = m.index;
    const bodyClose = findMatchingBrace(js, start + m[0].length - 1);
    if (bodyClose === -1) throw new PatchError(`PATCH_FLAG_PICKER: unbalanced braces in ${fnName}()`, 3);

    const region = js.slice(start, bodyClose + 1);
    if (/function\s+[A-Za-z0-9_$]+\s*\(/.test(region.slice(1))) {
      throw new PatchError(`PATCH_FLAG_PICKER: detected nested function declaration in ${fnName}()`, 3);
    }
    const reactIdent = resolveUniqueIdentifier(
      region,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \. createElement \(`, 'g'),
      'PATCH_FLAG_PICKER:React'
    );
    const [, buttonIdent] = matchUnique(
      region,
      flexRe(String.raw`\. createElement \( ([A-Za-z0-9_$]+) , \{ variant : "outline" , size : "sm"`),
      'PATCH_FLAG_PICKER:Button'
    );
    const replacement = `function ${fnName}(props){return(${renderFlagPicker})(${reactIdent},${buttonIdent},props)}`;
    return js.slice(0, start) + replacement + js.slice(bodyClose + 1);
  },
};

export const PATCH_CONTEXT_INDICATOR = {
  id: 'context-usage-indicator',
  occurrences: 1,
  anchor: flexRe(
    String.raw`contextUsageIndicator : ([A-Za-z0-9_$]+) && ([A-Za-z0-9_$]+) \? ([A-Za-z0-9_$]+) \. createElement \( ([A-Za-z0-9_$]+) , \{ conversationId : \2 \} \) : void\s+0`
  ),
  apply(js, { indicatorMode = DEFAULT_INDICATOR_MODE } = {}) {
    if (!INDICATOR_MODES.has(indicatorMode)) {
      throw new PatchError(`invalid indicatorMode ${JSON.stringify(indicatorMode)} (expected custom or stock)`, 2);
    }
    if (js.includes('__agyCtxBinding')) {
      throw new PatchError('PATCH_CONTEXT_INDICATOR: contextUsageIndicator is already patched', 3);
    }
    const inlineHit = matchUnique(js, this.anchor, 'PATCH_CONTEXT_INDICATOR:inlineRender');
    if (indicatorMode === 'stock') return { code: js, noop: true, mode: 'stock-native' };

    const [fullRender, enabledVar, convVar, createElNs, nativeComp] = inlineHit;
    const escNative = nativeComp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declMatch = matchUnique(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])function\s+${escNative} \( \{ conversationId : [A-Za-z0-9_$]+ \} \) \{`),
      'PATCH_CONTEXT_INDICATOR:inlineNativeDecl'
    );
    const [, useConvStateSym] = matchUnique(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) = \( a , b \) => \{ var\s+c = \[ \] , \{ optimisticState : d , trueState : f \} = [A-Za-z0-9_$]+ \( a \) ;`),
      'PATCH_CONTEXT_INDICATOR:useConvState'
    );
    const cortexNs = resolveUniqueIdentifier(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \. TokenType = \{ UNSPECIFIED : 0 , SYSTEM_PROMPT : 1 ,`, 'g'),
      'PATCH_CONTEXT_INDICATOR:TokenType'
    );
    const reactIdent = resolveUniqueIdentifier(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \. createElement \( [A-Za-z0-9_$]+ , \{ conversationId : [A-Za-z0-9_$]+ \} \)`, 'g'),
      'PATCH_CONTEXT_INDICATOR:React'
    );
    const portalNs = resolveUniqueIdentifier(
      js,
      flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \. createPortal \(`, 'g'),
      'PATCH_CONTEXT_INDICATOR:ReactDOM'
    );
    const [, pbCreateGen, genMetaReqSchema] = matchUnique(
      js,
      flexRe(String.raw`\. getCascadeTrajectoryGeneratorMetadata \( ([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) , \{ cascadeId :`),
      'PATCH_CONTEXT_INDICATOR:GetGeneratorMetadataRpc'
    );
    const injected = serializeContextIndicator({ reactIdent, portalNs, useConvStateSym, cortexNs, pbCreateGen, genMetaReqSchema });
    const edits = [
      { start: declMatch.index, end: declMatch.index, text: `var __agyCtxBinding=${injected};` },
      {
        start: inlineHit.index,
        end: inlineHit.index + fullRender.length,
        text: `contextUsageIndicator:${enabledVar}&&${convVar}?${createElNs}.createElement(__agyCtxBinding.Indicator,{conversationId:${convVar}}):void 0`,
      },
    ];
    const fullSliceRe = flexRe(
      String.raw`(?<![A-Za-z0-9_$])[A-Za-z0-9_$]+ = \{ startIndex : -\d+ \} , [A-Za-z0-9_$]+ = \{ startIndex : 0 \} , [A-Za-z0-9_$]+ = \{ startIndex : 0 , endIndexExclusive : 0 \}`
    );
    if (!fullSliceRe.test(js)) {
      const gm = matchUnique(
        js,
        flexRe(String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+ = \{ startIndex : -\d+ \} , [A-Za-z0-9_$]+ = \{ startIndex : )-1( \} , [A-Za-z0-9_$]+ = \{ startIndex : 0 , endIndexExclusive : 0 \})`),
        'PATCH_CONTEXT_INDICATOR:GeneratorMetadatasSlice'
      );
      edits.push({ start: gm.index, end: gm.index + gm[0].length, text: `${gm[1]}0${gm[2]}` });
    }
    edits.sort((a, b) => b.start - a.start);
    let code = js;
    for (const ed of edits) code = code.slice(0, ed.start) + ed.text + code.slice(ed.end);
    return { code, mode: 'enhanced-override' };
  },
};

export const DEFAULT_PATCHES = [
  PATCH_MENDEL_BASELINE,
  PATCH_MENDEL_SERVICE,
  PATCH_MENDEL_OVERRIDES,
  PATCH_FLAG_PICKER,
  PATCH_CONTEXT_INDICATOR,
];

export function applyPatches(
  js,
  {
    flags = FLAGS,
    boolFlags = NATIVE_MENDEL_BOOL_FLAGS,
    stringFlags = NATIVE_MENDEL_STRING_FLAGS,
    indicatorMode = DEFAULT_INDICATOR_MODE,
    patches = DEFAULT_PATCHES,
  } = {}
) {
  const results = [];
  let out = js;
  for (const patch of patches) {
    const seen = countAnchorMatches(js, patch.anchor);
    const expected = patch.occurrences ?? 1;
    if (seen !== expected) {
      throw new PatchError(
        `patch "${patch.id}" anchor mismatch: expected ${expected} occurrence(s), found ${seen}.\n` +
          `Antigravity likely updated its frontend code. Anchor:\n  ${String(patch.anchor)}`,
        3
      );
    }
    const applied = patch.apply(out, { flags, boolFlags, stringFlags, indicatorMode });
    const isObj = typeof applied === 'object' && applied !== null && typeof applied.code === 'string';
    const next = isObj ? applied.code : applied;
    if (next === out && !(isObj && applied.noop === true)) {
      throw new PatchError(`patch "${patch.id}" produced no change`, 3);
    }
    out = next;
    const rec = { id: patch.id, anchor: String(patch.anchor), occurrences: seen };
    if (isObj && applied.mode) rec.mode = applied.mode;
    results.push(rec);
  }
  if (out === js) throw new PatchError('no patches applied', 3);
  return { output: out, results };
}

export function verifyJsSyntax(code, filename = 'main.js') {
  try {
    new vm.Script(code, { filename });
  } catch (exc) {
    throw new PatchError(`patched ${filename} failed V8 syntax validation: ${exc.message}`, 3);
  }
}
