// The web page inside the window: Webamp draws the classic player; this file
// swaps Webamp's built-in audio engine for a "remote control" that drives Spotify.
import Webamp from 'webamp';
import butterchurn from 'butterchurn';
import { loadAllPresets, startVizControl } from './viz-control.js';

const bridge = window.bridge;
const TRACK_ID_URL = 'spotify://now-playing';
let webamp = null;
let suppress = 0; // >0 while we copy Spotify's state into Webamp (don't echo it back)
const quietly = (fn) => { suppress++; try { fn(); } finally { suppress--; } };

// ---- Audio capture for the visualizers (system "monitor" = what the speakers play) ----
async function captureMonitor(ctx, analyser) {
  try {
    // Ask once so device labels become visible, then pick the "Monitor of ..." source.
    let stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    console.log('audio inputs: ' + inputs.map((d) => d.label || d.deviceId).join(' | '));
    const monitor = inputs.find((d) => /monitor/i.test(d.label));
    const constraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };
    stream.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia({
      audio: monitor ? { ...constraints, deviceId: { exact: monitor.deviceId } } : constraints, // default = PULSE_SOURCE monitor
    });
    const label = stream.getAudioTracks()[0]?.label || '?';
    console.log('visualizer capturing from: ' + label + (monitor ? ' (matched monitor device)' : ' (default input; PULSE_SOURCE points it at the monitor)'));
    const src = ctx.createMediaStreamSource(stream);
    src.connect(analyser); // NOT connected to the speakers, so there is no echo
    window.__capture = { ok: true, label };
  } catch (e) {
    console.log('visualizer audio capture FAILED: ' + e.name + ': ' + e.message);
    window.__capture = { ok: false, error: e.message };
  }
}

// ---- A fake "media engine" that Webamp talks to; every call goes to Spotify ----
class SpotifyMedia {
  constructor() {
    this._listeners = {};
    this._context = new AudioContext();
    this._analyser = this._context.createAnalyser();
    this._analyser.fftSize = 2048;
    this._analyser.smoothingTimeConstant = 0.0;
    this._elapsed = 0;
    this._duration = 0;
    captureMonitor(this._context, this._analyser);
    // Butterchurn reads webamp.media._context; keep it running.
    setInterval(() => { if (this._context.state === 'suspended') this._context.resume(); }, 2000);
  }
  on(event, cb) { (this._listeners[event] ||= []).push(cb); return () => {}; }
  _emit(event) { (this._listeners[event] || []).forEach((cb) => cb()); }
  getAnalyser() { return this._analyser; }
  timeElapsed() { return this._elapsed; }
  duration() { return this._duration; }
  timeRemaining() { return this._duration - this._elapsed; }
  percentComplete() { return this._duration ? (100 * this._elapsed) / this._duration : 0; }
  async play() { if (!suppress) await bridge.spotify('play'); }
  pause() { if (!suppress) bridge.spotify('pause'); }
  stop() { if (!suppress) { bridge.spotify('stop'); this._elapsed = 0; this._emit('timeupdate'); } }
  seekToPercentComplete(p) { if (!suppress && this._duration) this.seekToTime((p / 100) * this._duration); }
  seekToTime(t) { if (!suppress) { this._elapsed = t; bridge.spotify('seek', t); this._emit('timeupdate'); } }
  setVolume(v) { if (!suppress) bridge.spotify('volume', v / 100); }
  // Spotify's audio can't be routed through Webamp, so balance/preamp/EQ are cosmetic.
  setBalance() {} setPreamp() {} setEqBand() {} disableEq() {} enableEq() {}
  async loadFromUrl() { this._emit('fileLoaded'); }
  dispose() {}
}

