// Electron "main process": owns the window, talks to Spotify (D-Bus) and
// Hyprland (hyprctl), stores settings, and downloads skins from the Skin Museum.
const { app, BrowserWindow, ipcMain, protocol, session, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const nodeNet = require('node:net');
const { Spotify } = require('./mpris');
const { AutoHide } = require('./autohide');
const { ClickWatcher } = require('./clicks');
const spotifyWeb = require('./spotify-web');

app.setName('winamp-mini');
app.commandLine.appendSwitch('class', 'winamp-mini');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'winamp-mini');
const SKIN_DIR = path.join(os.homedir(), '.local', 'share', 'winamp-mini', 'skins');
const SETTINGS = path.join(CONFIG_DIR, 'settings.json');
const MUSEUM_API = 'https://api.webamp.org/graphql';
fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.mkdirSync(SKIN_DIR, { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; }
}
let settings = loadSettings();
function saveSettings(patch) {
  settings = { ...settings, ...patch };
  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2));
}

// Point the "default microphone" at the speakers' monitor so the visualizer
// hears whatever is playing. Must happen before Chromium's audio service starts.
function defaultMonitor() {
  try {
    const sink = execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim();
    return sink ? sink + '.monitor' : null;
  } catch { return null; }
}
const MONITOR_SOURCE = defaultMonitor();
if (MONITOR_SOURCE) process.env.PULSE_SOURCE = MONITOR_SOURCE;
log('audio monitor source:', MONITOR_SOURCE);

const TOGGLE = process.argv.includes('--toggle-autohide');
const TOGGLE_VIS = process.argv.includes('--toggle-visualizer');
function notify(msg) {
  execFile('bash', ['-lc', `omarchy-notification-send -u low ${JSON.stringify(msg)} 2>/dev/null || notify-send ${JSON.stringify(msg)}`]);
}

// Chromium's single-instance socket lives under /tmp/scoped_dir* and can be
// deleted while this process is still running (for example by a /tmp cleaner).
// A later launch then thinks nothing is running and starts a second copy.
// Keep Electron's lock, and also hold a socket in XDG_RUNTIME_DIR.
const RUNTIME_DIR = process.env.XDG_RUNTIME_DIR || path.join(os.tmpdir(), `winamp-mini-${process.getuid()}`);
const INSTANCE_SOCK = path.join(RUNTIME_DIR, 'winamp-mini.sock');
let instanceServer = null;

