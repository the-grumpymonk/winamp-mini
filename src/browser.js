// Music browser: search -> artist -> albums -> tracks, with checkboxes at every level.
// "checked" is an ordered list of picks; an album/artist pick is expanded into its
// tracks only when you press Add to queue / Play now (so order = the order you ticked).
const $ = (id) => document.getElementById(id);
let stack = [];          // breadcrumb: [{label, load: () => Promise<items>}]
let items = [];          // what's on screen now
const picks = new Map(); // uri -> item, insertion order = tick order
let busy = false;

function status(msg, err) { $('status').textContent = msg || ''; $('status').className = err ? 'err' : ''; }
const fmt = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function updateCount() {
  const n = [...picks.values()].reduce((acc, it) => acc + (it.kind === 'track' ? 1 : ['album', 'playlist', 'liked'].includes(it.kind) ? (it.total || 1) : 0), 0);
  const artists = [...picks.values()].filter((p) => p.kind === 'artist').length;
  $('count').textContent = `${[...picks.values()].some((p) => p.kind !== 'track') ? '~' : ''}${n} track${n === 1 ? '' : 's'} checked` + (artists ? ` + ${artists} artist${artists > 1 ? 's' : ''} (all albums)` : '');
  const can = picks.size > 0 && !busy;
  if (typeof updateManage === 'function' && $('manage')) updateManage();
  $('queueBtn').disabled = !can; $('playBtn').disabled = !can; $('addPlBtn').disabled = !can; $('likeBtn').disabled = !can;
}

function render(keepScroll) {
  const list = $('list');
  if (!items.length) { list.innerHTML = '<div class="msg">Nothing found.</div>'; return; }
  const titles = { similar: 'Similar artists', artist: 'Artists', album: 'Albums', track: 'Tracks', liked: 'Your Library', playlist: 'Playlists' };
  let html = '', lastKind = '';
  items.forEach((it, i) => {
    const g = it.group || it.kind;
    if (g !== lastKind) { html += `<div class="hdr">${g === 'similar' && it.simTo ? 'Similar to ' + esc(it.simTo) : titles[g]}</div>`; lastKind = g; }
    const drill = it.kind !== 'track';
    const tag = { artist: '★', album: '◉', track: '♪', playlist: '≡', liked: '♥' }[it.kind];
    html += `<div class="item ${drill ? 'drill' : ''} ${picks.has(it.uri) ? 'checked' : ''}" data-i="${i}">
      <input type="checkbox" ${picks.has(it.uri) ? 'checked' : ''} data-i="${i}">
      ${it.img ? `<img src="${esc(it.img)}" alt="">` : `<span class="tag">${tag}</span>`}
      <span class="name">${esc(it.name)}</span><span class="sub">${esc(it.sub)}</span>
      ${it.ms ? `<span class="dur">${fmt(it.ms)}</span>` : ''}${drill ? '<span class="open">▶</span>' : ''}</div>`;
  });
  list.innerHTML = html;
  if (!keepScroll) list.scrollTop = 0;
}

// ---- playlist management toolbar: only what you're allowed to do here ----
const view = () => stack[stack.length - 1] || {};
function updateManage() {
  const v = view();
  const onList = !!v.myPlaylists, inOwn = !!(v.playlist && v.playlist.canEdit);
  $('manage').style.display = onList || inOwn ? '' : 'none';
  for (const id of ['newPlBtn', 'editPlBtn', 'delPlBtn']) $(id).style.display = onList ? '' : 'none';
  for (const id of ['upBtn', 'downBtn', 'rmBtn']) $(id).style.display = inOwn ? '' : 'none';
  const ownPicked = [...picks.values()].filter((p) => p.kind === 'playlist' && p.own);
  const tr = [...picks.values()].filter((p) => p.kind === 'track');
  $('editPlBtn').disabled = ownPicked.length !== 1 || busy;
  $('delPlBtn').disabled = !ownPicked.length || busy;
  $('rmBtn').disabled = !tr.length || busy;
  $('upBtn').disabled = $('downBtn').disabled = tr.length !== 1 || busy;
  $('manageLbl').textContent = onList ? 'Tick your playlists to edit or delete them.' : inOwn ? 'Tick tracks to remove; tick one to move it.' : '';
}