// ---- Copy Spotify's state into Webamp's display ----
let last = {};
// Stay quiet until Spotify has reported a value, so startup doesn't turn shuffle off.
let knownShuffle = null;
let shuffleReady = false;
function syncFromSpotify(s) {
  if (!webamp) return;
  const store = webamp.store;
  const media = webamp.media;
  const id = store.getState().playlist.currentTrack ?? store.getState().playlist.trackOrder[0];
  if (id == null) return;
  const trackKey = s.available ? `${s.trackId}|${s.title}|${s.artist}` : 'offline';
  if (trackKey !== last.trackKey) {
    store.dispatch({ type: 'SET_MEDIA_TAGS', id,
      title: s.available ? s.title || 'Unknown title' : 'Spotify is not running - press Play to start it',
      artist: s.available ? s.artist : '', album: s.album, albumArtUrl: s.artUrl,
      bitrate: 320000, sampleRate: 44100, numberOfChannels: 2 });
    store.dispatch({ type: 'SET_MEDIA', id, length: s.length || 0, kbps: '320', khz: '44', channels: 2 });
  }
  media._duration = s.length || 0;
  media._elapsed = Math.min(s.position || 0, media._duration || Infinity);
  media._emit('timeupdate');
  if (s.status !== last.status) {
    const cur = store.getState().media.status;
    quietly(() => {
      if (s.status === 'Playing' && cur !== 'PLAYING') store.dispatch({ type: 'IS_PLAYING' });
      if (s.status === 'Paused' && cur !== 'PAUSED') store.dispatch({ type: 'PAUSE' });
      if (s.status === 'Stopped' && cur !== 'STOPPED') store.dispatch({ type: 'STOP' });
    });
  }
  const vol = Math.round((s.volume ?? 1) * 100);
  if (vol !== last.vol && Math.abs(vol - store.getState().media.volume) > 1) {
    quietly(() => store.dispatch({ type: 'SET_VOLUME', volume: vol }));
  }
  if (typeof s.shuffle === 'boolean') {
    shuffleReady = true;
    if (s.shuffle !== !!store.getState().media.shuffle) {
      quietly(() => store.dispatch({ type: 'TOGGLE_SHUFFLE' }));
      console.log('shuffle button ' + (s.shuffle ? 'on' : 'off'));
    } else knownShuffle = s.shuffle;
  }
  last = { trackKey, status: s.status, vol, shuffle: s.shuffle };
}

// ---- Buttons Webamp can't map on its own: next/prev go to Spotify, Eject opens the skin picker ----
function interceptButtons() {
  const handler = (e) => {
    const t = e.target.closest && e.target.closest('#next, #previous, #eject, #play, #close, #minimize');
    if (!t) return;
    if (t.id === 'play') {
      bridge.spotifyState().then((s) => { if (!s.available) bridge.launchSpotify(); });
      return; // let Webamp handle play normally too
    }
    e.stopPropagation(); e.preventDefault();
    if (t.id === 'next') bridge.spotify('next');
    if (t.id === 'previous') bridge.spotify('previous');
    if (t.id === 'eject') bridge.openSkins();
    if (t.id === 'close') bridge.close();
    if (t.id === 'minimize') bridge.minimize();
  };
  window.addEventListener('click', handler, true);

  // Clicking the scrolling track title opens the music browser. The title can also be
  // dragged to scroll it, so only a click that barely moved counts.
  let down = null;
  window.addEventListener('pointerdown', (e) => { down = e.target.closest && e.target.closest('#marquee') ? [e.clientX, e.clientY] : null; }, true);
  window.addEventListener('pointerup', (e) => {
    if (!down || !(e.target.closest && e.target.closest('#marquee'))) return;
    if (Math.abs(e.clientX - down[0]) + Math.abs(e.clientY - down[1]) < 4) bridge.openMusic();
    down = null;
  }, true);
}

// Send the skin's playlist colors + font to the music browser so it matches the player.
let lastStyleKey = '';
function pushSkinStyle() {
  const st = webamp.store.getState().display.skinPlaylistStyle;
  const key = JSON.stringify(st || {});
  if (key !== lastStyleKey) { lastStyleKey = key; bridge.setSkinStyle(st || null); }
}

