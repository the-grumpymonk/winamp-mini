// Auto-hide: get the player out of the way while Ric works in another window on
// the laptop screen, and bring it back when he's on the MSI, the laptop is empty,
// or the pointer sits in the bottom-right corner of the laptop workspace.
// It listens to Hyprland's event socket ("socket2"), which announces every focus
// change, window open/close and workspace switch as a line like "activewindow>>...".
const net = require('net');
const path = require('path');

const WATCH = new Set(['activewindow', 'activewindowv2', 'focusedmon', 'focusedmonv2', 'openwindow', 'closewindow', 'workspace', 'workspacev2', 'movewindow', 'movewindowv2']);
const HIDE_WS = 'special:miniplayer';
// Logical pixels. The player parks in this corner, so the zone sits inside it
// once the window is showing and a click there does not count as "click away".
const CORNER = 64;

function cursorXY(pos) {
  try {
    const o = JSON.parse(pos);
    if (Number.isFinite(o.x) && Number.isFinite(o.y)) return o;
  } catch { /* text form below */ }
  const m = /(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/.exec(pos || '');
  return m ? { x: +m[1], y: +m[2] } : null;
}

// Bottom-right of one monitor, in the same logical coordinates Hyprland uses
// for cursorpos and window `at`. That corner belongs to whichever workspace
// is showing on the laptop screen — the workspace the player lives on.
function inCorner(mon, x, y) {
  if (!mon || !mon.scale) return false;
  const right = mon.x + mon.width / mon.scale;
  const bottom = mon.y + mon.height / mon.scale;
  return x >= right - CORNER && x < right && y >= bottom - CORNER && y < bottom;
}

class AutoHide {
  constructor({ hypr, isMine, monitorName, onShown, log, enabled }) {
    Object.assign(this, { hypr, isMine, monitorName, onShown, log });
    this.enabled = enabled;
    this.hidden = false;
    this.timer = null;
    this.sock = null;
    this.stopped = false;
    // Click gating: Hyprland focuses on hover, so only a real click on the laptop screen
    // (from clicks.js) is allowed to hide the player.
    this.clicks = null;     // ClickWatcher, set by main.js
    this.clicked = false;   // a click on the laptop screen (not on the player) since last show
    this.cornerHot = false; // pointer is in the laptop workspace's bottom-right corner
    this.forceShow = false; // one-shot, used when the visualizer is turned on
    this.cornerTimer = null;
  }

  // Pop the player back onto the laptop workspace on the next decision.
  requestShow() { this.forceShow = true; this.clicked = false; this.schedule(); }

  // Called by the click watcher for every mouse button press / touchpad tap.
  async noteClick() {
    if (!this.enabled) return;
    const [pos, mj, cj] = await Promise.all([this.hypr(['cursorpos', '-j']), this.hypr(['monitors', '-j']), this.hypr(['clients', '-j'])]);
    const xy = cursorXY(pos);
    if (!xy) return;
    const { x, y } = xy;
    const monitors = JSON.parse(mj || '[]'), clients = JSON.parse(cj || '[]');
    const lap = monitors.find((m) => m.name === this.monitorName);
    if (!lap) return;
    const lw = lap.width / lap.scale, lh = lap.height / lap.scale;
    const onLap = x >= lap.x && x < lap.x + lw && y >= lap.y && y < lap.y + lh;
    if (!onLap) return;
    const player = clients.find((c) => this.isMine(c) && c.title === 'winamp-mini');
    const inside = (c) => c && x >= c.at[0] && x < c.at[0] + c.size[0] && y >= c.at[1] && y < c.at[1] + c.size[1];
    if (player && player.workspace && player.workspace.name !== HIDE_WS && inside(player)) return; // clicking the player itself
    const over = clients.filter((c) => !this.isMine(c) && c.workspace && c.workspace.id === lap.activeWorkspace.id && inside(c));
    if (!over.length) return; // clicked empty desktop
    this.clicked = true;
    this.schedule();
  }

  // Hyprland does not announce pointer motion, so while the player is hidden
  // we ask where the cursor is. Entering the corner brings the player back.
  async noteCursor() {
    if (!this.enabled || !this.hidden) { this.cornerHot = false; return; }
    const [pos, mj] = await Promise.all([this.hypr(['cursorpos', '-j']), this.hypr(['monitors', '-j'])]);
    const xy = cursorXY(pos);
    let monitors = [];
    try { monitors = JSON.parse(mj || '[]'); } catch { return; }
    const lap = monitors.find((m) => m.name === this.monitorName);
    const hot = !!(xy && inCorner(lap, xy.x, xy.y));
    if (hot === this.cornerHot) return;
    this.cornerHot = hot;
    if (hot) this.schedule();
  }

  start() {
    const sig = process.env.HYPRLAND_INSTANCE_SIGNATURE;
    const dir = process.env.XDG_RUNTIME_DIR;
    if (!sig || !dir) { this.log('autohide: not running under Hyprland'); return; }
    const sockPath = path.join(dir, 'hypr', sig, '.socket2.sock');
    let buf = '';
    this.sock = net.createConnection(sockPath);
    this.sock.on('connect', () => { this.log('autohide: listening on', sockPath); this.schedule(); });
    this.sock.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n'); buf = lines.pop();
      if (lines.some((l) => WATCH.has(l.split('>>')[0]))) this.schedule();
    });
    this.sock.on('error', (e) => this.log('autohide socket error:', e.message));
    this.sock.on('close', () => { if (!this.stopped) setTimeout(() => this.start(), 2000); });
    if (!this.cornerTimer) {
      this.cornerTimer = setInterval(() => {
        this.noteCursor().catch((e) => this.log('autohide corner:', e.message));
      }, 200);
    }
  }

  stop() { this.stopped = true; clearTimeout(this.timer); clearInterval(this.cornerTimer); this.cornerTimer = null; if (this.sock) this.sock.destroy(); }

  // Debounce: wait until focus has settled for 300ms before deciding (no flicker).
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.evaluate().catch((e) => this.log('autohide:', e.message)), 300); }

  setEnabled(on) { this.enabled = on; this.schedule(); }

  async evaluate() {
    const [cj, mj, aj] = await Promise.all([this.hypr(['clients', '-j']), this.hypr(['monitors', '-j']), this.hypr(['activewindow', '-j'])]);
    if (!cj || !mj) return;
    const clients = JSON.parse(cj), monitors = JSON.parse(mj);
    let active = {}; try { active = JSON.parse(aj || '{}'); } catch {}
    const player = clients.find((c) => this.isMine(c) && c.title === 'winamp-mini');
    if (!player) return;
    const lap = monitors.find((m) => m.name === this.monitorName);
    const focusedMon = monitors.find((m) => m.focused);
    let want; // 'hide' | 'show' | null (leave as is)
    const saverOn = clients.some((c) => c.class === 'org.omarchy.screensaver');
    const force = this.forceShow;
    this.forceShow = false;
    if (saverOn) { want = 'hide'; this.saverHid = true; }
    else if (this.saverHid) { want = 'show'; this.saverHid = false; }
    else if (!this.enabled || !lap) want = 'show';
    else if (active.address && this.isMine(active)) want = null; // Ric is using the player itself
    else if (focusedMon && focusedMon.name !== this.monitorName) { want = 'show'; this.clicked = false; }
    else if (force || this.cornerHot) { want = 'show'; this.clicked = false; }
    else {
      const others = clients.filter((c) => !this.isMine(c) && c.mapped !== false && c.workspace && c.workspace.id === lap.activeWorkspace.id);
      if (!others.length) want = 'show';
      else if (active.address && active.monitor === lap.id && !this.isMine(active)) {
        // Hover-focus alone never hides: need a real click, and click detection must be working.
        want = this.clicks && this.clicks.available && this.clicked ? 'hide' : (this.hidden ? null : 'show');
      }
      else want = 'show';
    }
    const isHidden = player.workspace && player.workspace.name === HIDE_WS;
    if (want === 'hide' && !isHidden) {
      await this.hypr(['dispatch', `hl.dsp.window.pin({ action = "unset", window = "address:${player.address}" })`]);
      await this.hypr(['dispatch', `hl.dsp.window.move({ workspace = "${HIDE_WS}", follow = false, window = "address:${player.address}" })`]);
      this.hidden = true; this.log('autohide: hid player (focus on', active.class || '?', 'on', this.monitorName + ')');
    } else if (want === 'show' && isHidden) {
      await this.hypr(['dispatch', `hl.dsp.window.move({ workspace = "${lap ? lap.activeWorkspace.name : 'e+0'}", follow = false, window = "address:${player.address}" })`]);
      await this.hypr(['dispatch', `hl.dsp.window.pin({ action = "set", window = "address:${player.address}" })`]);
      this.hidden = false; this.clicked = false; this.cornerHot = false; this.log('autohide: showed player');
      this.onShown();
    }
  }
}

module.exports = { AutoHide };