function renderCrumbs() {
  $('crumbs').innerHTML = stack.map((c, i) => i === stack.length - 1 ? esc(c.label) : `<a data-c="${i}">${esc(c.label)}</a>`).join(' &gt; ');
  $('backBtn').disabled = stack.length < 2;
}

async function go(entry, push = true) {
  if (push) stack.push(entry);
  renderCrumbs(); updateManage();
  $('list').innerHTML = '<div class="msg">Loading...</div>';
  status('');
  try { items = await entry.load(); render(); if (cursor === -1 && document.activeElement !== $('q')) moveCursor(0); status(`${items.length} results`); loadSimilar(entry); }
  catch (e) { items = []; $('list').innerHTML = ''; status(cleanErr(e), true); }
}
const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Similar artists load after the main results, so they never slow them down.
async function loadSimilar(entry) {
  let name, limit, at;
  if (entry.artist) { name = entry.artist; limit = 12; }
  else if (entry.search) { const top = items.find((x) => x.kind === 'artist'); if (!top) return; name = top.name; limit = 5; }
  else return;
  const sim = await music.similar(name, limit).catch(() => []);
  if (stack[stack.length - 1] !== entry || !sim.length) return; // you moved on, or Last.fm had nothing
  const shown = new Set(items.map((x) => x.uri));
  const rows = sim.filter((x) => !shown.has(x.uri)).map((x) => ({ ...x, simTo: name }));
  if (entry.artist) items = [...items, ...rows];
  else { at = items.findIndex((x) => x.kind === 'artist') + 1; items = [...items.slice(0, at), ...rows, ...items.slice(at)]; }
  render(true); if (cursor >= 0) moveCursor(cursor);
}
function doSearch() {
  const q = $('q').value.trim();
  if (q.length < 2) return;
  stack = [];
  go({ label: `Search: "${q}"`, search: q, load: () => music.search(q) });
}
function open(it) {
  if (it.kind === 'artist') go({ label: it.name, artist: it.name, load: () => music.artistAlbums(it.id) });
  if (it.kind === 'album') go({ label: it.name, load: () => music.albumTracks(it.id) });
  if (it.kind === 'playlist') go({ label: it.name, playlist: it, load: () => music.playlistTracks(it.id) });
  if (it.kind === 'liked') go({ label: 'Liked Songs', load: () => music.liked() });
}
function showPlaylists() { stack = []; go({ label: 'My Playlists', myPlaylists: true, load: () => music.myPlaylists() }); }

// ---- skinned dialog: resolves true (OK) or false (Cancel/Esc) ----
let dlgDone = null;
function dialog(title, html, okText = 'OK', danger = false) {
  $('dlgTitle').textContent = title; $('dlgBody').innerHTML = html;
  $('dlgOk').textContent = okText; $('dlgOk').classList.toggle('danger', danger);
  $('dlg').style.display = 'flex';
  const first = $('dlgBody').querySelector('input,textarea'); (first || $('dlgOk')).focus();
  return new Promise((res) => { dlgDone = (v) => { $('dlg').style.display = 'none'; dlgDone = null; res(v); }; });
}
$('dlgOk').onclick = () => dlgDone && dlgDone(true);
$('dlgCancel').onclick = () => dlgDone && dlgDone(false);
$('dlgBody').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type === 'text') { e.preventDefault(); dlgDone && dlgDone(true); } });
const detailsForm = (p = {}) => `
  <div class="field">Name<input type="text" id="fName" maxlength="100" value="${esc(p.name || '')}"></div>
  <div class="field">Description (optional)<textarea id="fDesc" maxlength="300">${esc(p.desc || '')}</textarea></div>
  <label><input type="checkbox" id="fPub" ${p.public ? 'checked' : ''}> Public (shows on your Spotify profile)</label>`;
const readForm = () => ({ name: $('fName').value.trim(), description: $('fDesc').value.trim(), public: $('fPub').checked });
async function act(label, fn) {
  busy = true; updateCount();
  try { status(label); await fn(); } catch (e) { handleErr(e); } finally { busy = false; updateCount(); }
}
async function reload() { const v = view(); const keep = new Map(picks); items = await v.load(); picks.clear(); for (const [k, it] of keep) { const fresh = items.find((x) => x.uri === k); if (fresh) picks.set(k, fresh); } render(true); }

