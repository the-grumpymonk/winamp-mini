// Visualizer picker + faithful Winamp 2.x classic spectrum / oscilloscope overlays.
// Milkdrop itself is still Webamp + Butterchurn; this file just lets you choose
// a preset or a simple built-in visualizer, and remember that choice.
import butterchurnPresets from 'butterchurn-presets';
import packExtra from 'butterchurn-presets/lib/butterchurnPresetsExtra.min.js';
import packExtra2 from 'butterchurn-presets/lib/butterchurnPresetsExtra2.min.js';
import packMD1 from 'butterchurn-presets/lib/butterchurnPresetsMD1.min.js';
import {
  attachClassicVis,
  CLASSIC_DEFAULTS,
  migrateFalloff,
  FALLOFF_SEC_DEFAULT,
  FALLOFF_SEC_MIN,
  FALLOFF_SEC_MAX,
} from './classic-vis.js';

// The 10 most iconic / popular Butterchurn presets, leaning calmer to match
// Ric's taste. Everything else stays in the packs; the picker hides it unless
// "Show all" is on. Random / cycle always uses this list.
export const POPULAR_PRESETS = [
  'Flexi, martin + geiss - dedicated to the sherwin maxawow',
  '_Geiss - Desert Rose 2',
  'Geiss - Brain Zoom 4',
  'Aderrasi - Airhandler (Last Breath - Calm)',
  'cope - soar (v2.0)',
  'Flexi - mindblob [shiny mix]',
  'Unchained - Unified Drag 2',
  'Geiss + Flexi + Martin - disconnected',
  '_Geiss - Artifact 01',
  'Geiss - Reaction Diffusion 3',
];
const POPULAR_SET = new Set(POPULAR_PRESETS);

const TRANSITION_IMMEDIATE = 0;
const TRANSITION_USER = 2;

function asPack(mod) {
  const m = (mod && typeof mod.getPresets === 'function') ? mod : (mod && mod.default) ? mod.default : mod;
  if (m && typeof m.getPresets === 'function') return m.getPresets();
  return m || {};
}

let _catalogue = null;
export function loadAllPresets() {
  if (_catalogue) return _catalogue;
  const packs = [
    ['base', 'Base', asPack(butterchurnPresets)],
    ['extra', 'Extra', asPack(packExtra)],
    ['extra2', 'Extra 2', asPack(packExtra2)],
    ['md1', 'Milkdrop 1', asPack(packMD1)],
  ];
  const objects = {};
  const meta = [];
  for (const [id, label, presets] of packs) {
    for (const name of Object.keys(presets)) {
      if (typeof presets[name] !== 'object' || !presets[name]) continue;
      if (objects[name]) continue; // first pack wins on duplicates
      objects[name] = presets[name];
      meta.push({ name, pack: id, packLabel: label, author: authorOf(name) });
    }
  }
  meta.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  _catalogue = { objects, meta };
  return _catalogue;
}

export function authorOf(name) {
  const cleaned = String(name).replace(/^\s*(?:\[[^\]]+\]\s*)+/, '');
  const m = cleaned.match(/^(.+?)\s+-\s+/);
  if (!m) return 'Other';
  return m[1].trim().replace(/^_+/, '') || 'Other';
}

const DEFAULT_VIZ = {
  type: 'milkdrop',      // milkdrop | spectrum | oscilloscope
  mode: 'random',        // locked | favorites | random
  intervalSec: 30,
  preset: null,
  favorites: [],
  ...CLASSIC_DEFAULTS,
};

