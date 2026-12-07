const { contextBridge } = require('electron');
const calls = [];
const pl = [{ kind: 'liked', id: 'liked', uri: 'spotify:liked', name: 'Liked Songs', sub: '3 tracks', total: 3 },
  { kind: 'playlist', id: 'A'.repeat(22), uri: 'spotify:playlist:' + 'A'.repeat(22), name: 'Mine', own: true, canEdit: true, sub: 'ric', total: 2 },
  { kind: 'playlist', id: 'B'.repeat(22), uri: 'spotify:playlist:' + 'B'.repeat(22), name: 'Not mine', own: false, canEdit: false, sub: 'x', total: 2 }];
const tr = [0, 1].map((i) => ({ kind: 'track', id: 'T' + i, uri: 'spotify:track:' + String(i).repeat(22), name: 'Track ' + i, sub: '', ms: 1000, pos: i }));
const f = (n, v) => async (...a) => { calls.push([n, ...a]); return typeof v === 'function' ? v(...a) : v; };
contextBridge.exposeInMainWorld('music', {
  status: f('status', { loggedIn: true, missingScopes: [] }), search: f('search', []), similar: f('similar', []),
  artistAlbums: f('aa', []), albumTracks: f('at', []), myPlaylists: f('myPlaylists', pl), liked: f('liked', tr),
  playlistTracks: f('pt', tr), createPlaylist: f('create', { id: 'C' }), updatePlaylist: f('update', true),
  unfollowPlaylist: f('unfollow', true), removeFromPlaylist: f('remove', {}), reorderPlaylist: f('reorder', true),
  queue: f('queue', { added: 1, device: 'x' }), playNow: f('play', {}), playContext: f('ctx', { device: 'x' }),
  addToPlaylist: f('add', {}), saveLiked: f('like', {}), login: f('login', true), logout: f('logout', true), close: f('close', true),
  onStyle: () => {}, onFocusSearch: () => {}, _calls: () => calls,
});