$('newPlBtn').onclick = async () => {
  if (!(await dialog('New playlist', detailsForm({}), 'Create'))) return;
  const f = readForm(); if (!f.name) { status('Give the playlist a name.', true); return; }
  act(`Creating ${f.name}...`, async () => { await music.createPlaylist(f.name, { description: f.description, public: f.public }); await reload(); status(`Created playlist ${f.name}.`); });
};
$('editPlBtn').onclick = async () => {
  const p = [...picks.values()].find((x) => x.kind === 'playlist' && x.own); if (!p) return;
  if (!(await dialog('Edit playlist', detailsForm(p), 'Save'))) return;
  const f = readForm(); if (!f.name) { status('A playlist needs a name.', true); return; }
  act('Saving...', async () => { await music.updatePlaylist(p.id, f); picks.clear(); await reload(); status(`Saved ${f.name}.`); });
};
$('delPlBtn').onclick = async () => {
  const sel = [...picks.values()].filter((x) => x.kind === 'playlist' && x.own); if (!sel.length) return;
  const ok = await dialog(sel.length > 1 ? `Delete ${sel.length} playlists` : 'Delete playlist',
    `Delete ${sel.length > 1 ? 'these playlists' : 'this playlist'} from your Spotify library?<ul style="margin:6px 0 6px 16px;padding:0">${sel.map((p) => `<li>${esc(p.name)}</li>`).join('')}</ul>
     Changed your mind later? You can get deleted playlists back at <b>spotify.com/account/recover-playlists</b>.`, 'Delete', true);
  if (!ok) return;
  act(`Deleting ${sel.length} playlist(s)...`, async () => { for (const p of sel) await music.unfollowPlaylist(p.id); picks.clear(); await reload(); status(`Deleted ${sel.map((p) => p.name).join(', ')}.`); });
};
$('rmBtn').onclick = async () => {
  const v = view(); const tr = [...picks.values()].filter((x) => x.kind === 'track'); if (!tr.length) return;
  if (!(await dialog('Remove from playlist', `Remove ${tr.length} track${tr.length > 1 ? 's' : ''} from <b>${esc(v.playlist.name)}</b>?`, 'Remove', true))) return;
  act('Removing...', async () => { await music.removeFromPlaylist(v.playlist.id, tr.map((t) => t.uri)); picks.clear(); await reload(); status(`Removed ${tr.length} track(s) from ${v.playlist.name}.`); });
};
async function move(dir) {
  const v = view(); const t = [...picks.values()].find((x) => x.kind === 'track'); if (!t) return;
  const from = t.pos, to = from + dir; const last = Math.max(...items.map((x) => x.pos ?? 0));
  if (to < 0 || to > last) return;
  act('Moving...', async () => { await music.reorderPlaylist(v.playlist.id, from, dir < 0 ? to : to + 1); await reload(); status(`Moved ${t.name} ${dir < 0 ? 'up' : 'down'}.`); });
}
$('upBtn').onclick = () => move(-1);
$('downBtn').onclick = () => move(1);

// Expand picks to an ordered list of track URIs.
async function resolveUris() {
  const out = [];
  for (const it of picks.values()) {
    if (it.kind === 'track') out.push(it.uri);
    else if (it.kind === 'album') { status(`Getting tracks of ${it.name}...`); (await music.albumTracks(it.id)).forEach((t) => out.push(t.uri)); }
    else if (it.kind === 'playlist') { status(`Getting tracks of ${it.name}...`); (await music.playlistTracks(it.id)).forEach((t) => out.push(t.uri)); }
    else if (it.kind === 'liked') { status('Getting your Liked Songs...'); (await music.liked()).forEach((t) => out.push(t.uri)); }
    else if (it.kind === 'artist') {
      status(`Getting ${it.name}'s albums...`);
      for (const al of await music.artistAlbums(it.id)) (await music.albumTracks(al.id)).forEach((t) => out.push(t.uri));
    }
  }
  return [...new Set(out)];
}

