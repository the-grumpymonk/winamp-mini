// Unit tests for src/clicks.js and the click-gated hide in src/autohide.js. Run: node test/clicks.test.js
const assert = require('assert');
const { parseEvents, clickDetector, hasKeyBit, ClickWatcher } = require('../src/clicks');
const { AutoHide } = require('../src/autohide');
const ev = (sec, usec, type, code, value) => { const b = Buffer.alloc(24); b.writeBigInt64LE(BigInt(sec), 0); b.writeBigInt64LE(BigInt(usec), 8); b.writeUInt16LE(type, 16); b.writeUInt16LE(code, 18); b.writeInt32LE(value, 20); return b; };
let n = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => { n++; console.log('PASS', name); }, (e) => { console.log('FAIL', name, e.message); process.exitCode = 1; });
(async () => {
await t('parse one event', () => assert.deepStrictEqual(parseEvents(ev(1760918400, 123456, 1, 0x110, 1)), [{ sec: 1760918400, usec: 123456, type: 1, code: 0x110, value: 1 }]));
await t('parse several + ignore partial tail', () => { const b = Buffer.concat([ev(1, 0, 2, 0, -5), ev(1, 1, 1, 0x111, 1), ev(1, 2, 0, 0, 0), Buffer.alloc(10)]); const e = parseEvents(b); assert.strictEqual(e.length, 3); assert.strictEqual(e[0].value, -5); assert.strictEqual(e[1].code, 0x111); });
await t('left/right/middle press = click, release ignored', () => { const d = clickDetector(); assert.strictEqual(d({ type: 1, code: 0x110, value: 1, sec: 0, usec: 0 }), 'left'); assert.strictEqual(d({ type: 1, code: 0x110, value: 0, sec: 0, usec: 0 }), null); assert.strictEqual(d({ type: 1, code: 0x111, value: 1, sec: 0, usec: 0 }), 'right'); assert.strictEqual(d({ type: 1, code: 0x112, value: 1, sec: 0, usec: 0 }), 'middle'); });
await t('motion events are not clicks', () => { const d = clickDetector(); assert.strictEqual(d({ type: 2, code: 0, value: 4, sec: 0, usec: 0 }), null); });
await t('short touchpad touch = tap, long touch (moving cursor) = nothing', () => { const d = clickDetector();
  d({ type: 1, code: 0x14a, value: 1, sec: 10, usec: 0 }); assert.strictEqual(d({ type: 1, code: 0x14a, value: 0, sec: 10, usec: 120000 }), 'tap');
  d({ type: 1, code: 0x14a, value: 1, sec: 20, usec: 0 }); assert.strictEqual(d({ type: 1, code: 0x14a, value: 0, sec: 20, usec: 900000 }), null); });
await t('BTN_LEFT bit in real sysfs masks', () => { assert(hasKeyBit('3f0000 0 0 0 0', 0x110)); assert(hasKeyBit('e520 10000 0 0 0 0', 0x110)); assert(!hasKeyBit('8000 10000000000000 0', 0x110)); assert(!hasKeyBit('0', 0x110)); });
await t('watcher with no readable devices: available=false, logs once', () => { const logs = []; const w = new ClickWatcher({ onClick() {}, log: (...a) => logs.push(a.join(' ')) }); w.candidates = () => ['/dev/input/event26']; w.scan(); w.scan(); w.stop(); assert.strictEqual(w.available, false); assert.strictEqual(logs.filter((l) => /not readable|NOT hide/.test(l)).length, 1); });

// --- autohide decision with a fake Hyprland ---
function fakeHypr(state) {
  const cmds = [];
  const hypr = async (args) => {
    if (args[0] === 'clients') return JSON.stringify(state.clients);
    if (args[0] === 'monitors') return JSON.stringify(state.monitors);
    if (args[0] === 'activewindow') return JSON.stringify(state.active);
    if (args[0] === 'cursorpos') return JSON.stringify(state.cursor);
    if (args[0] === 'dispatch') { cmds.push(args[1]); if (/miniplayer/.test(args[1])) state.clients[0].workspace = { id: -99, name: 'special:miniplayer' }; else if (/workspace = "6"/.test(args[1])) state.clients[0].workspace = { id: 6, name: '6' }; return 'ok'; }
  };
  return { hypr, cmds };
}
const mkState = () => ({
  monitors: [{ id: 0, name: 'eDP-2', x: 1920, y: 0, width: 2560, height: 1600, scale: 2.5, focused: true, activeWorkspace: { id: 6, name: '6' } }, { id: 1, name: 'HDMI-A-1', x: 0, y: 0, width: 1920, height: 1080, scale: 1, focused: false, activeWorkspace: { id: 1, name: '1' } }],
  clients: [{ address: '0xP', pid: 1, title: 'winamp-mini', class: 'winamp-mini', at: [2653, 392], size: [275, 232], workspace: { id: 6, name: '6' }, monitor: 0 },
            { address: '0xG', pid: 2, title: 'Grok', class: 'grok-bot', at: [1930, 10], size: [1000, 600], workspace: { id: 6, name: '6' }, monitor: 0, mapped: true }],
  active: { address: '0xG', pid: 2, class: 'grok-bot', monitor: 0 }, cursor: { x: 2100, y: 200 },
});
const mkAH = (state, available = true) => { const f = fakeHypr(state); const a = new AutoHide({ hypr: f.hypr, isMine: (c) => c && c.pid === 1, monitorName: 'eDP-2', onShown() {}, log() {}, enabled: true }); a.clicks = { available }; return { a, f }; };
await t('hover-focus on laptop window, no click -> stays visible', async () => { const s = mkState(); const { a, f } = mkAH(s); await a.evaluate(); assert.strictEqual(f.cmds.length, 0); assert.strictEqual(s.clients[0].workspace.name, '6'); });
await t('click on laptop window -> hides', async () => { const s = mkState(); const { a, f } = mkAH(s); a.schedule = () => {}; await a.noteClick(); assert(a.clicked); await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, 'special:miniplayer'); });
await t('click on the player itself -> no hide', async () => { const s = mkState(); s.cursor = { x: 2700, y: 450 }; const { a } = mkAH(s); a.schedule = () => {}; await a.noteClick(); assert(!a.clicked); });
await t('click on the MSI -> no hide flag', async () => { const s = mkState(); s.cursor = { x: 500, y: 500 }; const { a } = mkAH(s); a.schedule = () => {}; await a.noteClick(); assert(!a.clicked); });
await t('focus moves to MSI -> shows and clears click flag', async () => { const s = mkState(); const { a } = mkAH(s); a.schedule = () => {}; await a.noteClick(); await a.evaluate(); s.monitors[0].focused = false; s.monitors[1].focused = true; s.active = { address: '0xX', pid: 3, monitor: 1 }; await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, '6'); assert(!a.clicked); });
await t('click detection unavailable -> never hides even with focus on laptop', async () => { const s = mkState(); const { a } = mkAH(s, false); a.clicked = true; await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, '6'); });

