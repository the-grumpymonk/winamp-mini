// The Visualizer picker window: talks to the player through window.bridge.
// The preload already exposes `bridge` as a global, so do not redeclare it.
const api = window.bridge;
let state = {
  ready: false, presets: [], favorites: [], type: 'milkdrop', mode: 'random', intervalSec: 30, preset: null,
  counts: { all: 0, curated: 10, visible: 10, favorites: 0 },
  coloring: 'normal', bandwidth: 'wide', peaks: true, saFalloff: 1.6, saPeakFalloff: 1.6, oscStyle: 'lines', pixel: false,
  oscSmooth: 7, sensitivity: 1.8, autoGain: false, showAll: false,
};

const FALLOFF_SEC_MIN = 0.125;
const FALLOFF_SEC_MAX = 2.0;
const FALLOFF_SEC_DEFAULT = 1.6;
const FALLOFF_TICKS = [
  { sec: 2.0, label: '' },
  { sec: 15 / (3 / 16 * 60), label: 'Slowest' },
  { sec: 15 / (6 / 16 * 60), label: 'Slow' },
  { sec: 15 / (12 / 16 * 60), label: 'Normal' },
  { sec: 15 / (16 / 16 * 60), label: 'Fast' },
  { sec: 0.125, label: 'Fastest' },
];
function clampFalloffSec(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return FALLOFF_SEC_DEFAULT;
  return Math.min(FALLOFF_SEC_MAX, Math.max(FALLOFF_SEC_MIN, v));
}
function falloffSecToSlider(sec) {
  const s = clampFalloffSec(sec);
  return (Math.log(s) - Math.log(FALLOFF_SEC_MAX)) / (Math.log(FALLOFF_SEC_MIN) - Math.log(FALLOFF_SEC_MAX)) * 100;
}
function falloffSliderToSec(pos) {
  const p = Math.min(100, Math.max(0, Number(pos) || 0));
  return Math.exp(Math.log(FALLOFF_SEC_MAX) + (p / 100) * (Math.log(FALLOFF_SEC_MIN) - Math.log(FALLOFF_SEC_MAX)));
}
function falloffLabel(sec) {
  const s = clampFalloffSec(sec);
  for (const tick of FALLOFF_TICKS) {
    if (!tick.label) continue;
    if (Math.abs(s - tick.sec) / tick.sec < 0.08) return tick.label;
  }
  return s.toFixed(1) + 's';
}
function setupFalloffTicks() {
  const list = $('falloffTicks');
  const legend = $('falloffLegend');
  if (!list || list.dataset.ready) return;
  list.dataset.ready = '1';
  for (const tick of FALLOFF_TICKS) {
    const opt = document.createElement('option');
    opt.value = String(Math.round(falloffSecToSlider(tick.sec)));
    list.appendChild(opt);
    if (!tick.label) continue;
    const s = document.createElement('span');
    s.textContent = tick.label;
    s.style.left = falloffSecToSlider(tick.sec) + '%';
    legend.appendChild(s);
  }
}

const $ = (id) => document.getElementById(id);
const listEl = $('list');
const qEl = $('q');
const packEl = $('pack');
const authorEl = $('author');
const favsOnlyEl = $('favsOnly');
const intervalEl = $('interval');
const statusEl = $('status');

function applyStyle(s) {
  if (!s) return;
  const r = document.documentElement.style;
  if (s.normal) r.setProperty('--fg', s.normal);
  if (s.current) r.setProperty('--cur', s.current);
  if (s.normalbg) r.setProperty('--bg', s.normalbg);
  if (s.selectedbg || s.currentbg) r.setProperty('--sel', s.selectedbg || s.currentbg);
  if (s.font) r.setProperty('--font', `"${String(s.font).replace(/"/g, '')}"`);
}

function fillFilters() {
  const packs = new Map();
  const authors = new Map();
  for (const p of state.presets || []) {
    packs.set(p.pack, p.packLabel);
    authors.set(p.author, (authors.get(p.author) || 0) + 1);
  }
  const keepPack = packEl.value;
  const keepAuthor = authorEl.value;
  packEl.innerHTML = '';
  const allP = document.createElement('option'); allP.value = ''; allP.textContent = 'All packs'; packEl.appendChild(allP);
  for (const [id, label] of packs) {
    const o = document.createElement('option'); o.value = id; o.textContent = label; packEl.appendChild(o);
  }
  packEl.value = packs.has(keepPack) ? keepPack : '';
  authorEl.innerHTML = '';
  const allA = document.createElement('option'); allA.value = ''; allA.textContent = 'All authors'; authorEl.appendChild(allA);
  [...authors.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' })).forEach(([name, n]) => {
    const o = document.createElement('option'); o.value = name; o.textContent = name + ' (' + n + ')'; authorEl.appendChild(o);
  });
  authorEl.value = authors.has(keepAuthor) ? keepAuthor : '';
}