// ---- Shrink/grow the real window to fit whichever Webamp windows are open ----
function autoFit() {
  let lastKey = '';
  const ORDER = [['main', '#main-window'], ['equalizer', '#equalizer-window'], ['milkdrop', '#webamp .gen-window'], ['playlist', '#playlist-window']];
  const tick = () => {
    // Keep open windows stacked neatly under the main window (no gaps when one is closed).
    const gw = webamp.store.getState().windows.genWindows;
    let y = 0; const moves = {};
    for (const [id, sel] of ORDER) {
      const el = document.querySelector(sel);
      if (!gw[id] || !gw[id].open || !el) continue;
      if (gw[id].position.x !== 0 || gw[id].position.y !== y) moves[id] = { x: 0, y };
      y += Math.round(el.getBoundingClientRect().height);
    }
    if (Object.keys(moves).length) webamp.store.dispatch({ type: 'UPDATE_WINDOW_POSITIONS', positions: moves, absolute: true });
    const rects = [...document.querySelectorAll('#webamp .window')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
    if (rects.length) {
      const w = Math.max(...rects.map((r) => r.right));
      const h = Math.max(...rects.map((r) => r.bottom));
      const key = `${Math.ceil(w)}x${Math.ceil(h)}`;
      if (key !== lastKey) { lastKey = key; bridge.fit(w, h); }
    }
  };
  setInterval(tick, 300);
}

async function main() {
  const settings = await bridge.getSettings();
  const toSkinList = (list) => list.map((s) => ({ url: s.url, name: s.name }));
  webamp = new Webamp({
    initialTracks: [{ url: TRACK_ID_URL, duration: 0, metaData: { artist: 'Spotify', title: 'Connecting...' } }],
    initialSkin: settings.skin ? { url: settings.skin.url } : undefined,
    availableSkins: toSkinList(settings.localSkins || []),
    enableDoubleSizeMode: !!settings.doubled,
    windowLayout: {
      main: { position: { top: 0, left: 0 } },
      equalizer: { position: { top: 116, left: 0 }, closed: true },
      playlist: { position: { top: 232, left: 0 }, closed: true },
      milkdrop: { position: { top: 116, left: 0 }, closed: settings.milkdropOpen === false },
    },
    __customMediaClass: SpotifyMedia,
    __butterchurnOptions: {
      importButterchurn: () => Promise.resolve(butterchurn),
      getPresets: async () => {
        const { objects } = loadAllPresets();
        return Object.keys(objects).map((name) => ({ name, butterchurnPresetObject: objects[name] }));
      },
      butterchurnOpen: settings.milkdropOpen !== false, // Milkdrop stays on unless Ric closes it
    },
  });
  window.webamp = webamp;

  // Remember Double Size and which skin is active.
  let doubled = !!settings.doubled;
  let milkdropOpen = settings.milkdropOpen !== false;
  webamp.__onStateChange(() => {
    const d = webamp.store.getState().display.doubled;
    if (d !== doubled) { doubled = d; bridge.setSettings({ doubled: d }); }
    const md = !!webamp.store.getState().windows.genWindows.milkdrop?.open;
    if (md !== milkdropOpen) { milkdropOpen = md; bridge.setSettings({ milkdropOpen: md }); }
    const sh = !!webamp.store.getState().media.shuffle;
    if (suppress) knownShuffle = sh; // a copy of Spotify's state, not a user click
    else if (shuffleReady && sh !== knownShuffle) {
      knownShuffle = sh;
      console.log('shuffle -> spotify ' + (sh ? 'on' : 'off'));
      bridge.spotify('shuffle', sh).then((r) => {
        if (r && r.ok === false && webamp && webamp.store.getState().media.shuffle === sh) {
          quietly(() => webamp.store.dispatch({ type: 'TOGGLE_SHUFFLE' }));
        }
      });
    }
    pushSkinStyle();
  });

  bridge.onApplySkin((skin) => {
    if (skin) webamp.setSkinFromUrl(skin.url);
    else webamp.store.dispatch({ type: 'LOAD_DEFAULT_SKIN' });
  });
  bridge.onSkinList((list) => webamp.store.dispatch({ type: 'SET_AVAILABLE_SKINS', skins: toSkinList(list) }));

  interceptButtons();
  const toggleVisualizer = () => {
    webamp.store.dispatch({ type: 'TOGGLE_WINDOW', windowId: 'milkdrop' });
    const on = !!webamp.store.getState().windows.genWindows.milkdrop?.open;
    bridge.visualizerChanged(on);
  };
  bridge.onVisualizerToggle(toggleVisualizer);
  await webamp.renderWhenReady(document.getElementById('app'));
  startVizControl(webamp, bridge, settings.viz);
  autoFit();
  bridge.onSpotify(syncFromSpotify);
  syncFromSpotify(await bridge.spotifyState());
  console.log('webamp rendered, version ' + Webamp.VERSION);
}

main().catch((e) => console.log('startup error: ' + (e.stack || e)));