export function startVizControl(webamp, bridge, saved) {
  const hadSavedInterval = saved && saved.intervalSec != null;
  const state = {
    ...DEFAULT_VIZ,
    ...(saved && typeof saved === 'object' ? saved : {}),
  };
  // The first picker shipped a 15s Milkdrop default; if he never changed it, move to 30s.
  if (!hadSavedInterval || Number(saved.intervalSec) === 15) state.intervalSec = 30;
  state.intervalSec = Math.min(120, Math.max(3, Number(state.intervalSec) || 30));
  if (!Array.isArray(state.favorites)) state.favorites = [];
  if (state.type === 'fire') { state.type = 'spectrum'; if (!saved.coloring) state.coloring = 'fire'; }
  if (!['milkdrop', 'spectrum', 'oscilloscope'].includes(state.type)) state.type = 'milkdrop';
  if (!['locked', 'favorites', 'random'].includes(state.mode)) state.mode = 'random';
  if (!['normal', 'fire', 'line'].includes(state.coloring)) state.coloring = 'normal';
  if (!['wide', 'thin'].includes(state.bandwidth)) state.bandwidth = 'wide';
  // If he had Winamp 'Slowest' selected, move him to the new slower default.
  state.saFalloff = migrateFalloff(state.saFalloff, { slowerMeansDefault: true });
  state.saPeakFalloff = migrateFalloff(state.saPeakFalloff, { slowerMeansDefault: true });
  state.showAll = !!state.showAll;
  if (!['dots', 'lines', 'solid'].includes(state.oscStyle)) state.oscStyle = 'lines';
  state.peaks = state.peaks !== false;
  state.pixel = !!state.pixel;
  const clamp = (n, lo, hi, d) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  };
  state.oscSmooth = clamp(state.oscSmooth, 0, 10, CLASSIC_DEFAULTS.oscSmooth);
  state.sensitivity = clamp(state.sensitivity, 0.5, 4, CLASSIC_DEFAULTS.sensitivity);
  state.autoGain = !!state.autoGain;

  const catalogue = loadAllPresets();
  const allNames = catalogue.meta.map((p) => p.name);
  const curatedNames = POPULAR_PRESETS.filter((n) => allNames.includes(n));
  if (curatedNames.length < POPULAR_PRESETS.length) {
    console.warn('viz: missing popular presets', POPULAR_PRESETS.filter((n) => !allNames.includes(n)));
  }
  let timer = null;
  let persistTimer = null;
  let classic = null;
  let menuEl = null;

  function milkdropState() {
    return webamp.store.getState().milkdrop;
  }

  function currentName() {
    const md = milkdropState();
    if (md.currentPresetIndex == null) return state.preset;
    return md.presets[md.currentPresetIndex]?.name || state.preset;
  }

  function setFlag(key, type, want) {
    const cur = !!milkdropState()[key];
    if (cur !== want) webamp.store.dispatch({ type });
  }

  // Webamp's own 15s random cycler would fight lock / favorites / custom interval.
  function silenceWebampCycler() {
    setFlag('cycling', 'TOGGLE_PRESET_CYCLING', false);
    setFlag('randomize', 'TOGGLE_RANDOMIZE_PRESETS', false);
  }

  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      bridge.setSettings({
        viz: {
          type: state.type,
          mode: state.mode,
          intervalSec: state.intervalSec,
          preset: state.preset,
          favorites: state.favorites,
          coloring: state.coloring,
          bandwidth: state.bandwidth,
          peaks: state.peaks,
          saFalloff: state.saFalloff,
          saPeakFalloff: state.saPeakFalloff,
          oscStyle: state.oscStyle,
          pixel: !!state.pixel,
          oscSmooth: state.oscSmooth,
          sensitivity: state.sensitivity,
          autoGain: !!state.autoGain,
          showAll: !!state.showAll,
        },
      });
    }, 200);
  }

  function snapshot() {
    return {
      ready: true,
      type: state.type,
      mode: state.mode,
      intervalSec: state.intervalSec,
      preset: currentName(),
      favorites: state.favorites.slice(),
      presets: visiblePresets(),
      counts: {
        all: allNames.length,
        curated: curatedNames.length,
        visible: visiblePresets().length,
        favorites: state.favorites.length,
      },
      coloring: state.coloring,
      bandwidth: state.bandwidth,
      peaks: state.peaks,
      saFalloff: state.saFalloff,
      saPeakFalloff: state.saPeakFalloff,
      oscStyle: state.oscStyle,
      pixel: !!state.pixel,
      oscSmooth: state.oscSmooth,
      sensitivity: state.sensitivity,
      autoGain: !!state.autoGain,
      showAll: !!state.showAll,
    };
  }

  function publish() {
    bridge.vizPublish(snapshot());
  }

  function selectByName(name, transition) {
    if (!name) return;
    const md = milkdropState();
    const index = md.presets.findIndex((p) => p.name === name);
    if (index < 0) {
      console.log('viz: preset not in webamp list: ' + name);
      return;
    }
    webamp.store.dispatch({ type: 'PRESET_REQUESTED', index, addToHistory: true });
    webamp.store.dispatch({ type: 'SELECT_PRESET_AT_INDEX', index, transitionType: transition });
    state.preset = name;
    persist();
    publish();
  }

  function visiblePresets() {
    if (state.showAll) return catalogue.meta;
    return catalogue.meta.filter((p) => POPULAR_SET.has(p.name));
  }

  function pool() {
    // Favorites mode still uses whatever he starred (even if hidden).
    // Random / next-prev cycle only walks the popular 10.
    if (state.mode === 'favorites') {
      const favs = allNames.filter((n) => state.favorites.includes(n));
      if (favs.length) return favs;
    }
    return curatedNames;
  }

  function step(dir, random) {
    const list = pool();
    if (!list.length) return;
    const cur = currentName();
    let next;
    if (random) {
      if (list.length === 1) next = list[0];
      else {
        do { next = list[Math.floor(Math.random() * list.length)]; } while (next === cur);
      }
    } else {
      const i = list.indexOf(cur);
      const start = i < 0 ? 0 : i;
      next = list[(start + dir + list.length) % list.length];
    }
    selectByName(next, TRANSITION_USER);
  }

  function nextPreset() { step(1, state.mode === 'random'); }
  function prevPreset() { step(-1, false); }

  function restartTimer() {
    if (timer) { clearInterval(timer); timer = null; }
    const auto = state.type === 'milkdrop' && (state.mode === 'random' || state.mode === 'favorites');
    if (!auto) return;
    const ms = state.intervalSec * 1000;
    timer = setInterval(() => {
      const playing = webamp.store.getState().media.status === 'PLAYING';
      if (playing) nextPreset();
    }, ms);
  }

  function setMode(mode) {
    if (!['locked', 'favorites', 'random'].includes(mode)) return;
    if (mode === 'favorites' && !state.favorites.length) {
      console.log('viz: no favorites yet; add some with the star, then choose Cycle favorites');
    }
    state.mode = mode;
    silenceWebampCycler();
    persist();
    restartTimer();
    publish();
  }

  function setType(type) {
    if (!['milkdrop', 'spectrum', 'oscilloscope'].includes(type)) return;
    state.type = type;
    if (type !== 'milkdrop') {
      // Classic modes use the Milkdrop window as a canvas, so open it if needed.
      if (!webamp.store.getState().windows.genWindows.milkdrop?.open) {
        webamp.store.dispatch({ type: 'TOGGLE_WINDOW', windowId: 'milkdrop' });
        bridge.visualizerChanged(true);
      }
    }
    persist();
    restartTimer();
    syncClassic();
    publish();
  }

  function setIntervalSec(sec) {
    state.intervalSec = Math.min(120, Math.max(3, Number(sec) || 30));
    persist();
    restartTimer();
    publish();
  }

  function toggleFav(name) {
    if (!name) return;
    const i = state.favorites.indexOf(name);
    if (i >= 0) state.favorites = state.favorites.filter((n) => n !== name);
    else state.favorites = state.favorites.concat([name]);
    if (state.mode === 'favorites' && !state.favorites.length) setMode('locked');
    persist();
    publish();
  }

  // ---- Classic Winamp visualizers (VisPainter behavior, HD look by default) ----
  function ensureClassic() {
    if (classic && document.body.contains(classic.canvas) && classic.engine) return classic;
    const canvas = (classic && classic.canvas && document.body.contains(classic.canvas))
      ? classic.canvas
      : document.createElement('canvas');
    canvas.id = 'classic-viz';
    canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:2;pointer-events:none;display:none;';
    const engine = attachClassicVis({
      canvas,
      getAnalyser: () => webamp.media && webamp.media.getAnalyser && webamp.media.getAnalyser(),
      getColors: () => webamp.store.getState().display.skinColors,
      getOptions: () => state,
      getPlaying: () => webamp.store.getState().media.status === 'PLAYING',
    });
    classic = { canvas, engine };
    placeClassic();
    return classic;
  }

  function ensureHint() {
    if (!document.getElementById('viz-hint-style')) {
      const st = document.createElement('style');
      st.id = 'viz-hint-style';
      st.textContent = [
        '#viz-hint{position:absolute;left:0;right:0;bottom:6px;text-align:center;',
        'font:9px Tahoma,sans-serif;letter-spacing:.04em;',
        'color:rgba(210,210,200,.4);text-shadow:0 1px 2px rgba(0,0,0,.55);',
        'pointer-events:none;z-index:4;opacity:0;transition:opacity .9s ease;user-select:none;}',
        '#viz-hint.show{opacity:1;}',
      ].join('');
      document.head.appendChild(st);
    }
    const hostCanvas = document.querySelector('#webamp .gen-window canvas');
    const parent = hostCanvas && hostCanvas.parentElement;
    if (!parent) return;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    let hint = document.getElementById('viz-hint');
    if (!hint) {
      hint = document.createElement('div');
      hint.id = 'viz-hint';
      hint.textContent = 'Right-click for settings';
      parent.appendChild(hint);
      parent.addEventListener('mouseenter', () => hint.classList.add('show'));
      parent.addEventListener('mouseleave', () => hint.classList.remove('show'));
      requestAnimationFrame(() => {
        hint.classList.add('show');
        setTimeout(() => {
          if (!parent.matches(':hover')) hint.classList.remove('show');
        }, 2600);
      });
    } else if (hint.parentElement !== parent) {
      parent.appendChild(hint);
    }
  }

  function placeClassic() {
    const hostCanvas = document.querySelector('#webamp .gen-window canvas');
    const parent = hostCanvas && hostCanvas.parentElement;
    if (parent && getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    ensureHint();
    if (!classic) return;
    if (!parent) return;
    if (classic.canvas.parentElement !== parent) parent.appendChild(classic.canvas);
  }

  function stopClassic() {
    if (!classic) return;
    if (classic.engine) classic.engine.stop();
    classic.canvas.style.display = 'none';
  }

  function syncClassic() {
    if (state.type === 'milkdrop') { stopClassic(); return; }
    const c = ensureClassic();
    placeClassic();
    c.canvas.style.display = 'block';
    c.engine.start();
  }

  function setClassic(patch) {
    const allowed = {
      coloring: ['normal', 'fire', 'line'],
      bandwidth: ['wide', 'thin'],
      oscStyle: ['dots', 'lines', 'solid'],
    };
    if (patch.coloring && allowed.coloring.includes(patch.coloring)) state.coloring = patch.coloring;
    if (patch.bandwidth && allowed.bandwidth.includes(patch.bandwidth)) state.bandwidth = patch.bandwidth;
    if ('saFalloff' in patch) state.saFalloff = migrateFalloff(patch.saFalloff, { slowerMeansDefault: false });
    if ('saPeakFalloff' in patch) state.saPeakFalloff = migrateFalloff(patch.saPeakFalloff, { slowerMeansDefault: false });
    if (patch.oscStyle && allowed.oscStyle.includes(patch.oscStyle)) state.oscStyle = patch.oscStyle;
    if ('peaks' in patch) state.peaks = !!patch.peaks;
    if ('pixel' in patch) state.pixel = !!patch.pixel;
    if ('oscSmooth' in patch) {
      const v = Number(patch.oscSmooth);
      if (Number.isFinite(v)) state.oscSmooth = Math.min(10, Math.max(0, v));
    }
    if ('sensitivity' in patch) {
      const v = Number(patch.sensitivity);
      if (Number.isFinite(v)) state.sensitivity = Math.min(4, Math.max(0.5, v));
    }
    if ('autoGain' in patch) state.autoGain = !!patch.autoGain;
    const painterFields = ['coloring', 'bandwidth', 'oscStyle', 'peaks', 'pixel'];
    const resetPainter = painterFields.some((k) => k in patch);
    persist();
    // Slider-only changes are read each frame; do not rebuild the painter (that would reset falloff).
    if (resetPainter) syncClassic();
    else publish();
  }

  // ---- Right-click menu on the Milkdrop window ----
  function closeMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
    window.removeEventListener('mousedown', onMenuAway, true);
    window.removeEventListener('blur', closeMenu);
  }
  function onMenuAway(e) {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
  }
  function item(label, fn, extra) {
    const d = document.createElement('div');
    d.className = 'viz-menu-item' + (extra ? ' ' + extra : '');
    d.textContent = label;
    if (fn) d.addEventListener('click', (e) => { e.preventDefault(); closeMenu(); fn(); });
    return d;
  }
  function showMenu(x, y) {
    closeMenu();
    const m = document.createElement('div');
    m.id = 'viz-menu';
    const check = (cond) => (cond ? '✓ ' : '   ');
    m.appendChild(item('Preset Picker...\tL', () => bridge.openVizPicker()));
    m.appendChild(item(check(state.mode === 'locked') + 'Lock current preset', () => setMode('locked')));
    m.appendChild(item(check(state.mode === 'favorites') + 'Cycle favorites', () => setMode('favorites')));
    m.appendChild(item(check(state.mode === 'random') + 'Random all', () => setMode('random')));
    const sep = document.createElement('div'); sep.className = 'viz-menu-sep'; m.appendChild(sep);
    m.appendChild(item('Previous preset\t[', prevPreset));
    m.appendChild(item('Next preset\t]', nextPreset));
    const cur = currentName();
    if (cur) m.appendChild(item((state.favorites.includes(cur) ? '★ Remove favorite' : '☆ Add favorite') + '  ' + cur.slice(0, 32), () => toggleFav(cur)));
    const sep2 = document.createElement('div'); sep2.className = 'viz-menu-sep'; m.appendChild(sep2);
    const md = milkdropState();
    const isFs = md.display === 'FULLSCREEN';
    const isDesk = md.display === 'DESKTOP';
    m.appendChild(item(check(isFs) + 'Fullscreen', () => {
      webamp.store.dispatch({ type: 'SET_MILKDROP_FULLSCREEN', enabled: !isFs });
    }));
    m.appendChild(item(check(isDesk) + 'Desktop Mode', () => {
      webamp.store.dispatch({ type: 'SET_MILKDROP_DESKTOP', enabled: !isDesk });
    }));
    m.appendChild(item('Close visualizer', () => {
      if (webamp.store.getState().windows.genWindows.milkdrop?.open) {
        webamp.store.dispatch({ type: 'TOGGLE_WINDOW', windowId: 'milkdrop' });
        bridge.visualizerChanged(false);
      }
    }));
    document.body.appendChild(m);
    const pad = 4;
    const rw = m.offsetWidth, rh = m.offsetHeight;
    m.style.left = Math.min(x, window.innerWidth - rw - pad) + 'px';
    m.style.top = Math.min(y, window.innerHeight - rh - pad) + 'px';
    menuEl = m;
    window.addEventListener('mousedown', onMenuAway, true);
    window.addEventListener('blur', closeMenu);
  }

  function onContextMenu(e) {
    const gw = e.target.closest && e.target.closest('#webamp .gen-window');
    if (!gw) return;
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY);
  }

  function isTyping(e) {
    const t = e.target;
    if (!t) return false;
    const tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable;
  }

  function inMilkdrop(e) {
    return !!(e.target && e.target.closest && e.target.closest('#webamp .gen-window'));
  }

  function onKey(e) {
    if (e.repeat || isTyping(e) || e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.key;
    if (k === 'l' || k === 'L') {
      e.preventDefault(); e.stopPropagation();
      bridge.openVizPicker();
      return;
    }
    if (k === '[') { e.preventDefault(); e.stopPropagation(); prevPreset(); return; }
    if (k === ']') { e.preventDefault(); e.stopPropagation(); nextPreset(); return; }
    if (k === 'ScrollLock') { e.preventDefault(); e.stopPropagation(); setMode(state.mode === 'locked' ? 'random' : 'locked'); return; }
    // When cycling favorites, take over Webamp's next/prev so we stay in the fav list.
    if (state.mode === 'favorites' && inMilkdrop(e)) {
      if (k === ' ' || k === 'h' || k === 'H') { e.preventDefault(); e.stopPropagation(); nextPreset(); return; }
      if (k === 'Backspace') { e.preventDefault(); e.stopPropagation(); prevPreset(); return; }
    }
  }

  function handleCmd(cmd) {
    if (!cmd || !cmd.op) return { ok: false };
    switch (cmd.op) {
      case 'select': selectByName(cmd.name, TRANSITION_USER); break;
      case 'fav': toggleFav(cmd.name); break;
      case 'mode': setMode(cmd.mode); break;
      case 'type': setType(cmd.type); break;
      case 'interval': setIntervalSec(cmd.intervalSec); break;
      case 'next': nextPreset(); break;
      case 'prev': prevPreset(); break;
      case 'lockCurrent':
        state.preset = currentName();
        setMode('locked');
        break;
      case 'classic': setClassic(cmd); break;
      case 'showAll':
        state.showAll = !!cmd.showAll;
        persist();
        publish();
        break;
      default: return { ok: false };
    }
    return { ok: true };
  }

  function waitForPresets(then) {
    const start = Date.now();
    const tick = () => {
      const n = milkdropState().presets.length;
      if (n > 0) then();
      else if (Date.now() - start < 8000) setTimeout(tick, 100);
      else { console.log('viz: presets never arrived'); then(); }
    };
    tick();
  }

  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onKey, true);
  bridge.onVizPull(publish);
  bridge.onVizCmd(handleCmd);

  waitForPresets(() => {
    silenceWebampCycler();
    if (state.preset && allNames.includes(state.preset)) selectByName(state.preset, TRANSITION_IMMEDIATE);
    else if (state.mode === 'random') step(1, true);
    restartTimer();
    syncClassic();
    ensureHint();
    publish();
    console.log('viz picker ready: ' + curatedNames.length + '/' + allNames.length + ' presets, mode=' + state.mode + ', type=' + state.type);
  });

  // If the Milkdrop window is re-opened, put the classic canvas / hint back.
  setInterval(() => { placeClassic(); }, 1000);

  return { handleCmd, publish, catalogue };
}
