import crypto from 'node:crypto';

export const ENV_VAR = 'AGY_UI_BUNDLE';
export const ASAR_TARGET = 'dist/languageServer.js';
export const DEFAULT_INSTALL_DIR = '/opt/Antigravity';
export const FLAGS = ['enable-developer-mode'];
export const DEFAULT_INDICATOR_MODE = 'custom';
export const INDICATOR_MODES = new Set(['custom', 'stock']);

/**
 * Empirically verified Google Native OAuth frontend boolean flags pruned against
 * Antigravity 2.39.0-1 (CL 1038497264) and revalidated against 2.42.0-1
 * (CL 1047352452) and 2.43.0-1 (CL 1051015951). Used only when `GetMendelFlags`
 * returns empty `{}` (Gateway
 * Mode); live Google OAuth responses are preserved intact.
 */
export const NATIVE_MENDEL_BOOL_FLAGS = [
  'deprecate-workflows',
  'enable-audio-transcription',
  'enable-auto-permission-preset',
  'enable-browser-subagent-v2',
  'enable-context-menu-system',
  'enable-conversation-navigator-chapter-titles',
  'enable-conversation-search-v2',
  'enable-git-vcs-ui',
  'enable-hub-builtin-browser',
  'enable-keybinding-customization',
  'enable-mcp-plugin-auth',
  'enable-notebook-rendering',
  'enable-notifications-settings',
  'enable-pdf-viewer',
  'enable-permissions-selector',
  'enable-plugin-auth',
  'enable-plugins',
  'enable-remote-ai',
  'enable-remote-control-audio-transcription',
  'enable-sidecars',
  'enable-ui-sidecars',
  'enable-voice-relay',
  'jetski-generative-ui',
  'jetski-sidecar-declared-permissions',
  'permission-v2',
  'remote-control-setting-enabled',
];

/** Empirically verified Google Native OAuth frontend string-payload flags. */
export const NATIVE_MENDEL_STRING_FLAGS = {
  'agy-hub-announcement-message': '',
  'battle-mode-max-turns': '0',
  'best-of-n-default-model-id': '',
  'best-of-nudge-length-threshold': '150',
  'max-best-of-n': '10',
  'max-media-attachments': '15',
  'third-party-tools-disclaimer-text': JSON.stringify({
    default:
      'Google does not control the availability or functionality of third party developer tools. Your data from third party developer tools connected to your Antigravity instance may be shared with Google. Google will protect any such data in accordance with the Google Privacy Policy, found here: {privacyPolicyLink}',
    marketplace:
      'Google does not control the availability or functionality of third party developer tools. Your data from third party developer tools connected to your Antigravity instance may be shared with Google. Google will protect any such data in accordance with the Google Privacy Policy, found here: {privacyPolicyLink}',
    catalogs: { 'antigravity-plugins-official': '' },
  }),
};

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export class PatchError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'PatchError';
    this.exitCode = exitCode;
  }
}

export function countOccurrences(haystack, needle) {
  let n = 0;
  let at = 0;
  for (;;) {
    const i = haystack.indexOf(needle, at);
    if (i === -1) return n;
    n += 1;
    at = i + needle.length;
  }
}

export function countAnchorMatches(js, anchor) {
  if (anchor instanceof RegExp) {
    const flags = anchor.flags.includes('g') ? anchor.flags : `${anchor.flags}g`;
    return [...js.matchAll(new RegExp(anchor.source, flags))].length;
  }
  return countOccurrences(js, anchor);
}

export function matchUnique(js, regex, label) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const matches = [...js.matchAll(new RegExp(regex.source, flags))];
  if (matches.length !== 1) {
    throw new PatchError(
      `${label} anchor mismatch: expected 1 occurrence, found ${matches.length}`,
      3
    );
  }
  return matches[0];
}

export function resolveUniqueIdentifier(js, regex, label) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const matches = [...js.matchAll(new RegExp(regex.source, flags))];
  const unique = Array.from(new Set(matches.map((m) => m[1])));
  if (unique.length !== 1) {
    throw new PatchError(
      `${label} identifier mismatch: expected 1 distinct symbol, found ${unique.length}`,
      3
    );
  }
  return unique[0];
}