function focusMainWindow() {
  if (win && !win.isDestroyed()) {
    if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (autoHide) autoHide.requestShow();
}

function handleSecondInstanceArgv(argv) {
  if (argv.includes('--toggle-autohide')) {
    const on = settings.autoHide === false; // flip
    saveSettings({ autoHide: on });
    if (autoHide) autoHide.setEnabled(on);
    notify('Mini player auto-hide: ' + (on ? 'ON' : 'OFF'));
    log('autohide toggled', on);
    return;
  }
  if (argv.includes('--toggle-visualizer')) {
    if (win && !win.isDestroyed()) win.webContents.send('visualizer:toggle');
    else {
      const on = settings.milkdropOpen === false;
      saveSettings({ milkdropOpen: on });
      notify('Mini player visualizer: ' + (on ? 'ON' : 'OFF'));
    }
    log('visualizer toggle');
    return;
  }
  if (argv.includes('--browser')) { openMusicBrowser(); return; }
  if (argv.includes('--viz-picker')) { openVizPicker(); return; }
  {
    const typeArg = argv.find((a) => typeof a === 'string' && a.startsWith('--viz-type='));
    if (typeArg) {
      const type = typeArg.split('=')[1];
      if (win && !win.isDestroyed()) win.webContents.send('viz:cmd', { op: 'type', type });
      openVizPicker();
      return;
    }
  }
  log('second instance: focusing existing window');
  focusMainWindow();
}

function connectInstanceSocket() {
  return new Promise((resolve, reject) => {
    const c = nodeNet.createConnection(INSTANCE_SOCK);
    c.setTimeout(800);
    c.once('connect', () => resolve(c));
    c.once('error', reject);
    c.once('timeout', () => { c.destroy(); reject(new Error('timeout')); });
  });
}

async function sendToExistingInstance(argv) {
  const c = await connectInstanceSocket();
  await new Promise((resolve, reject) => {
    c.end(JSON.stringify({ argv }), (err) => (err ? reject(err) : resolve()));
  });
}

function releaseInstanceSocket() {
  if (instanceServer) {
    try { instanceServer.close(); } catch { /* already closed */ }
    instanceServer = null;
  }
  try { if (fs.existsSync(INSTANCE_SOCK)) fs.unlinkSync(INSTANCE_SOCK); } catch { /* ignore */ }
}

async function listenForSecondInstances() {
  if (fs.existsSync(INSTANCE_SOCK)) {
    try {
      const c = await connectInstanceSocket();
      c.end();
      return false;
    } catch {
      try { fs.unlinkSync(INSTANCE_SOCK); } catch { /* stale socket */ }
    }
  }
  return new Promise((resolve, reject) => {
    const server = nodeNet.createServer((sock) => {
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('data', (d) => { buf += d; });
      sock.on('end', () => {
        try {
          const msg = JSON.parse(buf);
          if (msg && Array.isArray(msg.argv)) handleSecondInstanceArgv(msg.argv);
        } catch (e) { log('instance socket:', e.message); }
      });
    });
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    });
    server.listen({ path: INSTANCE_SOCK }, () => {
      instanceServer = server;
      log('instance socket listening', INSTANCE_SOCK);
      resolve(true);
    });
  });
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
if (TOGGLE || TOGGLE_VIS) {
  // Player isn't running: just flip the saved setting and exit.
  if (TOGGLE) {
    saveSettings({ autoHide: settings.autoHide === false });
    notify('Mini player auto-hide: ' + (settings.autoHide ? 'ON' : 'OFF'));
  }
  if (TOGGLE_VIS) {
    saveSettings({ milkdropOpen: settings.milkdropOpen === false });
    notify('Mini player visualizer: ' + (settings.milkdropOpen ? 'ON' : 'OFF'));
  }
  process.exit(0);
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'wskin', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let win = null;
let autoHide = null;
let skinWin = null;
let musicWin = null;   // the Spotify search/queue browser
let vizWin = null;    // the visualizer / Milkdrop preset picker
let skinStyle = null; // current skin's playlist colors/font, sent by the player page
let vizState = null; // last snapshot from the player page, shown in the picker
const spotify = new Spotify();

function hypr(args) {
  return new Promise((resolve) => execFile('hyprctl', args, { encoding: 'utf8' }, (err, out) => resolve(err ? null : out)));
}
async function myHyprWindow() {
  const out = await hypr(['clients', '-j']);
  if (!out) return null;
  try {
    return JSON.parse(out).find((c) => c.pid === process.pid && /winamp-mini/i.test(c.class + ' ' + c.title) && c.title === 'winamp-mini') || null;
  } catch { return null; }
}

// Ric wants the player parked in the bottom-right corner of the laptop screen.
// Hyprland's window rule puts it there on open; this re-snaps it after it grows or shrinks.
const HOME_MONITOR = 'eDP-2';
const MARGIN = 16;
async function snapToCorner() {
  if (autoHide && autoHide.hidden) return;
  let w = null;
  for (let i = 0; i < 20 && !w; i++) { w = await myHyprWindow(); if (!w) await new Promise((r) => setTimeout(r, 150)); }
  const out = await hypr(['monitors', '-j']);
  if (!w || !out) return;
  const m = JSON.parse(out).find((x) => x.name === HOME_MONITOR);
  if (!m) { log('snap: monitor', HOME_MONITOR, 'not connected; leaving window where it is'); return; }
  const mw = Math.round(m.width / m.scale), mh = Math.round(m.height / m.scale);
  const x = m.x + mw - w.size[0] - MARGIN, y = m.y + mh - w.size[1] - MARGIN;
  if (w.at[0] === x && w.at[1] === y) return;
  const r = await hypr(['dispatch', `hl.dsp.window.move({ x = ${x}, y = ${y}, window = "address:${w.address}" })`]);
  log('snap to', HOME_MONITOR, 'bottom-right', x, y, (r || '').trim());
}

function createWindow() {
  const size = settings.size || { width: 275, height: 116 };
  win = new BrowserWindow({
    title: 'winamp-mini',
    width: size.width, height: size.height, useContentSize: true,
    frame: false, resizable: true, maximizable: false, fullscreenable: false,
    backgroundColor: '#000000', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  // Links (e.g. Webamp's "About" logo) open in your normal browser, not inside the player.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.once('ready-to-show', () => {
    win.show(); snapToCorner();
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.webContents.on('console-message', (e) => log('[renderer]', e.message));
  win.on('closed', () => { win = null; if (skinWin) skinWin.close(); if (musicWin) musicWin.close(); if (vizWin) vizWin.close(); app.quit(); });
}

function openSkinBrowser() {
  if (skinWin) { skinWin.focus(); return; }
  skinWin = new BrowserWindow({
    title: 'Skin Museum', width: 760, height: 560, backgroundColor: '#1b1b2a',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  skinWin.setMenuBarVisibility(false);
  skinWin.loadFile(path.join(__dirname, 'skins.html'));
  skinWin.on('closed', () => { skinWin = null; });
}

// Music browser: opened by clicking the track title on the player (or `winamp-mini --browser`).
function openMusicBrowser() {
  if (musicWin) { musicWin.show(); musicWin.focus(); musicWin.webContents.send('music:focus'); return; }
  musicWin = new BrowserWindow({
    title: 'Winamp Music Browser', width: 640, height: 520, minWidth: 420, minHeight: 300,
    frame: false, backgroundColor: '#20202e', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload-browser.js'), contextIsolation: true, sandbox: false },
  });
  musicWin.loadFile(path.join(__dirname, 'browser.html'));
  musicWin.webContents.on('did-finish-load', () => musicWin && musicWin.webContents.send('music:style', skinStyle));
  musicWin.webContents.on('console-message', (e) => log('[browser]', e.message));
  musicWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  musicWin.once('ready-to-show', () => { musicWin.show(); musicWin.focus(); });
  musicWin.on('page-title-updated', (e) => e.preventDefault());
  musicWin.on('closed', () => { musicWin = null; });
}

// Visualizer / preset picker: opened with L, or by right-clicking the Milkdrop window.
function openVizPicker() {
  if (vizWin) { vizWin.show(); vizWin.focus(); if (win) win.webContents.send('viz:pull'); return; }
  vizWin = new BrowserWindow({
    title: 'Visualizer', width: 460, height: 600, minWidth: 360, minHeight: 360,
    frame: false, backgroundColor: '#20202e', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload-viz.js'), contextIsolation: true, sandbox: false },
  });
  vizWin.loadFile(path.join(__dirname, 'viz-picker.html'));
  vizWin.webContents.on('did-finish-load', () => {
    if (!vizWin) return;
    if (win) win.webContents.send('viz:pull');
    vizWin.webContents.send('viz:update', vizState ? { ...vizState, style: skinStyle } : { ready: false, style: skinStyle });
  });
  vizWin.webContents.on('console-message', (e) => log('[viz-picker]', e.message));
  vizWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  vizWin.once('ready-to-show', () => { vizWin.show(); vizWin.focus(); });
  vizWin.on('page-title-updated', (e) => e.preventDefault());
  vizWin.on('closed', () => { vizWin = null; });
}

// Errors from Spotify go back to the page as plain messages.
const wrap = (fn) => async (e, ...a) => { try { return await fn(...a); } catch (err) { log('[spotify-web]', err.status || '', err.message); throw new Error(err.message); } };
const validUris = (uris) => (Array.isArray(uris) ? uris : []).filter((u) => /^spotify:track:[A-Za-z0-9]{22}$/.test(u));

function localSkins() {
  return fs.readdirSync(SKIN_DIR).filter((f) => /\.wsz$/i.test(f)).map((f) => ({
    file: f, url: 'wskin://local/' + encodeURIComponent(f), name: f.replace(/^[0-9a-f]{32}-/, '').replace(/\.(wsz|zip)$/i, ''),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

async function museumQuery(query, variables) {
  const res = await net.fetch(MUSEUM_API, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error('Museum API HTTP ' + res.status);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

app.whenReady().then(async () => {
  // Electron's lock can go stale; this socket in XDG_RUNTIME_DIR is the backup.
  try {
    if (!await listenForSecondInstances()) {
      try { await sendToExistingInstance(process.argv); }
      catch (e) { log('notify existing instance:', e.message); }
      app.quit();
      return;
    }
  } catch (e) {
    log('instance socket failed:', e.message);
  }

  // Media (microphone) permission is needed for the visualizer's audio monitor.
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media'));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => perm === 'media');

  // wskin://local/<file> serves downloaded skins to Webamp (fetch can't read file://).
  protocol.handle('wskin', async (req) => {
    const name = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''));
    const file = path.join(SKIN_DIR, path.basename(name));
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } });
    } catch { return new Response('not found', { status: 404 }); }
  });

  ipcMain.handle('settings:get', () => ({ ...settings, monitorSource: MONITOR_SOURCE, localSkins: localSkins() }));
  ipcMain.handle('settings:set', (e, patch) => { saveSettings(patch); return true; });
  ipcMain.handle('visualizer:changed', (e, on) => {
    notify('Mini player visualizer: ' + (on ? 'ON' : 'OFF'));
    if (on && autoHide) autoHide.requestShow();
    return true;
  });
  ipcMain.handle('spotify:cmd', (e, cmd, arg) => spotify.command(cmd, arg));
  ipcMain.handle('spotify:state', () => ({ ...spotify.state }));
  ipcMain.handle('spotify:launch', () => {
    execFile('bash', ['-lc', 'pgrep -x spotify >/dev/null || setsid uwsm-app -- /usr/bin/spotify >/dev/null 2>&1 &']);
    return true;
  });
  // Grow/shrink the window to fit the open Webamp windows. Electron sets its own size,
  // then we tell Hyprland the exact size too (Hyprland otherwise keeps a padded box).
  ipcMain.handle('window:fit', async (e, w, h) => {
    if (!win) return;
    w = Math.max(50, Math.ceil(w)); h = Math.max(14, Math.ceil(h));
    win.setContentSize(w, h);
    await new Promise((r) => setTimeout(r, 200));
    const hw = await myHyprWindow();
    if (hw) await hypr(['dispatch', `hl.dsp.window.resize({ x = ${w}, y = ${h}, window = "address:${hw.address}" })`]);
    const after = await myHyprWindow();
    log('fit', `want ${w}x${h}, electron ${win.getContentSize().join('x')}, hyprland ${after ? after.size.join('x') : '?'}`);
    saveSettings({ size: { width: w, height: h } });
    await snapToCorner();
  });
  ipcMain.handle('window:close', () => win && win.close());
  ipcMain.handle('window:minimize', () => win && win.minimize());
  ipcMain.handle('skins:open', () => openSkinBrowser());
  ipcMain.handle('music:open', () => openMusicBrowser());
  ipcMain.handle('music:style', (e, st) => {
    skinStyle = st;
    if (musicWin) musicWin.webContents.send('music:style', st);
    if (vizWin && !vizWin.isDestroyed() && vizState) vizWin.webContents.send('viz:update', { ...vizState, style: st });
  });
  ipcMain.handle('viz:open', () => openVizPicker());
  ipcMain.handle('viz:close', () => { if (vizWin) vizWin.close(); return true; });
  ipcMain.handle('viz:get', () => {
    if (win && !win.isDestroyed()) win.webContents.send('viz:pull');
    return vizState ? { ...vizState, style: skinStyle } : { ready: false, style: skinStyle };
  });
  ipcMain.handle('viz:publish', (e, s) => {
    vizState = s;
    if (vizWin && !vizWin.isDestroyed()) vizWin.webContents.send('viz:update', { ...s, style: skinStyle });
    return true;
  });
  ipcMain.handle('viz:cmd', (e, c) => {
    if (win && !win.isDestroyed()) win.webContents.send('viz:cmd', c);
    return true;
  });
  ipcMain.handle('music:close', () => musicWin && musicWin.close());
  ipcMain.handle('music:status', () => ({ loggedIn: spotifyWeb.loggedIn(), missingScopes: spotifyWeb.loggedIn() ? spotifyWeb.missingScopes() : [] }));
  const cleanId = (id) => String(id).replace(/[^A-Za-z0-9]/g, '');
  ipcMain.handle('music:similar', async (e, name, limit) => { try { return await spotifyWeb.similarArtists(String(name).slice(0, 200), Math.min(20, Number(limit) || 12)); } catch (err) { log('[similar]', err.message); return []; } });
  ipcMain.handle('music:myPlaylists', wrap(() => spotifyWeb.myPlaylists()));
  ipcMain.handle('music:liked', wrap(() => spotifyWeb.likedTracks()));
  ipcMain.handle('music:playlistTracks', wrap((id) => spotifyWeb.playlistTracks(cleanId(id))));
  ipcMain.handle('music:playContext', wrap((uri) => { if (!/^spotify:playlist:[A-Za-z0-9]{22}$/.test(uri)) throw new Error('bad playlist'); return spotifyWeb.playContext(uri); }));
  ipcMain.handle('music:createPlaylist', wrap((name, opts) => { if (!String(name || '').trim()) throw new Error('Give the playlist a name.'); return spotifyWeb.createPlaylist(String(name).trim(), opts || {}); }));
  ipcMain.handle('music:updatePlaylist', wrap((id, d) => spotifyWeb.updatePlaylist(cleanId(id), d || {})));
  ipcMain.handle('music:unfollowPlaylist', wrap((id) => spotifyWeb.unfollowPlaylist(cleanId(id))));
  ipcMain.handle('music:removeFromPlaylist', wrap((id, uris) => spotifyWeb.removeFromPlaylist(cleanId(id), validUris(uris))));
  ipcMain.handle('music:reorderPlaylist', wrap((id, from, before) => spotifyWeb.reorderPlaylist(cleanId(id), Math.max(0, from | 0), Math.max(0, before | 0))));
  ipcMain.handle('music:addToPlaylist', wrap((id, uris) => spotifyWeb.addToPlaylist(cleanId(id), validUris(uris))));
  ipcMain.handle('music:saveLiked', wrap((uris) => spotifyWeb.saveLiked(validUris(uris))));
  ipcMain.handle('music:search', wrap((q) => spotifyWeb.search(String(q).slice(0, 200))));
  ipcMain.handle('music:artistAlbums', wrap((id) => spotifyWeb.artistAlbums(String(id).replace(/[^A-Za-z0-9]/g, ''))));
  ipcMain.handle('music:albumTracks', wrap((id) => spotifyWeb.albumTracks(String(id).replace(/[^A-Za-z0-9]/g, ''))));
  ipcMain.handle('music:queue', wrap((uris) => spotifyWeb.queue(validUris(uris))));
  ipcMain.handle('music:playNow', wrap((uris) => spotifyWeb.playNow(validUris(uris))));
  ipcMain.handle('music:logout', () => { spotifyWeb.logout(); return true; });
  ipcMain.handle('music:login', wrap(() => spotifyWeb.login((url) => {
    log('[spotify-web] opening login page in the system browser');
    execFile('xdg-open', [url], (err) => { if (err) shell.openExternal(url); });
  })));
  ipcMain.handle('skins:local', () => localSkins());
  ipcMain.handle('skins:search', async (e, { query, offset = 0, first = 24 }) => {
    const fields = 'md5 filename download_url screenshot_url museum_url';
    if (query && query.trim()) {
      const d = await museumQuery(`query($q:String!,$f:Int,$o:Int){ search_skins(query:$q, first:$f, offset:$o){ ${fields} } }`, { q: query.trim(), f: first, o: offset });
      return { nodes: d.search_skins, count: null };
    }
    const d = await museumQuery(`query($f:Int,$o:Int){ skins(first:$f, offset:$o, sort: MUSEUM){ count nodes { ${fields} } } }`, { f: first, o: offset });
    return d.skins;
  });
  ipcMain.handle('skins:download', async (e, skin) => {
    if (!/^https:\/\/r2\.webampskins\.org\/skins\/[0-9a-f]{32}\.wsz$/.test(skin.download_url)) throw new Error('unexpected download URL');
    const safe = (skin.filename || 'skin').replace(/[^A-Za-z0-9._ -]/g, '_').replace(/\.(zip|wsz)$/i, '');
    const file = `${skin.md5}-${safe}.wsz`;
    const dest = path.join(SKIN_DIR, file);
    if (!fs.existsSync(dest)) {
      const res = await net.fetch(skin.download_url);
      if (!res.ok) throw new Error('download HTTP ' + res.status);
      fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
      log('downloaded skin', file);
    }
    return { url: 'wskin://local/' + encodeURIComponent(file), name: safe, file };
  });
  ipcMain.handle('skins:apply', (e, skin) => {
    saveSettings({ skin: skin || null });
    if (win) win.webContents.send('skins:apply', skin || null);
    if (win) win.webContents.send('skins:list', localSkins());
    return true;
  });

  spotify.on('state', (s) => { if (win && !win.isDestroyed()) win.webContents.send('spotify:state', s); });
  await spotify.start().catch((e) => log('[mpris] start failed', e.message));
  createWindow();
  if (process.argv.includes('--browser')) openMusicBrowser();
  if (process.argv.includes('--viz-picker')) setTimeout(openVizPicker, 800);
  autoHide = new AutoHide({
    hypr, log, monitorName: HOME_MONITOR, enabled: settings.autoHide !== false,
    isMine: (c) => c && c.pid === process.pid,
    onShown: () => snapToCorner(),
  });
  autoHide.clicks = new ClickWatcher({ log, onClick: () => autoHide.noteClick().catch((e) => log('autohide click:', e.message)) });
  autoHide.clicks.start();
  autoHide.start();
});

app.on('second-instance', (e, argv) => handleSecondInstanceArgv(argv));
app.on('will-quit', () => {
  releaseInstanceSocket();
  if (autoHide) { autoHide.stop(); if (autoHide.clicks) autoHide.clicks.stop(); }
});
