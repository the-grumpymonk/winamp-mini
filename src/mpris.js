// Talks to Spotify over D-Bus using the MPRIS standard (the same thing your
// keyboard's media keys use). No polling of Spotify's UI, no Spotify API keys.
const dbus = require('dbus-next');
const { EventEmitter } = require('events');

const NAME = 'org.mpris.MediaPlayer2.spotify';
const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';

const unwrap = (v) => (v && typeof v === 'object' && 'value' in v && 'signature' in v ? v.value : v);
const num = (v) => (typeof v === 'bigint' ? Number(v) : Number(v || 0));

class Spotify extends EventEmitter {
  constructor() {
    super();
    this.bus = dbus.sessionBus();
    this.player = null;
    this.props = null;
    this.state = { available: false, status: 'Stopped', title: '', artist: '', album: '',
      trackId: '', length: 0, position: 0, volume: 1, artUrl: '', shuffle: false };
    this._posTimer = null;
  }

  async start() {
    const dbusObj = await this.bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
    const dbusIface = dbusObj.getInterface('org.freedesktop.DBus');
    dbusIface.on('NameOwnerChanged', (name, oldOwner, newOwner) => {
      if (name !== NAME) return;
      if (newOwner) this._connect();
      else this._disconnect();
    });
    const names = await dbusIface.ListNames();
    if (names.includes(NAME)) await this._connect();
    else this._emit();
    this._posTimer = setInterval(() => this._pollPosition(), 1000);
  }

  async _connect() {
    try {
      const obj = await this.bus.getProxyObject(NAME, PATH);
      this.player = obj.getInterface(PLAYER);
      this.props = obj.getInterface('org.freedesktop.DBus.Properties');
      this.props.on('PropertiesChanged', (iface, changed) => {
        if (iface === PLAYER) this._apply(changed);
      });
      this.player.on('Seeked', (pos) => { this.state.position = num(pos) / 1e6; this._emit(); });
      const all = await this.props.GetAll(PLAYER);
      this.state.available = true;
      this._apply(all);
    } catch (e) {
      console.error('[mpris] connect failed:', e.message);
      this._disconnect();
    }
  }

  _disconnect() {
    this.player = null; this.props = null;
    Object.assign(this.state, { available: false, status: 'Stopped', title: 'Spotify is not running', artist: '', length: 0, position: 0 });
    this._emit();
  }

  _apply(changed) {
    const s = this.state;
    if (changed.PlaybackStatus) s.status = unwrap(changed.PlaybackStatus);
    if (changed.Volume) s.volume = num(unwrap(changed.Volume));
    // `false` is a real value, so a truthiness check would miss shuffle turning off.
    if (Object.prototype.hasOwnProperty.call(changed, 'Shuffle')) s.shuffle = !!unwrap(changed.Shuffle);
    if (changed.Position) s.position = num(unwrap(changed.Position)) / 1e6;
    if (changed.Metadata) {
      const md = unwrap(changed.Metadata) || {};
      const g = (k) => unwrap(md[k]);
      s.trackId = g('mpris:trackid') || '';
      s.title = g('xesam:title') || '';
      const artist = g('xesam:artist');
      s.artist = Array.isArray(artist) ? artist.join(', ') : (artist || '');
      s.album = g('xesam:album') || '';
      s.length = num(g('mpris:length')) / 1e6;
      s.artUrl = g('mpris:artUrl') || '';
    }
    this._emit();
  }

  async _pollPosition() {
    if (!this.props) return;
    try {
      // Spotify sometimes skips the Metadata change signal, so re-read
      // title/artist/status every tick instead of trusting the signal alone.
      const all = await this.props.GetAll(PLAYER);
      this._apply(all);
    } catch { /* Spotify may be shutting down */ }
  }

  _emit() { this.emit('state', { ...this.state }); }

  async command(cmd, arg) {
    if (!this.player) return { ok: false, error: 'Spotify is not running' };
    try {
      switch (cmd) {
        case 'play': await this.player.Play(); break;
        case 'pause': await this.player.Pause(); break;
        case 'playpause': await this.player.PlayPause(); break;
        case 'stop': // Spotify's MPRIS Stop is unreliable; classic Stop = pause + rewind
          await this.player.Pause();
          if (this.state.trackId) await this.player.SetPosition(this.state.trackId, 0n);
          break;
        case 'next': await this.player.Next(); break;
        case 'previous': await this.player.Previous(); break;
        case 'seek': // arg = seconds from start of track
          if (this.state.trackId) await this.player.SetPosition(this.state.trackId, BigInt(Math.max(0, Math.round(arg * 1e6))));
          this.state.position = arg; break;
        case 'volume': // arg = 0..1
          await this.props.Set(PLAYER, 'Volume', new dbus.Variant('d', Math.max(0, Math.min(1, arg))));
          break;
        case 'shuffle': { // arg = true/false. Spotify then picks a random track on Next.
          const on = !!arg;
          await this.props.Set(PLAYER, 'Shuffle', new dbus.Variant('b', on));
          this.state.shuffle = on;
          this._emit();
          break;
        }
        default: return { ok: false, error: 'unknown command ' + cmd };
      }
      return { ok: true };
    } catch (e) {
      console.error('[mpris]', cmd, 'failed:', e.message);
      return { ok: false, error: e.message };
    }
  }
}

module.exports = { Spotify };
