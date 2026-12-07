// Mouse-click watcher: reads raw button presses from /dev/input/event* (evdev), so the
// auto-hide can tell a CLICK from a mere hover (Hyprland focuses windows on hover).
// No native addon: each readable mouse/touchpad gets a tiny worker thread that does a
// blocking read() and sends back button presses. Devices that come and go (the Bluetooth
// Orochi) are picked up by rescanning every 5 seconds.
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');

const EV_KEY = 1;
const BUTTONS = { 0x110: 'left', 0x111: 'right', 0x112: 'middle' };
const BTN_TOUCH = 0x14a;
const EVENT_SIZE = 24; // struct input_event on 64-bit: timeval (8+8), type u16, code u16, value s32

// Parse a buffer of input_event structs -> [{ sec, usec, type, code, value }]
function parseEvents(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const out = [];
  for (let off = 0; off + EVENT_SIZE <= buf.length; off += EVENT_SIZE) {
    out.push({
      sec: Number(buf.readBigInt64LE(off)), usec: Number(buf.readBigInt64LE(off + 8)),
      type: buf.readUInt16LE(off + 16), code: buf.readUInt16LE(off + 18), value: buf.readInt32LE(off + 20),
    });
  }
  return out;
}

// Turn events into clicks. Real buttons count on press. A touchpad tap shows up only as a
// short BTN_TOUCH (libinput turns it into a click), so a touch < 220 ms counts as a click too.
function clickDetector() {
  let touchAt = null;
  return (ev) => {
    if (ev.type !== EV_KEY) return null;
    const t = ev.sec * 1000 + ev.usec / 1000;
    if (BUTTONS[ev.code] && ev.value === 1) return BUTTONS[ev.code];
    if (ev.code === BTN_TOUCH) {
      if (ev.value === 1) touchAt = t;
      else if (ev.value === 0 && touchAt != null) { const d = t - touchAt; touchAt = null; if (d < 220) return 'tap'; }
    }
    return null;
  };
}

// Does the sysfs "capabilities/key" bitmask (hex words, most significant first) contain `bit`?
function hasKeyBit(mask, bit) {
  const words = mask.trim().split(/\s+/).reverse(); // least significant word first
  const w = words[Math.floor(bit / 64)];
  return !!w && ((BigInt('0x' + w) >> BigInt(bit % 64)) & 1n) === 1n;
}

const WORKER = `
const { workerData, parentPort } = require('worker_threads');
const fs = require('fs');
let fd;
try { fd = fs.openSync(workerData.dev, 'r'); } catch (e) { parentPort.postMessage({ err: e.code }); process.exit(0); }
parentPort.postMessage({ open: true });
const buf = Buffer.alloc(24 * 64);
for (;;) {
  let n;
  try { n = fs.readSync(fd, buf, 0, buf.length, null); } catch (e) { parentPort.postMessage({ err: e.code }); break; }
  if (n <= 0) break;
  parentPort.postMessage({ data: Buffer.from(buf.subarray(0, n)) });
}
try { fs.closeSync(fd); } catch {}
`;

class ClickWatcher {
  constructor({ onClick, log }) {
    this.onClick = onClick; this.log = log;
    this.workers = new Map(); // dev -> worker
    this.denied = new Set();
    this.available = false;
    this.warned = false;
  }
  start() { this.scan(); this.timer = setInterval(() => this.scan(), 5000); }
  stop() { clearInterval(this.timer); for (const w of this.workers.values()) w.terminate(); this.workers.clear(); }

  candidates() {
    const base = '/sys/class/input';
    let list = [];
    try { list = fs.readdirSync(base).filter((n) => /^event\d+$/.test(n)); } catch { return []; }
    return list.filter((n) => {
      try {
        const key = fs.readFileSync(path.join(base, n, 'device/capabilities/key'), 'utf8');
        const props = fs.readFileSync(path.join(base, n, 'device/uevent'), 'utf8');
        return hasKeyBit(key, 0x110) || /touchpad/i.test(fs.readFileSync(path.join(base, n, 'device/name'), 'utf8')) || /ID_INPUT_TOUCHPAD/.test(props);
      } catch { return false; }
    }).map((n) => '/dev/input/' + n);
  }

  scan() {
    const devs = this.candidates();
    let readable = 0;
    for (const dev of devs) {
      if (this.workers.has(dev)) { readable++; continue; }
      try { fs.accessSync(dev, fs.constants.R_OK); } catch {
        if (!this.denied.has(dev)) this.denied.add(dev);
        continue;
      }
      readable++;
      this.denied.delete(dev);
      const detect = clickDetector();
      const w = new Worker(WORKER, { eval: true, workerData: { dev } });
      this.workers.set(dev, w);
      w.on('message', (m) => {
        if (m.open) this.log('clicks: watching', dev);
        if (m.data) for (const ev of parseEvents(m.data)) { const c = detect(ev); if (c) this.onClick(c, dev); }
        if (m.err) this.log('clicks:', dev, m.err);
      });
      w.on('exit', () => { this.workers.delete(dev); });
      w.on('error', (e) => { this.log('clicks worker error', dev, e.message); this.workers.delete(dev); });
    }
    const was = this.available;
    this.available = readable > 0;
    if (!this.available && !this.warned) { this.warned = true; this.log('clicks: no mouse device is readable yet (needs the udev rule in system/). Auto-hide will NOT hide on hover; the player stays visible.'); }
    if (this.available && !was) this.log('clicks: click detection active on', readable, 'device(s)');
  }
}

module.exports = { ClickWatcher, parseEvents, clickDetector, hasKeyBit };