/**
 * Compile a token-spaced structural RegExp where every unquoted ASCII space
 * expands to optional Closure Compiler whitespace/line-wraps (`\s*`).
 * Mandatory whitespace between keywords/identifiers must be written as `\s+`.
 */
export function flexRe(pattern, flags = '') {
  return new RegExp(
    pattern.replace(
      /\\.|"(?:\\.|[^"\\])*"|\[(?:\\.|[^\]\\])*\]| /g,
      (m) => (m === ' ' ? '\\s*' : m)
    ),
    flags
  );
}

// Shared Mendel reader anchor signatures reused by `lib/patches.mjs` and `tools/inspect_flags.mjs`.
// Antigravity 2.43+ inlined the free `Qj(provider, key)` helper into the
// `MendelExperimentProvider` method `getExperimentEnabled(key)`.
export const SYNC_BOOL_RE = flexRe(
  String.raw`(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+) \( ([A-Za-z0-9_$]+) \) \{ return \( \2 = this \. experiments \[ \2 \] \) \? ! \2 \. disabled : !1 \}`
);

const SCOPED_SEC_HEAD = String.raw`((?<![A-Za-z0-9_$])(?:var|let|const)\s+|,) ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) => \{ (?:var|let|const)\s+([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) \( \) , ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) \( \3 \) ; return \( \3 = \4 \? \4 \[ \3 \] : \6 \) \? ! \3 \. disabled : !1 \} ([;,])`;
const SCOPED_SEC_INT_TAIL = String.raw`(?:(?:function\s+[A-Za-z0-9_$]+ \( [^)]* \) \{ [^}]* parseInt [^}]* \} )?(?:var|let|const)\s+)?([A-Za-z0-9_$]+) = \( [A-Za-z0-9_$]+ , [A-Za-z0-9_$]+ \) => \{ (?:var|let|const)\s+[A-Za-z0-9_$]+ = \5 \( \) , [A-Za-z0-9_$]+ = \7 \(`;

export const SCOPED_SEC_BOOL_RE = flexRe(`${SCOPED_SEC_HEAD}(?=\\s*${SCOPED_SEC_INT_TAIL})`);
export const SCOPED_SEC_PAIR_RE = flexRe(`${SCOPED_SEC_HEAD} ${SCOPED_SEC_INT_TAIL}`);

// Antigravity 2.42+ moved the scoped secondary readers behind React context
// (`useContext(...).scope.experiments`) and the provider's hook adapter.
const SCOPED_SEC_CONTEXT_HEAD = String.raw`((?<![A-Za-z0-9_$])(?:var|let|const)\s+|,) ([A-Za-z0-9_$]+) = ([A-Za-z0-9_$]+) => \{ (?:var|let|const)\s+([A-Za-z0-9_$]+) = \( 0 , ([A-Za-z0-9_$]+) \. useContext \) \( ([A-Za-z0-9_$]+) \) \? \. scope \? \. experiments , ([A-Za-z0-9_$]+) = \( \4 \? void\s+0 : ([A-Za-z0-9_$]+) \( \) \) \? \. getExperimentEnabledProvider \( \3 \) ; \7 = ([A-Za-z0-9_$]+) \( \7 \) \?\? !1 ; return \4 \? \( \3 = \4 \[ \3 \] \) \? ! \3 \. disabled : !1 : \7 \} ([;,])`;
export const SCOPED_SEC_CONTEXT_BOOL_RE = flexRe(SCOPED_SEC_CONTEXT_HEAD);
export const SCOPED_SEC_CONTEXT_INT_RE = flexRe(
  String.raw`([A-Za-z0-9_$]+) = \( [A-Za-z0-9_$]+ , [A-Za-z0-9_$]+ \) => \{ (?:var|let|const)\s+[A-Za-z0-9_$]+ = \( 0 , [A-Za-z0-9_$]+ \. useContext \) \( [A-Za-z0-9_$]+ \) \? \. scope \? \. experiments , [A-Za-z0-9_$]+ = \( [A-Za-z0-9_$]+ \? void\s+0 : [A-Za-z0-9_$]+ \( \) \) \? \. getExperimentProvider \( [A-Za-z0-9_$]+ \) ;`
);
