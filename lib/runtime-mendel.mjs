/**
 * Injected Electron renderer runtimes for Mendel flags and the Developer panel
 * flag picker. Each export is serialized via `Function.prototype.toString()`
 * into `main.js`, so functions must stay self-contained (no module-scope reads).
 */

export function createMendelRuntime({ unlocked, nativeBools, nativeStrs, mkExp, hydrateTimeout = 2000 }) {
  const OVR_KEY = 'jetski.developer.customFlagOverrides';
  const notifiers = [];
  let ovrMap = {};
  let ovrSig = '[]';
  let ovrLoaded = false;
  let storageBound = false;
  let storageSvc = null;
  let lastGood = null;
  let hydrateState = 'idle';
  let hydrateP = null;

  const registerNotifier = (fn) => {
    if (typeof fn !== 'function') return () => {};
    notifiers.push(fn);
    return () => {
      const i = notifiers.indexOf(fn);
      if (i >= 0) notifiers.splice(i, 1);
    };
  };

  const notify = () => {
    for (const fn of notifiers) {
      try { fn(); } catch {}
    }
  };

  const setOvrMap = (obj) => {
    const next = {};
    const keys = [];
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const k of Object.keys(obj)) {
        if (typeof obj[k] === 'boolean') {
          next[k] = obj[k];
          keys.push(k);
        }
      }
    }
    keys.sort();
    const sig = JSON.stringify(keys.map((k) => [k, next[k]]));
    const changed = !ovrLoaded || sig !== ovrSig;
    ovrMap = next;
    ovrSig = sig;
    ovrLoaded = true;
    if (changed) notify();
  };

  const syncRawOvr = (raw) => {
    let parsed = {};
    if (typeof raw === 'string' && raw) {
      try { parsed = JSON.parse(raw); } catch {}
    }
    setOvrMap(parsed);
  };

  const bindStorage = (res) => {
    try {
      const s = res?.storageService;
      if (s && typeof s.get === 'function') {
        storageSvc = s;
        if (typeof s.store === 'function' && s.get('contextUsageIndicatorEnabled') == null) {
          try { s.store('contextUsageIndicatorEnabled', 'true'); } catch {}
        }
        storageBound = true;
        hydrateState = 'done';
        syncRawOvr(s.get(OVR_KEY));
        s.onDidChange?.((ch) => {
          if (ch && Object.hasOwn(ch, OVR_KEY)) syncRawOvr(ch[OVR_KEY]);
        });
      }
    } catch {}
    return res;
  };

  const hydrateDevStorage = () => {
    if (storageBound || hydrateState === 'done') return Promise.resolve(true);
    if (hydrateState === 'pending' && hydrateP) return hydrateP;
    hydrateState = 'pending';
    hydrateP = (async () => {
      let timer = null;
      try {
        const ns = globalThis.window?.nativeStorage;
        if (!ns?.getItems) {
          hydrateState = 'done';
          return;
        }
        const timeout = new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error('nativeStorage.getItems timed out')), hydrateTimeout);
        });
        const items = (await Promise.race([Promise.resolve(ns.getItems()), timeout])) || {};
        if (!storageBound) syncRawOvr(items[OVR_KEY]);
        hydrateState = 'done';
      } catch {
        hydrateState = 'idle';
        hydrateP = null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return hydrateP;
  };

  const ovr = (k, v) => (ovrLoaded && Object.hasOwn(ovrMap, k) ? ovrMap[k] : v);

  // Success-empty clears cache; only a failed fetch (`raw === undefined`) keeps last-known-good.
  const resolveExperiments = (raw) => {
    if (Array.isArray(raw)) {
      lastGood = raw.length > 0 ? raw : null;
      return lastGood || [];
    }
    return lastGood || [];
  };

  const normalizeMendel = (list) => {
    if (Array.isArray(list) && list.length > 0) {
      const out = list.slice();
      for (const u of unlocked) {
        const idx = out.findIndex((x) => x && x.keyString === u);
        if (idx >= 0) out[idx] = mkExp(u);
        else out.push(mkExp(u));
      }
      return out;
    }
    return [
      ...nativeBools.map((k) => mkExp(k)),
      ...Object.entries(nativeStrs).map(([k, v]) => mkExp(k, v)),
    ];
  };

  hydrateDevStorage();
  return {
    registerNotifier,
    setOvrMap,
    bindStorage,
    hydrateDevStorage,
    ovr,
    resolveExperiments,
    normalizeMendel,
    getStorage: () => storageSvc,
    get hydrateState() { return hydrateState; },
  };
}

export function renderFlagPicker(R, Button, { suggestedFlags, onAdd }) {
  const h = R.createElement;
  const [query, setQuery] = R.useState('');
  const [open, setOpen] = R.useState(false);
  const [active, setActive] = R.useState(0);
  const box = R.useRef(null);
  const listRef = R.useRef(null);
  const q = query.trim().toLowerCase();
  const matches = q ? suggestedFlags.filter((x) => x.toLowerCase().includes(q)) : suggestedFlags;
  const listId = 'agy-flag-picker-listbox';
  const optionId = (i) => `agy-flag-picker-option-${i}`;

  R.useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  R.useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current.querySelector('[data-active="1"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  R.useEffect(() => { setActive(0); }, [q, open]);

  const commit = (picked) => {
    const v = (typeof picked === 'string' ? picked : query).trim();
    if (!v) return;
    onAdd(v);
    setQuery('');
    setOpen(false);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, Math.max(matches.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit(open ? matches[active] : undefined);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false);
    }
  };

  const activeOpt = open && matches.length > 0 ? matches[active] : undefined;
  return h(
    'div',
    { ref: box, className: 'relative', onBlur: (e) => { if (box.current && !box.current.contains(e.relatedTarget)) setOpen(false); } },
    h(
      'div',
      { className: 'flex items-center gap-2' },
      h('input', {
        type: 'text',
        value: query,
        placeholder: "Turn on a flag you don't have",
        'aria-label': 'Custom flag to turn on',
        'aria-expanded': open,
        'aria-controls': open ? listId : undefined,
        'aria-activedescendant': typeof activeOpt === 'string' ? optionId(active) : undefined,
        'aria-autocomplete': 'list',
        role: 'combobox',
        onChange: (e) => { setQuery(e.target.value); setOpen(true); },
        onFocus: () => setOpen(true),
        onKeyDown,
        className: 'flex-1 h-7 px-2 text-sm bg-secondary text-foreground rounded-md border border-border outline-none placeholder:text-muted-foreground',
      }),
      h(Button, { variant: 'outline', size: 'sm', disabled: !query.trim(), onClick: () => commit() }, 'Add')
    ),
    open && matches.length > 0 && h(
      'div',
      { id: listId, role: 'listbox', ref: listRef, className: 'absolute left-0 right-0 bottom-full mb-1 z-50 max-h-64 overflow-y-auto bg-card border border-border rounded-md shadow-lg py-1' },
      matches.map((x, i) =>
        h('div', {
          key: x,
          id: optionId(i),
          role: 'option',
          'aria-selected': i === active,
          'data-active': i === active ? '1' : '0',
          onMouseDown: (e) => { e.preventDefault(); commit(x); },
          onMouseEnter: () => setActive(i),
          className: `px-2 py-1 text-xs font-mono cursor-pointer truncate ${i === active ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`,
        }, x)
      )
    )
  );
}