function hidePlayer(s) { s.clients[0].workspace = { id: -99, name: 'special:miniplayer' }; }
await t('cursor in the laptop bottom-right corner -> hidden player shows', async () => {
  const s = mkState(); hidePlayer(s); s.cursor = { x: 2943, y: 639 };
  const { a } = mkAH(s); a.hidden = true; a.clicked = true; a.schedule = () => {};
  await a.noteCursor(); assert.strictEqual(a.cornerHot, true);
  await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, '6'); assert.strictEqual(a.clicked, false);
});
await t('cursor just outside the corner -> stays hidden', async () => {
  const s = mkState(); hidePlayer(s); s.cursor = { x: 2879, y: 639 };
  const { a } = mkAH(s); a.hidden = true; a.schedule = () => {};
  await a.noteCursor(); assert.strictEqual(a.cornerHot, false);
  await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, 'special:miniplayer');
});
await t('MSI bottom-right is not the laptop corner', async () => {
  const s = mkState(); hidePlayer(s); s.cursor = { x: 1910, y: 1070 };
  const { a } = mkAH(s); a.hidden = true; a.schedule = () => {};
  await a.noteCursor(); assert.strictEqual(a.cornerHot, false);
});
await t('screensaver stays hidden even with the corner hot', async () => {
  const s = mkState(); hidePlayer(s);
  s.clients.push({ address: '0xS', pid: 9, title: 'saver', class: 'org.omarchy.screensaver', at: [1920, 0], size: [1024, 640], workspace: { id: 6, name: '6' }, monitor: 0, mapped: true });
  const { a, f } = mkAH(s); a.hidden = true; a.cornerHot = true;
  await a.evaluate(); assert.strictEqual(s.clients[0].workspace.name, 'special:miniplayer'); assert.strictEqual(f.cmds.length, 0);
});
console.log(n, 'tests passed');
})();