async function send(kind) {
  if (busy) return;
  busy = true; updateCount();
  try {
    const only = picks.size === 1 ? [...picks.values()][0] : null;
    if (kind === 'play' && only && only.kind === 'playlist') {
      const r = await music.playContext(only.uri);
      status(`Playing playlist ${only.name} on ${r.device}.`); picks.clear(); render(); return;
    }
    const uris = await resolveUris();
    if (!uris.length) throw new Error('No tracks to send.');
    if (kind === 'queue' && uris.length > 100 && !confirm(`Add ${uris.length} tracks to the queue? (takes a moment)`)) return;
    status(kind === 'queue' ? `Adding ${uris.length} tracks to the queue...` : `Starting ${uris.length} tracks...`);
    if (kind === 'like') { await music.saveLiked(uris); status(`Saved ${uris.length} tracks to Liked Songs.`); picks.clear(); render(); return; }
    if (kind === 'playlist') { busy = false; updateCount(); return openPicker(uris); }
    const r = kind === 'queue' ? await music.queue(uris) : await music.playNow(uris);
    status(kind === 'queue' ? `Added ${r.added} tracks to the queue on ${r.device}.` : `Playing ${r.playing} tracks on ${r.device}.`);
    picks.clear(); render(); 
  } catch (e) {
    const m = cleanErr(e);
    if (/insufficient client scope/i.test(m)) { showRelogin(true); status('Click "Re-login to see your playlists" once to allow this.', true); }
    else if (/not logged in|login expired|401/i.test(m)) { showLogin(true); status('Log in with Spotify first (button at the bottom).', true); }
    else if (/premium|403/i.test(m)) status('Spotify refused: ' + m + ' (playback control needs Premium and an open Spotify app).', true);
    else status(m, true);
  } finally { busy = false; updateCount(); }
}

function showLogin(show) { $('loginBtn').style.display = show ? '' : 'none'; }
function showRelogin(show) { $('reloginBtn').style.display = show ? '' : 'none'; }

