#!/usr/bin/env node
/**
 * Offline unit tests for `tools/inspect_flags.mjs`.
 *
 * Run:
 *   node --test tests/
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { parseFrontendFlags } from '../tools/inspect_flags.mjs';

test('parseFrontendFlags extracts customFlag literals, decorator params, includes, and raw experiments lookups', () => {
  const sample = `
    const cfg = {
      features: {
        fileExplorerTab: {
          feature: { isEnabled: !1 },
          applyAll: [{ runtimeGating: { customFlag: "enable-file-explorer-tab" }, feature: { isEnabled: !0 } }]
        },
        terminalFeature: {
          feature: null,
          applyAll: [{ runtimeGating: { customFlag: "enable-hub-builtin-browser" }, feature: {} }]
        }
      },
      skins: {
        dev: { skin: U7c({ critiqueDecoratorFlag: "enable-critique-decorator" }) }
      }
    };
    const a = hk().runtimeEnvironment.customFlags?.includes("enable-browser-subagent-v2");
    const raw = gj().experiments["max-media-attachments"];
  `;

  const { customFlags, mendel } = parseFrontendFlags(sample);
  const byFlag = new Map(customFlags.map((r) => [r.flag, r]));

  assert.equal(customFlags.length, 4);
  assert.deepEqual(byFlag.get('enable-file-explorer-tab').features, ['fileExplorerTab']);
  assert.deepEqual(byFlag.get('enable-hub-builtin-browser').features, ['terminalFeature']);
  assert.deepEqual(byFlag.get('enable-critique-decorator').features, ['decorators']);
  assert.ok(byFlag.has('enable-browser-subagent-v2'));
  assert.deepEqual(mendel.map((m) => m.flag), ['max-media-attachments']);
});

test('parseFrontendFlags resolves Closure-minified method readers, $-prefixed hooks, scoped secondary hooks, line wraps, and coalesced declarations', () => {
  const sample = `
    function bk(a){var b=Yj(),\nc=b.experimentStringProviders.get(a);return c}
    var yna=class{getExperimentEnabled(a){return(a=this.experiments[a])?\n!a.disabled:!1}getExperimentEnabledProvider(a){var b=\nthis.experimentEnabledProviders.get(a);return b}};
    var $lc=a=>{var b=btb(),c;if(b)var d=void 0;else a:{try{d=Yj();break a}catch{}d=void 0}var f=(c=d)==null?void 0:c.getExperimentEnabledProvider(a);return f};
    var mN=a=>{var b=btb(),c=oLb(a);return(a=b?b[a]:c)?!a.disabled:!1};
    function pLb(a){if(a&&!a.disabled&&(a=Number.parseInt(a.payload?.value??"",10),!isNaN(a)))return a}
    var nN=(a,b)=>{var c=btb(),d=oLb(a);return b};
    const u1=Yj().getExperimentEnabled("enable-developer-mode");
    const u2=Yj().getExperimentEnabledProvider("enable-ui-sidecars");
    const u3=$lc("deprecate-workflows");
    const u4=($lc("enable-banked-quota-resets"));
    const u5=mN("jetski-generative-ui");
    const u6=nN("max-best-of-n",8);
    const u7=bk("agy-hub-announcement-message");
  `;

  const { mendel, symbols } = parseFrontendFlags(sample);
  assert.deepEqual(symbols, {
    reactSym: 'getExperimentEnabledProvider',
    hookSym: '$lc',
    syncSym: 'getExperimentEnabled',
    secBoolSym: 'mN',
    secIntSym: 'nN',
    strSym: 'bk',
  });
  assert.deepEqual(
    mendel.map((m) => m.flag).sort(),
    [
      'agy-hub-announcement-message',
      'deprecate-workflows',
      'enable-banked-quota-resets',
      'enable-developer-mode',
      'enable-ui-sidecars',
      'jetski-generative-ui',
      'max-best-of-n',
    ]
  );

  const coalesced = sample
    .replace('var $lc=a=>', 'var _prev=0,$lc=a=>')
    .replace('var mN=a=>', 'var ZPb=null,oLbRef=0,mN=a=>');
  const cRes = parseFrontendFlags(coalesced);
  assert.deepEqual(cRes.symbols, symbols);
  assert.equal(cRes.mendel.length, 7);
});