function filtered() {
  const q = qEl.value.trim().toLowerCase();
  const pack = packEl.value;
  const author = authorEl.value;
  const favsOnly = favsOnlyEl.checked;
  const favs = new Set(state.favorites || []);
  return (state.presets || []).filter((p) => {
    if (pack && p.pack !== pack) return false;
    if (author && p.author !== author) return false;
    if (favsOnly && !favs.has(p.name)) return false;
    if (q && !p.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderList() {
  const rows = filtered();
  const favs = new Set(state.favorites || []);
  listEl.textContent = '';
  if (!state.ready) {
    const d = document.createElement('div'); d.id = 'empty'; d.textContent = 'Loading presets…'; listEl.appendChild(d); return;
  }
  if (state.type !== 'milkdrop') {
    const d = document.createElement('div'); d.id = 'empty';
    const kind = state.type === 'oscilloscope' ? 'oscilloscope' : 'spectrum analyzer';
    const n = state.showAll ? (state.counts.all || 0) : (state.counts.curated || state.counts.visible || 10);
    d.textContent = 'Classic Winamp ' + kind + ' is on (full-window, skin viscolor palette' + (state.pixel ? ', pixel 76×16' : '') + '). Switch Type back to Milkdrop to browse the ' + n + ' Milkdrop presets.';
    listEl.appendChild(d);
    statusEl.textContent = (state.type === 'oscilloscope' ? 'oscilloscope · ' + (state.oscStyle || 'lines') : 'spectrum · ' + (state.coloring || 'normal') + ' / ' + ((state.bandwidth === 'thin') ? 'thin' : 'thick')) + ' · click Milkdrop to return to presets';
    return;
  }
  if (!rows.length) {
    const d = document.createElement('div'); d.id = 'empty'; d.textContent = 'No presets match.'; listEl.appendChild(d);
  } else {
    const hdr = document.createElement('div');
    hdr.className = 'hdr';
    hdr.textContent = rows.length + ' preset' + (rows.length === 1 ? '' : 's');
    listEl.appendChild(hdr);
    const frag = document.createDocumentFragment();
    for (const p of rows) {
      const row = document.createElement('div');
      row.className = 'item' + (p.name === state.preset ? ' current' : '') + (favs.has(p.name) ? ' fav' : '');
      row.dataset.name = p.name;
      const star = document.createElement('span');
      star.className = 'star';
      star.textContent = favs.has(p.name) ? '★' : '☆';
      star.title = favs.has(p.name) ? 'Remove favorite' : 'Add favorite';
      star.addEventListener('click', (e) => { e.stopPropagation(); api.cmd({ op: 'fav', name: p.name }); });
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = p.name;
      name.title = p.name;
      const pack = document.createElement('span');
      pack.className = 'pack';
      pack.textContent = p.packLabel;
      row.appendChild(star);
      row.appendChild(name);
      row.appendChild(pack);
      row.addEventListener('click', () => api.cmd({ op: 'select', name: p.name }));
      row.addEventListener('dblclick', () => api.cmd({ op: 'select', name: p.name }));
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
    const cur = listEl.querySelector('.item.current');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  const modeLabel = state.mode === 'locked' ? 'locked' : state.mode === 'favorites' ? 'cycling favorites' : 'random';
  const shown = state.showAll ? (state.counts.all || 0) : (state.counts.curated || state.counts.visible || 10);
  statusEl.textContent = shown + (state.showAll ? ' presets' : ' popular presets') + ' · ' + (state.favorites || []).length + ' starred · ' + modeLabel
    + (state.preset ? ' · ' + state.preset : '')
    + '  —  L picker · [ ] prev/next';
}

function syncClassicOpts() {
  const classic = state.type === 'spectrum' || state.type === 'oscilloscope';
  $('classicOpts').style.display = classic ? '' : 'none';
  $('saOpts').style.display = state.type === 'spectrum' ? '' : 'none';
  $('saFalloffs').style.display = state.type === 'spectrum' ? '' : 'none';
  $('saGain').style.display = state.type === 'spectrum' ? '' : 'none';
  $('oscOpts').style.display = state.type === 'oscilloscope' ? '' : 'none';
  // Milkdrop cycle controls stay visible in all types (they apply when you go back).
  for (const el of document.querySelectorAll('input[name=coloring]')) el.checked = el.value === (state.coloring || 'normal');
  for (const el of document.querySelectorAll('input[name=bandwidth]')) el.checked = el.value === (state.bandwidth || 'wide');
  for (const el of document.querySelectorAll('input[name=oscStyle]')) el.checked = el.value === (state.oscStyle || 'lines');
  $('peaks').checked = state.peaks !== false;
  setupFalloffTicks();
  const fo = clampFalloffSec(state.saFalloff);
  const pk = clampFalloffSec(state.saPeakFalloff);
  if (document.activeElement !== $('saFalloff')) $('saFalloff').value = String(Math.round(falloffSecToSlider(fo)));
  if (document.activeElement !== $('saPeakFalloff')) $('saPeakFalloff').value = String(Math.round(falloffSecToSlider(pk)));
  $('saFalloffVal').textContent = falloffLabel(fo);
  $('saPeakFalloffVal').textContent = falloffLabel(pk);
  if ($('showAll')) $('showAll').checked = !!state.showAll;
  $('pixel').checked = !!state.pixel;
  $('autoGain').checked = !!state.autoGain;
  const sens = (state.sensitivity != null) ? Number(state.sensitivity) : 1.8;
  if (document.activeElement !== $('sensitivity')) $('sensitivity').value = String(sens);
  $('sensitivityVal').textContent = (Number.isFinite(sens) ? sens : 1.8).toFixed(1) + '×';
  const sm = (state.oscSmooth != null) ? Number(state.oscSmooth) : 7;
  if (document.activeElement !== $('oscSmooth')) $('oscSmooth').value = String(sm);
  $('oscSmoothVal').textContent = String(Number.isFinite(sm) ? sm : 7);
}

function syncControls() {
  for (const el of document.querySelectorAll('input[name=type]')) el.checked = el.value === state.type;
  for (const el of document.querySelectorAll('input[name=mode]')) el.checked = el.value === state.mode;
  if (document.activeElement !== intervalEl) intervalEl.value = String(state.intervalSec || 30);
  $('lockBtn').classList.toggle('on', state.mode === 'locked');
  syncClassicOpts();
}

function apply(next) {
  if (!next) return;
  if (!next.ready && state.ready) return;
  const prevCount = (state.presets && state.presets.length) || 0;
  state = next;
  if (state.style) applyStyle(state.style);
  const nextCount = (state.presets && state.presets.length) || 0;
  if (nextCount && nextCount !== prevCount) fillFilters();
  else if (!prevCount && nextCount) fillFilters();
  syncControls();
  renderList();
}

function sendClassic(patch) { api.cmd({ op: 'classic', ...patch }); }

for (const el of document.querySelectorAll('input[name=type]')) {
  el.addEventListener('change', () => { if (el.checked) api.cmd({ op: 'type', type: el.value }); });
}
for (const el of document.querySelectorAll('input[name=mode]')) {
  el.addEventListener('change', () => { if (el.checked) api.cmd({ op: 'mode', mode: el.value }); });
}
for (const el of document.querySelectorAll('input[name=coloring]')) {
  el.addEventListener('change', () => { if (el.checked) sendClassic({ coloring: el.value }); });
}
for (const el of document.querySelectorAll('input[name=bandwidth]')) {
  el.addEventListener('change', () => { if (el.checked) sendClassic({ bandwidth: el.value }); });
}
for (const el of document.querySelectorAll('input[name=oscStyle]')) {
  el.addEventListener('change', () => { if (el.checked) sendClassic({ oscStyle: el.value }); });
}
$('peaks').addEventListener('change', () => sendClassic({ peaks: $('peaks').checked }));
function sendFalloff(which) {
  const sec = falloffSliderToSec($(which).value);
  $(which + 'Val').textContent = falloffLabel(sec);
  const patch = {};
  patch[which] = sec;
  sendClassic(patch);
}
$('saFalloff').addEventListener('input', () => sendFalloff('saFalloff'));
$('saPeakFalloff').addEventListener('input', () => sendFalloff('saPeakFalloff'));
$('showAll').addEventListener('change', () => api.cmd({ op: 'showAll', showAll: $('showAll').checked }));
$('pixel').addEventListener('change', () => sendClassic({ pixel: $('pixel').checked }));
function fmtSens() {
  const v = Number($('sensitivity').value);
  $('sensitivityVal').textContent = v.toFixed(1) + '×';
  return v;
}
$('sensitivity').addEventListener('input', () => sendClassic({ sensitivity: fmtSens() }));
$('autoGain').addEventListener('change', () => sendClassic({ autoGain: $('autoGain').checked }));
$('oscSmooth').addEventListener('input', () => {
  const v = Number($('oscSmooth').value);
  $('oscSmoothVal').textContent = String(v);
  sendClassic({ oscSmooth: v });
});
intervalEl.addEventListener('change', () => api.cmd({ op: 'interval', intervalSec: intervalEl.value }));
$('lockBtn').addEventListener('click', () => api.cmd({ op: 'lockCurrent' }));
$('prevBtn').addEventListener('click', () => api.cmd({ op: 'prev' }));
$('nextBtn').addEventListener('click', () => api.cmd({ op: 'next' }));
qEl.addEventListener('input', renderList);
packEl.addEventListener('change', renderList);
authorEl.addEventListener('change', renderList);
favsOnlyEl.addEventListener('change', renderList);
$('closeX').addEventListener('click', () => api.close());

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { api.close(); return; }
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) {
    if (e.key === 'Enter' && e.target === qEl) {
      const rows = filtered();
      if (rows.length) api.cmd({ op: 'select', name: rows[0].name });
    }
    return;
  }
  if (e.key === '[') api.cmd({ op: 'prev' });
  if (e.key === ']') api.cmd({ op: 'next' });
  if (e.key === 'l' || e.key === 'L') api.close();
});

api.onUpdate(apply);
api.get().then((s) => { if (s) apply(s); }).catch(() => {});
