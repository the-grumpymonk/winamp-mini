// Talks to Spotify's Web API (the internet one, not the D-Bus remote control).
// Two kinds of keys:
//  * "app token"  - from your app's ID+secret (client credentials). Good for searching
//                   and browsing artists/albums. No login needed.
//  * "user token" - from a one-time "Log in with Spotify" (Authorization Code + PKCE).
//                   Needed to touch YOUR playback: add to queue, play now.
//                   We keep only the long-lived refresh token, in a chmod-600 file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const CFG_DIR = path.join(os.homedir(), '.config', 'winamp-mini');
const CREDS = path.join(CFG_DIR, 'spotify-creds.json');
const USER_TOKEN = path.join(CFG_DIR, 'spotify-user-token.json');
const REDIRECT = 'http://127.0.0.1:8888/callback';
const SCOPES = [
  'user-modify-playback-state', 'user-read-playback-state',          // queue / play
  'playlist-read-private', 'playlist-read-collaborative', 'user-library-read', // see your playlists + Liked Songs
  'playlist-modify-private', 'playlist-modify-public', 'user-library-modify',  // save to playlists / Liked Songs
].join(' ');
const API = 'https://api.spotify.com/v1';

const creds = () => JSON.parse(fs.readFileSync(CREDS, 'utf8'));
function writePrivate(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

class SpotifyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function tokenRequest(params, withSecret) {
  const c = creds();
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (withSecret) headers.authorization = 'Basic ' + Buffer.from(`${c.client_id}:${c.client_secret}`).toString('base64');
  else params.client_id = c.client_id;
  const res = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers, body: new URLSearchParams(params) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new SpotifyError(res.status, json.error_description || json.error || 'token HTTP ' + res.status);
  return json;
}

// ---- app token (search/browse) ----
let appTok = null;
async function appToken() {
  if (appTok && appTok.exp > Date.now() + 60000) return appTok.tok;
  const j = await tokenRequest({ grant_type: 'client_credentials' }, true);
  appTok = { tok: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return appTok.tok;
}

// ---- user token (playback) ----
let userTok = null; // { access, exp }
function savedUser() { try { return JSON.parse(fs.readFileSync(USER_TOKEN, 'utf8')); } catch { return null; } }
function loggedIn() { return !!(savedUser() || {}).refresh_token; }
async function userToken() {
  if (userTok && userTok.exp > Date.now() + 60000) return userTok.access;
  const saved = savedUser();
  if (!saved || !saved.refresh_token) throw new SpotifyError(401, 'not logged in');
  let j;
  try {
    j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: saved.refresh_token }, false);
  } catch (e) {
    if (e.status === 400) { fs.rmSync(USER_TOKEN, { force: true }); userTok = null; throw new SpotifyError(401, 'login expired - please log in again'); }
    throw e;
  }
  userTok = { access: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  // Spotify may hand out a new refresh token; keep the newest one.
  writePrivate(USER_TOKEN, { refresh_token: j.refresh_token || saved.refresh_token, scope: j.scope || saved.scope, saved: new Date().toISOString() });
  return userTok.access;
}
// True when the saved login was made before we asked for the playlist/library scopes.
function missingScopes() {
  const granted = new Set(((savedUser() || {}).scope || '').split(/\s+/));
  return SCOPES.split(' ').filter((x) => !granted.has(x));
}
function logout() { fs.rmSync(USER_TOKEN, { force: true }); userTok = null; }

async function call(method, pathAndQuery, { user = false, body, retry = true } = {}) {
  const tok = user ? await userToken() : await appToken();
  const res = await fetch(API + pathAndQuery, {
    method, headers: { authorization: 'Bearer ' + tok, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && retry) {
    const wait = Math.min(10, Number(res.headers.get('retry-after') || 1));
    await new Promise((r) => setTimeout(r, wait * 1000));
    return call(method, pathAndQuery, { user, body, retry: false });
  }
  if (res.status === 401 && retry) { if (user) userTok = null; else appTok = null; return call(method, pathAndQuery, { user, body, retry: false }); }
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error)) || `HTTP ${res.status}`;
    throw new SpotifyError(res.status, typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  return json;
}

// ---- browsing (app token). Note: Spotify caps search/artist-albums at limit=10 for new apps. ----
const img = (imgs) => (imgs && imgs.length ? imgs[imgs.length - 1].url : null);
const names = (arr) => (arr || []).map((a) => a.name).join(', ');
async function search(q) {
  const qs = new URLSearchParams({ q, type: 'artist,album,track', limit: '10' });
  const d = await call('GET', '/search?' + qs);
  const items = (k) => ((d[k] || {}).items || []).filter(Boolean);
  const artists = items('artists').map((a) => ({ kind: 'artist', id: a.id, uri: a.uri, name: a.name, sub: (a.genres || []).slice(0, 2).join(', '), img: img(a.images) }));
  // Best artist match first (exact name wins).
  const ql = q.trim().toLowerCase();
  artists.sort((a, b) => (b.name.toLowerCase() === ql) - (a.name.toLowerCase() === ql));
  return [
    ...artists.slice(0, 5),
    ...items('albums').map((a) => ({ kind: 'album', id: a.id, uri: a.uri, name: a.name, sub: `${names(a.artists)} (${(a.release_date || '').slice(0, 4)})`, img: img(a.images), total: a.total_tracks })),
    ...items('tracks').map((t) => ({ kind: 'track', id: t.id, uri: t.uri, name: t.name, sub: `${names(t.artists)} - ${t.album ? t.album.name : ''}`, ms: t.duration_ms })),
  ];
}
async function artistAlbums(id) {
  const out = [];
  for (let offset = 0; offset < 100; offset += 10) {
    const d = await call('GET', `/artists/${id}/albums?` + new URLSearchParams({ include_groups: 'album,single,compilation', limit: '10', offset: String(offset) }));
    out.push(...d.items.filter(Boolean));
    if (!d.next) break;
  }
  return out.map((a) => ({ kind: 'album', id: a.id, uri: a.uri, name: a.name, sub: `${a.album_type} · ${(a.release_date || '').slice(0, 4)} · ${a.total_tracks} tracks`, img: img(a.images), total: a.total_tracks }));
}
async function albumTracks(id) {
  const out = [];
  let url = `/albums/${id}/tracks?limit=50`;
  while (url && out.length < 500) {
    const d = await call('GET', url);
    out.push(...d.items.filter(Boolean));
    url = d.next ? d.next.replace(API, '') : null;
  }
  return out.map((t) => ({ kind: 'track', id: t.id, uri: t.uri, name: t.name, sub: `${t.track_number}. ${names(t.artists)}`, ms: t.duration_ms }));
}

// ---- playback (user token) ----
async function pickDevice() {
  const d = await call('GET', '/me/player/devices', { user: true });
  const devs = (d && d.devices) || [];
  const host = os.hostname().toLowerCase();
  const score = (x) => (x.is_restricted ? -100 : 0) + (x.type === 'Computer' ? 10 : 0) + (x.name.toLowerCase().includes(host) ? 5 : 0) + (x.is_active ? 3 : 0);
  devs.sort((a, b) => score(b) - score(a));
  return devs[0] || null;
}
async function queue(uris) {
  const dev = await pickDevice();
  if (!dev) throw new SpotifyError(404, 'No Spotify player found. Start Spotify (press Play on Winamp) and try again.');
  let n = 0;
  for (const uri of uris) {
    await call('POST', '/me/player/queue?' + new URLSearchParams({ uri, device_id: dev.id }), { user: true });
    n++;
  }
  return { added: n, device: dev.name };
}
async function playNow(uris) {
  const dev = await pickDevice();
  if (!dev) throw new SpotifyError(404, 'No Spotify player found. Start Spotify (press Play on Winamp) and try again.');
  await call('PUT', '/me/player/play?' + new URLSearchParams({ device_id: dev.id }), { user: true, body: { uris: uris.slice(0, 500) } });
  return { playing: uris.length, device: dev.name };
}

// ---- your playlists + Liked Songs (user token) ----
async function pages(firstUrl, max = 2000) {
  const out = []; let url = firstUrl;
  while (url && out.length < max) {
    const d = await call('GET', url, { user: true });
    out.push(...(d.items || []).filter(Boolean));
    url = d.next ? d.next.replace(API, '') : null;
  }
  return out;
}
let meId = null;
async function me() { if (!meId) meId = (await call('GET', '/me', { user: true })).id; return meId; }
async function myPlaylists() {
  const list = await pages('/me/playlists?limit=50');
  const liked = await call('GET', '/me/tracks?limit=1', { user: true }).catch(() => null);
  const mine = await me().catch(() => null);
  return [
    ...(liked ? [{ kind: 'liked', id: 'liked', uri: 'spotify:liked', name: 'Liked Songs', sub: `${liked.total} tracks`, total: liked.total }] : []),
    ...list.map((p) => {
      const total = (p.items || p.tracks || {}).total;
      return { kind: 'playlist', id: p.id, uri: p.uri, name: p.name, img: img(p.images), total,
        own: !!mine && !!p.owner && p.owner.id === mine, canEdit: !!mine && !!p.owner && (p.owner.id === mine || p.collaborative), desc: p.description || '', public: !!p.public,
        sub: `${p.owner ? p.owner.display_name || p.owner.id : ''}${total != null ? ' · ' + total + ' tracks' : ''}` };
    }),
  ];
}
const trackRow = (t) => t && t.uri && t.uri.startsWith('spotify:track:') ? ({ kind: 'track', id: t.id, uri: t.uri, name: t.name, sub: `${names(t.artists)} - ${t.album ? t.album.name : ''}`, ms: t.duration_ms }) : null;
async function likedTracks() {
  return (await pages('/me/tracks?limit=50')).map((x) => trackRow(x.track)).filter(Boolean);
}
async function playlistTracks(id) {
  let raw;
  try { raw = await pages(`/playlists/${id}/items?limit=50`); }
  catch (e) {
    if (e.status === 404 || e.status === 403) {
      try { raw = await pages(`/playlists/${id}/tracks?limit=50`); }
      catch (e2) {
        if (e2.status === 403 || e2.status === 404) throw new SpotifyError(e2.status, "Spotify doesn't let new apps open this playlist (Spotify-made mixes and editorial playlists are blocked). You can still play it from the Spotify app.");
        throw e2;
      }
    } else throw e;
  }
  return raw.map((x, pos) => { const r = trackRow(x.item || x.track); return r && { ...r, pos }; }).filter(Boolean);
}
async function playContext(contextUri) {
  const dev = await pickDevice();
  if (!dev) throw new SpotifyError(404, 'No Spotify player found. Start Spotify (press Play on Winamp) and try again.');
  await call('PUT', '/me/player/play?' + new URLSearchParams({ device_id: dev.id }), { user: true, body: { context_uri: contextUri } });
  return { playing: 'playlist', device: dev.name };
}
async function createPlaylist(name, opts = {}) {
  const body = { name: String(name).slice(0, 100), public: !!opts.public, description: opts.description != null ? String(opts.description).slice(0, 300) : 'Made in Winamp Music Browser' };
  let p;
  try { p = await call('POST', '/me/playlists', { user: true, body }); }
  catch (e) { if (e.status !== 404 && e.status !== 405) throw e; p = await call('POST', `/users/${await me()}/playlists`, { user: true, body }); }
  return { kind: 'playlist', id: p.id, uri: p.uri, name: p.name };
}
async function addToPlaylist(id, uris) {
  let path = `/playlists/${id}/items`;
  for (let i = 0; i < uris.length; i += 100) {
    const body = { uris: uris.slice(i, i + 100) };
    try { await call('POST', path, { user: true, body }); }
    catch (e) {
      if (i === 0 && path.endsWith('/items') && (e.status === 404 || e.status === 405)) { path = `/playlists/${id}/tracks`; i -= 100; continue; }
      if (e.status === 403) throw new SpotifyError(403, "Spotify won't let you add to that playlist (it isn't yours, or you need to re-login).");
      throw e;
    }
  }
  return { added: uris.length };
}
async function saveLiked(uris) {
  const ids = uris.map((u) => u.split(':')[2]);
  for (let i = 0; i < uris.length; i += 40) {
    try { await call('PUT', '/me/library?' + new URLSearchParams({ uris: uris.slice(i, i + 40).join(',') }), { user: true }); }
    catch (e) {
      if (![404, 405, 400].includes(e.status)) throw e;
      await call('PUT', '/me/tracks', { user: true, body: { ids: ids.slice(i, i + 40) } });
    }
  }
  return { saved: uris.length };
}

// ---- managing your playlists ----
async function updatePlaylist(id, { name, description, public: pub }) {
  const body = {};
  if (name != null) body.name = String(name).slice(0, 100);
  if (description != null) body.description = String(description).slice(0, 300);
  if (pub != null) body.public = !!pub;
  await call('PUT', `/playlists/${id}`, { user: true, body });
  return true;
}
async function unfollowPlaylist(id) { await call('DELETE', `/playlists/${id}/followers`, { user: true }); return true; }
async function withItemsFallback(method, id, body) {
  try { return await call(method, `/playlists/${id}/items`, { user: true, body }); }
  catch (e) { if (e.status === 404 || e.status === 405) return call(method, `/playlists/${id}/tracks`, { user: true, body }); throw e; }
}
async function removeFromPlaylist(id, uris) {
  for (let i = 0; i < uris.length; i += 100) {
    const chunk = uris.slice(i, i + 100);
    // newer API takes { items: [{uri}] }, older takes { tracks: [{uri}] }
    try { await call('DELETE', `/playlists/${id}/items`, { user: true, body: { items: chunk.map((uri) => ({ uri })) } }); }
    catch (e) { if (![400, 404, 405].includes(e.status)) throw e; await call('DELETE', `/playlists/${id}/tracks`, { user: true, body: { tracks: chunk.map((uri) => ({ uri })) } }); }
  }
  return { removed: uris.length };
}
// Move the track at position `from` so it ends up before `insertBefore` (Spotify's rule).
async function reorderPlaylist(id, from, insertBefore) {
  await withItemsFallback('PUT', id, { range_start: from, insert_before: insertBefore, range_length: 1 });
  return true;
}

// ---- similar artists: Last.fm says who's similar, Spotify search finds them ----
const LASTFM = path.join(CFG_DIR, 'lastfm.json');
const simCache = new Map();   // artist name -> rows
const nameCache = new Map();  // name -> spotify artist row or null
async function spotifyArtistByName(name) {
  const key = name.toLowerCase();
  if (nameCache.has(key)) return nameCache.get(key);
  const d = await call('GET', '/search?' + new URLSearchParams({ q: name, type: 'artist', limit: '5' }));
  const list = ((d.artists || {}).items || []).filter(Boolean);
  const a = list.find((x) => x.name.toLowerCase() === key) || list[0] || null;
  const row = a ? { kind: 'artist', id: a.id, uri: a.uri, name: a.name, sub: (a.genres || []).slice(0, 2).join(', '), img: img(a.images) } : null;
  nameCache.set(key, row);
  return row;
}
async function similarArtists(name, limit = 12) {
  const key = `${name.toLowerCase()}|${limit}`;
  if (simCache.has(key)) return simCache.get(key);
  let apiKey;
  try { apiKey = JSON.parse(fs.readFileSync(LASTFM, 'utf8')).api_key; } catch { return []; }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
  let names = [];
  try {
    const res = await fetch('https://ws.audioscrobbler.com/2.0/?' + new URLSearchParams({ method: 'artist.getsimilar', artist: name, api_key: apiKey, format: 'json', autocorrect: '1', limit: String(limit) }), { signal: ctl.signal });
    const j = await res.json();
    names = (((j.similarartists || {}).artist) || []).map((a) => a.name).filter(Boolean).slice(0, limit);
  } catch { return []; } finally { clearTimeout(t); }
  const rows = (await Promise.all(names.map((n) => spotifyArtistByName(n).catch(() => null)))).filter(Boolean);
  const seen = new Set(); const out = [];
  for (const r of rows) if (!seen.has(r.id) && r.name.toLowerCase() !== name.toLowerCase()) { seen.add(r.id); out.push({ ...r, group: 'similar' }); }
  simCache.set(key, out);
  return out;
}

// ---- one-time login: PKCE + a tiny web server on 127.0.0.1:8888 that waits for Spotify's redirect ----
let loginServer = null;
function login(openUrl) {
  if (loginServer) { try { loginServer.close(); } catch {} loginServer = null; }
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  const url = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: creds().client_id, scope: SCOPES, redirect_uri: REDIRECT,
    code_challenge_method: 'S256', code_challenge: challenge, state,
  });
  return new Promise((resolve, reject) => {
    const page = (msg) => `<!doctype html><meta charset=utf-8><body style="background:#000;color:#0f0;font:16px monospace;padding:40px">${msg}</body>`;
    const finish = (err, val) => { clearTimeout(timer); setTimeout(() => { try { srv.close(); } catch {} }, 500); loginServer = null; err ? reject(err) : resolve(val); };
    const srv = http.createServer(async (req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
      const send = (code, msg) => { res.writeHead(code, { 'content-type': 'text/html' }); res.end(page(msg)); };
      if (u.searchParams.get('state') !== state) { send(400, 'Login failed: state mismatch. Close this tab and try again.'); return; }
      if (u.searchParams.get('error')) { send(400, 'Login cancelled: ' + u.searchParams.get('error')); finish(new Error('login cancelled: ' + u.searchParams.get('error'))); return; }
      try {
        const j = await tokenRequest({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: verifier }, false);
        writePrivate(USER_TOKEN, { refresh_token: j.refresh_token, scope: j.scope, saved: new Date().toISOString() });
        userTok = { access: j.access_token, exp: Date.now() + j.expires_in * 1000 };
        send(200, 'Logged in to Spotify. You can close this tab and go back to Winamp.');
        finish(null, true);
      } catch (e) { send(500, 'Login failed: ' + e.message); finish(e); }
    });
    srv.on('error', (e) => finish(new Error(e.code === 'EADDRINUSE' ? 'Port 8888 is busy (another program is using it). Close it and try again.' : e.message)));
    const timer = setTimeout(() => finish(new Error('Login timed out after 5 minutes.')), 5 * 60 * 1000);
    srv.listen(8888, '127.0.0.1', () => { loginServer = srv; openUrl(url); });
  });
}

module.exports = { updatePlaylist, unfollowPlaylist, removeFromPlaylist, reorderPlaylist, similarArtists, missingScopes, myPlaylists, likedTracks, playlistTracks, playContext, createPlaylist, addToPlaylist, saveLiked, search, artistAlbums, albumTracks, queue, playNow, login, logout, loggedIn, SpotifyError };