// ---- "Add to playlist" picker: your own playlists + a New playlist field ----
let pickUris = [];
async function openPicker(uris) {
  pickUris = uris;
  $('picker').style.display = 'flex'; $('newName').value = '';
  $('plist').innerHTML = '<div class="msg">Loading your playlists...</div>';
  try {
    const own = (await music.myPlaylists()).filter((p) => p.kind === 'playlist' && p.canEdit);
    $('plist').innerHTML = own.length ? own.map((p) => `<div class="item" data-id="${esc(p.id)}" data-name="${esc(p.name)}"><span class="tag">≡</span><span class="name">${esc(p.name)}</span><span class="sub">${esc(p.sub)}</span></div>`).join('')
      : '<div class="msg">No playlists of your own yet. Make one above.</div>';
  } catch (e) { closePicker(); handleErr(e); }
}
function closePicker() { $('picker').style.display = 'none'; }
async function addTo(id, name) {
  closePicker(); busy = true; updateCount();
  try { status(`Adding ${pickUris.length} tracks to ${name}...`); await music.addToPlaylist(id, pickUris); status(`Added ${pickUris.length} tracks to ${name}. They'll be there in the car too.`); picks.clear(); render(); }
  catch (e) { handleErr(e); } finally { busy = false; updateCount(); }
}
function handleErr(e) {
  const m = cleanErr(e);
  if (/insufficient client scope/i.test(m)) { showRelogin(true); status('Click "Re-login to see your playlists" once to allow this.', true); }
  else if (/not logged in|login expired/i.test(m)) { showLogin(true); status('Log in with Spotify first.', true); }
  else status(m, true);
}
$('plist').addEventListener('click', (e) => { const r = e.target.closest('.item'); if (r) addTo(r.dataset.id, r.dataset.name); });
$('newBtn').onclick = async () => {
  const name = $('newName').value.trim(); if (!name) { $('newName').focus(); return; }
  try { const p = await music.createPlaylist(name); addTo(p.id, p.name); } catch (e) { closePicker(); handleErr(e); }
};
$('newName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('newBtn').click(); });
$('pCancel').onclick = closePicker;

$('list').addEventListener('click', (e) => {
  const row = e.target.closest('.item'); if (!row) return;
  const it = items[+row.dataset.i];
  const cb = row.querySelector('input');
  const setPick = (on) => { cb.checked = on; if (on) picks.set(it.uri, it); else picks.delete(it.uri); row.classList.toggle('checked', on); updateCount(); };
  if (e.target === cb) { setPick(cb.checked); return; }
  if (it.kind === 'track') { setPick(!picks.has(it.uri)); return; }
  open(it);
});
$('list').addEventListener('dblclick', (e) => { const row = e.target.closest('.item'); if (row && items[+row.dataset.i].kind === 'track') { picks.clear(); picks.set(items[+row.dataset.i].uri, items[+row.dataset.i]); send('play'); } });
$('crumbs').addEventListener('click', (e) => { const a = e.target.closest('a'); if (!a) return; stack = stack.slice(0, +a.dataset.c + 1); go(stack[stack.length - 1], false); });
$('backBtn').onclick = () => { if (stack.length > 1) { stack.pop(); go(stack[stack.length - 1], false); } };
$('allBtn').onclick = () => { const all = items.every((it) => picks.has(it.uri)); items.forEach((it) => all ? picks.delete(it.uri) : picks.set(it.uri, it)); render(); updateCount(); };
$('clearBtn').onclick = () => { picks.clear(); render(); updateCount(); };
$('goBtn').onclick = doSearch;
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
// Keyboard: Down from the search box enters the list; Up/Down move, Space ticks,
// Enter or Right opens an artist/album, Left or Backspace goes back, Esc closes.
let cursor = -1;
function moveCursor(i) {
  const rows = [...document.querySelectorAll('.item')];
  if (!rows.length) return;
  cursor = Math.max(0, Math.min(rows.length - 1, i));
  rows.forEach((r, j) => r.style.outline = j === cursor ? '1px dotted var(--cur)' : '');
  rows[cursor].scrollIntoView({ block: 'nearest' });
  $('q').blur();
}
document.addEventListener('keydown', (e) => {
  const inBox = document.activeElement === $('q');
  if (e.key === 'Escape') { if (dlgDone) dlgDone(false); else if ($('picker').style.display !== 'none') closePicker(); else music.close(); return; }
  if (dlgDone || $('picker').style.display !== 'none') return;
  if (inBox) { if (e.key === 'ArrowDown') { e.preventDefault(); moveCursor(0); } return; }
  const row = document.querySelectorAll('.item')[cursor];
  if (e.key === 'ArrowDown') { e.preventDefault(); moveCursor(cursor + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (cursor <= 0) { $('q').focus(); cursor = -1; } else moveCursor(cursor - 1); }
  else if (e.key === ' ' && row) { e.preventDefault(); row.querySelector('input').click(); }
  else if ((e.key === 'Enter' || e.key === 'ArrowRight') && row) { const it = items[+row.dataset.i]; if (it.kind !== 'track') { cursor = -1; open(it); } else row.querySelector('input').click(); }
  else if (e.key === 'Backspace' || e.key === 'ArrowLeft') { cursor = -1; $('backBtn').click(); }
  else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) { $('q').focus(); }
});
$('closeX').onclick = () => music.close();
$('queueBtn').onclick = () => send('queue');
$('playBtn').onclick = () => send('play');
$('addPlBtn').onclick = () => send('playlist');
$('likeBtn').onclick = () => send('like');
$('plBtn').onclick = showPlaylists;
$('reloginBtn').onclick = async () => {
  status('Your web browser opened Spotify\'s login page. Click "Agree", then come back here.');
  try { await music.login(); showRelogin(false); status('Done. Your playlists are ready.'); showPlaylists(); }
  catch (e) { status('Login failed: ' + cleanErr(e), true); }
};
$('loginBtn').onclick = async () => {
  status('Your web browser opened Spotify\'s login page. Click "Agree", then come back here.');
  try { await music.login(); showLogin(false); status('Logged in to Spotify. Add to queue and Play now are ready.'); }
  catch (e) { status('Login failed: ' + cleanErr(e), true); }
};

music.onStyle((s) => {
  if (!s) return;
  const r = document.documentElement.style;
  if (s.normal) r.setProperty('--fg', s.normal);
  if (s.current) r.setProperty('--cur', s.current);
  if (s.normalbg) r.setProperty('--bg', s.normalbg);
  if (s.selectedbg) r.setProperty('--sel', s.selectedbg);
  if (s.font) r.setProperty('--font', `"${s.font.replace(/"/g, '')}"`);
});
music.onFocusSearch(() => { $('q').focus(); $('q').select(); });
music.status().then((s) => { showLogin(!s.loggedIn); showRelogin(s.loggedIn && s.missingScopes.length > 0);
  if (s.loggedIn && s.missingScopes.length) status('New: your playlists, Liked Songs and Add to playlist. Click "Re-login to see your playlists" once to turn them on.'); if (!s.loggedIn) status('Searching works now. To queue or play, click "Log in with Spotify" once.'); });
updateCount();
$('q').focus();
