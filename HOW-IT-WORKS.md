# Mini player: how it works (and how it was built)

A small classic-skin player that sits in the bottom-right corner of the laptop
screen and remote-controls Spotify. Spotify keeps playing in the background on a
hidden workspace. The player is built on **Webamp**, an open-source remake of
the classic Winamp 2 player that runs in a web page.

## Everyday use
| What | How |
|---|---|
| Open the mini player | **Super+Alt+M**, or Super+Space and type "Mini Player" |
| Show/hide Spotify's big window | **Super+Shift+M** (starts Spotify if it isn't running) |
| Auto-hide on/off | **Super+Alt+H** (a notification says ON/OFF; remembered). While hidden, move the pointer into the bottom-right corner of the laptop workspace and it pops back up |
| Play / pause / stop / prev / next | The player's buttons (they drive Spotify) |
| Seek / volume | Drag the long position bar or the volume slider |
| Change skin | Click **Eject** (⏏) to open the Skin Museum picker, or right-click the player > Skins |
| Milkdrop visualizer | **Super+Alt+V** toggles it (a notification says ON/OFF). Also: right-click the player, then Milkdrop. Close it with its ×. Remembered |
| Visualizer picker | Press **L** while the player is focused, or right-click the Milkdrop window and choose **Preset Picker...**. Pick a Milkdrop preset, star favorites, lock or cycle (default 30s), or switch to the classic Spectrum Analyzer / Oscilloscope (Winamp options included). Choices are remembered |
| Equalizer / playlist | The EQ and PL buttons |
| Bigger player | Right-click > Options > Double Size (remembered) |
| Move it | It's parked bottom-right on the laptop screen on purpose; it snaps back there |
| Close | The player's × button |

## Step-by-step: what was done and why

1. **Looked before touching anything.** `hyprctl clients` showed that Spotify was
   open as class `Spotify`. `hyprctl binds` showed Super+Shift+M was already "Music"
   (open Spotify) and Super+Alt+M was free. Spotify answered on D-Bus with
   `gdbus call ... org.mpris.MediaPlayer2.spotify ...`, which showed play status,
   position, volume and track info. That's the control channel.
2. **Read Omarchy's Lua config style** in `/usr/share/omarchy/default/hypr/`
   (`helpers.lua`, `apps/pip.lua`). Omarchy gives you helpers: `o.window(match, rules)`
   for window rules and `o.bind(keys, description, command)` for keybinds.
3. **Backups first:** `cp hyprland.lua hyprland.lua.bak-winamp` (plus
   `music.lua.bak-*` and `monitors.lua.bak-*` before later edits).
4. **New file `~/.config/hypr/music.lua`** plus one line `require("hypr.music")`
   in `hyprland.lua`. Everything music-related lives in this one file:
   - `o.window("^([Ss]potify)$", { workspace = "special:music silent" })`: Spotify opens
     on a hidden "special" workspace (a scratchpad) instead of your desktop.
   - `hl.unbind("SUPER + SHIFT + M")` then a new Super+Shift+M that runs
     `~/apps/winamp-mini/bin/spotify-toggle`. That script runs
     `hyprctl dispatch 'hl.dsp.workspace.toggle_special("music")'` if Spotify is running,
     and starts Spotify if it isn't.
   - Super+Alt+M opens the player, or focuses it if it's already open.
   - The player's own rule sets `float`, `pin` (visible on every workspace),
     `monitor = "eDP-2"` (the laptop), no border, and a `move` to the bottom-right corner.
   - Checked with `hyprctl reload` and `hyprctl configerrors` (no errors).
   - The Spotify window that was already open got moved once by hand, because rules
     only apply to new windows.
5. **Auto-hide (`src/autohide.js`).** A first try reserved a strip at the bottom of
   the laptop screen, but it cut off the Grok Bot input box, so it was removed. Now the
   player hides itself instead:
   - While the player runs, it listens to Hyprland's event socket
     (`$XDG_RUNTIME_DIR/hypr/<instance>/.socket2.sock`). Hyprland writes a line there
     for every focus change, window open/close and workspace switch.
   - After things have been quiet for 300ms (so it doesn't flicker), it asks
     `hyprctl activewindow/monitors/clients` and decides:
     - You're using another window on the laptop screen → **hide**. A pinned window
       can't change workspace, so it runs `hl.dsp.window.pin({ action = "unset" })`, then
       `hl.dsp.window.move({ workspace = "special:miniplayer", follow = false })`.
     - Focus is on the MSI, or the laptop's workspace has no other windows → **show**.
       It moves the player back to the laptop's workspace, pins it again and snaps it
       to the bottom-right corner.
     - The player itself has focus → leave it alone.
   - Milkdrop is part of the same window, so it hides and comes back with the player and
     keeps running.
   - Super+Alt+H runs `bin/winamp-mini --toggle-autohide`, which tells the running
     player to flip the setting. It was a free key (`hyprctl binds`).
6. **The app** lives in `~/apps/winamp-mini` (`npm install electron webamp butterchurn
   butterchurn-presets dbus-next esbuild`):
   - `src/main.js` runs the window. It talks to Spotify, to Hyprland (`hyprctl`) and
     to the Skin Museum.
   - `src/mpris.js` is the Spotify remote. It uses D-Bus/MPRIS, the same standard your
     media keys use: Play, Pause, Next, Previous, SetPosition (seek) and Volume, and it
     listens for track changes.
   - `src/renderer.js` sets up Webamp. Webamp normally plays files itself. We hand it a
     stand-in "media engine" (`SpotifyMedia`) so its buttons, seek bar and volume go
     to Spotify, and Spotify's title, time and play state get copied onto the display.
     Next and Prev are caught before Webamp sees them and sent to Spotify. Eject opens
     the skin picker.
   - `src/skins.html` is the skin picker. It searches the real Winamp Skin Museum API
     (`https://api.webamp.org/graphql`) and downloads `.wsz` files from
     `https://r2.webampskins.org/skins/<md5>.wsz` into `~/.local/share/winamp-mini/skins/`.
   - `npm run build` bundles the page code into `dist/renderer.bundle.js`.
7. **Visualizers (spectrum + Milkdrop):** every speaker output has a "monitor" input
   that carries a copy of what's playing. At startup the app runs
   `pactl get-default-sink`, then points its "microphone" at `<that sink>.monitor`
   using `PULSE_SOURCE`. The page records that with `getUserMedia` and feeds it into
   the visualizers only. It is never played back, so there's no echo. Milkdrop uses
   Butterchurn with 100 presets.
8. **Window fitting:** the app watches which Webamp windows are open (main, EQ,
   Milkdrop, playlist), stacks them under each other, resizes the real window to fit
   (`hl.dsp.window.resize`), and snaps it back to the laptop's bottom-right corner
   (`hl.dsp.window.move`).
9. **Launcher:** `~/.local/share/applications/winamp-mini.desktop`. It does **not**
   start automatically when you log in. To make it autostart, add
   `o.launch_on_start(os.getenv("HOME") .. "/apps/winamp-mini/bin/winamp-mini")` to
   `~/.config/hypr/autostart.lua`.

## What was tested (Oct 19, 2026)
- The player plus Milkdrop opens at 275×232, floating and pinned, bottom-right on eDP-2.
- Auto-hide (checked with `hyprctl`): focus Grok Bot on eDP-2 → player moves to
  `special:miniplayer` (hidden). Focus the MSI → it's back on workspace 6, pinned,
  bottom-right. Focus the player itself → stays. Auto-hide OFF → stays visible even
  with Grok Bot focused.
- Pause → Spotify paused. Play → Spotify played. Volume 60 → Spotify volume 0.6.
  The title, time and play state followed Spotify.
- The visualizer gets real sound from the speakers' monitor.
- Milkdrop opened under the player and the window grew to 275×232.
- Searched the Skin Museum, downloaded "Green Dimension V1", and applied it. It worked.
- Super+Shift+M showed and then hid Spotify.

## Limits / good to know
- **EQ, balance and preamp are just for show.** Spotify's sound doesn't go through
  Webamp, so they can't change it. Volume works because it controls Spotify's own volume.
- The playlist window shows only the current Spotify track. It isn't your Spotify playlist.
- On the laptop screen, the player hides while you work in another window there. Look at the MSI (or press Super+Alt+H) to see it.
- The visualizer listens to the **default** speaker output when the app starts. If you
  switch outputs (e.g. to HDMI audio), restart the player.
- Shuffle tells Spotify (the button lights up when Spotify's shuffle is on, including if you change it in the Spotify app). Repeat still only changes the player's display.
- If the laptop screen isn't connected, the player stays wherever Hyprland puts it.
- Skins from the museum are made by fans. Some show other trademarks; that's their
  makers' doing.

## Undo
- Remove the player: delete the line `require("hypr.music")` from `hyprland.lua`
  (don't restore `hyprland.lua.bak-winamp`; it's older than the Battle.net rules) and
  delete `~/.config/hypr/music.lua`.
- Turn auto-hide off for good: press Super+Alt+H once (saved in settings).
- Logs: `~/.cache/winamp-mini/winamp-mini.log`. Settings: `~/.config/winamp-mini/settings.json`.

## Music browser (search Spotify and queue songs) — added Oct 19, 2026
**Use it:** click the scrolling track title on the player. A skinned "Winamp Music
Browser" window opens in the middle of the screen you're using. (From a terminal:
`~/apps/winamp-mini/bin/winamp-mini --browser`.)
- Type an artist, album or song and press Enter. Artists come first, then albums, then tracks.
- Click an artist (or its ▶) to see their albums; click an album to see its tracks.
  `< Back` or the breadcrumb links (`Search > Daft Punk > Discovery`) take you back.
- Tick boxes at any level. Ticking an album means all its tracks; ticking an artist
  means all their albums. `All` ticks everything on screen, `Clear` unticks.
- **Add to queue** adds every ticked track to Spotify's queue, in the order you ticked.
  **Play now** replaces what's playing with your ticked tracks. Double-click a track to play it right away.
- Keyboard: Down arrow enters the list, Up/Down move, Space ticks, Enter/Right opens,
  Left/Backspace goes back, Esc closes.

**How it works**
1. `src/renderer.js` watches for a click (not a drag) on Webamp's `#marquee` (the
   track title) and asks the main process to open the window. It also sends the skin's
   playlist colors and font (from the skin's `pledit.txt`) so the browser matches.
2. `src/browser.html` + `src/browser.js` are the window; `src/preload-browser.js` is its
   bridge to the main process. It can only ask for search/browse/queue, nothing else.
3. `src/spotify-web.js` talks to Spotify's **Web API** over the internet (the player
   itself still uses D-Bus/MPRIS). It uses two kinds of keys:
   - **App token** (your Client ID + secret, "client credentials"). Enough for search,
     an artist's albums and an album's tracks. No login.
   - **User token** for your playback (queue / play). You get it by logging in once
     ("Authorization Code with PKCE"): the app opens Spotify's login page in your browser,
     you click Agree, and Spotify sends you back to `http://127.0.0.1:8888/callback`, where
     the app runs a tiny web server for up to 5 minutes. It swaps the code for a
     **refresh token**, saved in `~/.config/winamp-mini/spotify-user-token.json` (chmod 600).
     Each hour the app trades that refresh token for a fresh access token by itself.
4. Queue = `POST /v1/me/player/queue` once per track. Play now = `PUT /v1/me/player/play`
   with the track list. Both target your desktop Spotify, which the app finds via
   `GET /v1/me/player/devices` (prefers a "Computer" device named after this PC).
5. Hyprland rule in `~/.config/hypr/music.lua` (section 5): float, center, 640×520.

**Good to know**
- Spotify limits new apps: search and artist-albums return at most 10 per page (the app
  pages through), and "similar artists" is gone (maybe add later with Last.fm).
- Queue/play need Premium and the Spotify app open (press Play on Winamp to start it).
- Log out: delete `~/.config/winamp-mini/spotify-user-token.json`.
- The old fzf popup scripts (`bin/spotify-search`, `bin/spotify-search-pick`) were removed.
  `bin/spotify-search-api` is still there for terminal searches: `bin/spotify-search-api daft punk`.
- Backups of everything edited: `*.bak-browser` (src/main.js, preload.js, renderer.js,
  index.html, HOW-IT-WORKS.md, ~/.config/hypr/music.lua).

## Your playlists, Liked Songs, and saving picks (added Oct 19, 2026, evening)
**One-time step:** click the green **Re-login to see your playlists** button (it shows
until you do). It reuses the same login, just asking Spotify for more permissions
("scopes"): read your private/collaborative playlists and Liked Songs, and change your
playlists and Liked Songs. The app knows you need it by comparing the `scope` saved in
`~/.config/winamp-mini/spotify-user-token.json` with the list in `src/spotify-web.js`.

- **My Playlists** button (next to Search): shows **Liked Songs** first, then your
  playlists. Click one to see its tracks (`My Playlists > Road Trip`). Tick a playlist to
  mean all its tracks. **Play now** on a single ticked playlist plays the playlist itself
  (Spotify `context_uri`), so shuffle/next work like in the Spotify app.
- **Add to playlist**: the queue is wiped when you switch devices (like the car), so use
  this to keep picks. A small picker lists playlists you own (or collaborate on), plus a
  **New playlist...** box ("Create + add" makes a private playlist). Tracks are added 100 at a time.
- **♥ Like**: saves ticked tracks to Liked Songs.
- Spotify-made mixes (Discover Weekly, Daily Mix, editorial playlists) can't be opened by
  new apps since Nov 2024. You'll get a friendly message; play those from the Spotify app.

API calls used: `GET /v1/me/playlists`, `GET /v1/me/tracks`, `GET /v1/playlists/{id}/items`
(falls back to `/tracks`), `POST /v1/me/playlists`, `POST /v1/playlists/{id}/items`
(falls back to `/tracks`), `PUT /v1/me/library` (falls back to `PUT /v1/me/tracks`).
Backups of this round: `*.bak-playlists`.

## Similar artists (added Oct 19, 2026, night)
- **Search:** under the top artist you get "Similar to <artist>" (up to 5).
- **Artist page:** below the albums, "Similar to <artist>" (up to 12). Click one to see
  their albums (with their own Similar section); tick one to mean all their albums.
- How: Last.fm's `artist.getsimilar` (key in `~/.config/winamp-mini/lastfm.json`, chmod 600)
  gives names; each name is looked up on Spotify (exact name match first, else the top hit).
  Results are remembered while the app runs. They load *after* the main results, so they
  never slow them down; if Last.fm is down the section just doesn't appear.
- Also fixed: playlist cover pictures (from `mosaic.scdn.co`) were blocked; now allowed.
Backups: `*.bak-similar`.

## Managing playlists (added Oct 19, 2026, late)
On **My Playlists** a toolbar appears:
- **New playlist**: name, optional description, and a Public box (unticked = private).
- **Edit**: tick one of *your* playlists → rename it / change description / public.
- **Delete**: tick one or more of your playlists → a confirm box lists them. Spotify has
  no true delete; this "unfollows" (`DELETE /v1/playlists/{id}/followers`), which removes it
  from your library. Recover it at **spotify.com/account/recover-playlists**.
Inside a playlist you own:
- **Remove from playlist**: removes ticked tracks (`DELETE /v1/playlists/{id}/items`,
  falls back to `/tracks`). Note: if a song is in the playlist twice, both copies go.
- **▲ Move up / ▼ Move down**: tick one track and nudge it (`PUT /v1/playlists/{id}/items`
  with `range_start` / `insert_before`).
Playlists you don't own show none of these buttons (you can still queue/play/copy from them).

Testing: `test/smoke.js` loads the browser window invisibly with fake Spotify data and
clicks through these buttons: `node_modules/electron/dist/electron test/smoke.js --ozone-platform=headless`.
Backups: `*.bak-manage`.

## Auto-hide now waits for a CLICK (added Oct 19, 2026, late)
Problem: Hyprland focuses whatever window is under the mouse (`follow_mouse = 1`), so
just moving the mouse across the laptop screen hid the player.
Now the player hides only when you **click** (left/right/middle, or a touchpad tap) on a
window on the laptop screen that isn't the player. Hovering never hides it. Looking at
the MSI still brings it back (and resets the "clicked" flag).

How: `src/clicks.js` reads raw mouse events from `/dev/input/event*` (the kernel's
"evdev" interface). Each event is a 24-byte record (time, type, code, value);
`BTN_LEFT` = code 0x110. One small worker thread per mouse does the reading; every 5 s it
rescans, so the Bluetooth Orochi is picked up again after it reconnects. On a click it asks
`hyprctl cursorpos` where the pointer is.

**Permission:** normal users can't read input devices. A udev rule
(`system/70-winamp-mini-mouse.rules`, installed to `/etc/udev/rules.d/`) gives *the person
logged in at the screen* access to **mice and touchpads only, never keyboards** (`uaccess`).
Until it's installed the player simply never auto-hides (logged once as `clicks: ...`).
Undo: `sudo rm /etc/udev/rules.d/70-winamp-mini-mouse.rules && sudo udevadm control --reload`
then reboot.

Tests: `node test/clicks.test.js` (event parser with fake bytes + hide/show decisions with a fake Hyprland).
Backups: `*.bak-click`.

## Visualizer picker (added Nov 28, 2026)

Classic Winamp let you pick a visualizer plugin and, for Milkdrop, browse or lock a
preset instead of leaving it on shuffle. The mini player already had Milkdrop, but it
only loaded the 100 "base" Butterchurn presets and cycled them at random every 15
seconds. This change adds a real picker.

### What you can do
| What | How |
|---|---|
| Open the picker | Press **L** while the player is focused, or **right-click the Milkdrop window** and choose **Preset Picker...** |
| Close the picker | Esc, the ×, or L again |
| Choose a Milkdrop preset | Click a name in the list (search, pack, and author filters are at the top). Star one with ★ to favorite it |
| Lock the current preset | "Locked" in the picker, **Lock current**, or **Scroll Lock**. Auto-cycling stops; [ and ] still step manually |
| Cycle only favorites | Star some presets, then choose **Cycle favorites** |
| Random from the full library | **Random all**, plus the seconds box (default 15) |
| Previous / next preset | **[** and **]** in the player or the picker. In the Milkdrop window, Space / H / Backspace still work too (and stay inside favorites if that's the mode) |
| Classic-style visualizers | Type: **Spectrum** (bars), **Oscilloscope** (waveform), or **Fire**. These are simple canvases drawn over the Milkdrop window — not original Winamp plug-ins, which Webamp cannot load. Switch Type back to Milkdrop for the preset library |
| Little spectrum in the main player | Unchanged: click the small visualizer in the title display to cycle bars / oscilloscope / off, just like classic Winamp |

Choices (type, mode, interval, last preset, stars) are saved in
`~/.config/winamp-mini/settings.json` under `"viz"` and come back after a restart.

The library is the four Butterchurn packs that already sat in
`node_modules/butterchurn-presets` but were not all loaded: Base, Extra, Extra 2, and
Milkdrop 1 — **395 unique presets** (duplicates across packs are shown once).

### What was changed
- New files: `src/viz-control.js` (player-side logic), `src/viz-picker.html`,
  `src/viz-picker.js`, `src/preload-viz.js`.
- `src/renderer.js` loads all four preset packs and starts the picker controller.
- `src/main.js` / `src/preload.js` open the picker as its own window (like the skin
  and music browsers).
- `src/index.html` styles the Milkdrop right-click menu.
- `~/.config/hypr/music.lua` got one extra window rule so the picker floats and
  centers, the same way the Skin Museum does. Autostart, pinning, and the player's
  own rule were not changed.
- This page (`HOW-IT-WORKS.md`) got this section and a row in the Everyday use table.

### Commands that were run (and why)
- Looked at the running app, its desktop file, and `~/apps/winamp-mini/src` to find
  the source. `ps` showed the player already running as Electron with class
  `winamp-mini`.
- Read `renderer.js` and confirmed Milkdrop was wired with only
  `butterchurnPresets.getPresets()` (the base pack) and Webamp's default random
  15-second cycler.
- Counted the other packs with a small `node` script: 100 + 146 + 122 + 87 names,
  395 unique after dropping duplicates.
- Timestamped backups of every file that was edited, then `npm run build` (esbuild
  bundles the page, including the extra preset packs).
- Restarted with the existing `bin/winamp-mini` launcher and opened the picker to
  confirm it runs. `grim` took a screenshot.

### Undo
Backups live in `~/apps/winamp-mini/backup-viz-picker-20261128/`. To go back:

```bash
cd ~/apps/winamp-mini
STAMP=20261128
cp backup-viz-picker-$STAMP/renderer.js src/renderer.js
cp backup-viz-picker-$STAMP/main.js src/main.js
cp backup-viz-picker-$STAMP/preload.js src/preload.js
cp backup-viz-picker-$STAMP/index.html src/index.html
cp backup-viz-picker-$STAMP/HOW-IT-WORKS.md HOW-IT-WORKS.md
cp backup-viz-picker-$STAMP/music.lua ~/.config/hypr/music.lua
# optional: rm src/viz-control.js src/viz-picker.html src/viz-picker.js src/preload-viz.js
npm run build
# then close the player and start it again from Super+Space or Super+Alt+M
hyprctl reload
```

You can also leave the new files in place; without the hooked `renderer.js` they
are unused. The `"viz"` key in `settings.json` is harmless if left behind.

## Classic Winamp visualizers (updated Nov 28, 2026, later)

The first Spectrum / Oscilloscope / Fire canvases were homemade and felt too busy.
The *behavior* now comes from Webamp's own painter — the same code that draws
the little visualizer in the main player, a port of Nullsoft's vis_classic
(and the WACUP FFTNullsoft FFT). Falloff, peaks, styles, and the FFT are unchanged.

By default it draws that state at **full window resolution**: smooth bars with a
vertical **viscolor.txt** gradient, thin peak caps, and a smooth oscilloscope —
the way the classic vis felt in a larger window, not a blown-up 76×16. Thick
mode is 19 wider bars with small gaps; thin mode is 75 bars. A **Pixel (original
size)** toggle in the picker (off by default) switches back to 76×16
nearest-neighbor scaling, like Nullsoft Tiny Fullscreen (vis_nsfs).

The oscilloscope is calmed by default: temporal smoothing between frames, a
light low-pass, fewer points, slightly lower amplitude, and a ~30 fps cap. A
**Scope smoothing** slider (0 = raw, 10 = very calm, default 7) controls that.
Dots / Lines / Solid still apply. Spectrum has a **Sensitivity** slider
(0.5×–4×, default 1.8×) that scales bar and peak height only (not volume), with
soft clipping at the top, plus an optional **Auto-gain** toggle (off by default)
that normalizes to recent loudness.

Analyzer and peak falloff are continuous sliders, time-based (so a 165 Hz
display does not dump the bars several times faster than Winamp). The slowest
end is gentler than Winamp's Slowest: a full-height bar drifts down in about
**2 seconds**. Winamp's Slowest / Slow / Normal / Fast / Fastest are tick marks
on the same scale. The default is **1.6 s** — between old Slowest (~1.33 s) and
the new floor. If Slowest was already selected, it is moved to that 1.6 s
default. Falloff is applied after sensitivity, so raising gain does not make
bars drop faster. Peaks hold briefly, then fall slowly.

The picker lists **10 popular Milkdrop presets** by default (random and cycle
use only those 10). A quiet **Show all** toggle reveals the full library;
preset files stay installed so this is reversible. A small, low-contrast
**Right-click for settings** hint appears on the visualizer window briefly when
it opens and again on hover, then fades out.

Options in the picker match Winamp's Visualization dialog:

| Winamp | Here | Default |
|---|---|---|
| Analyzer style Normal / Fire / Line | Style | Normal |
| Bandwidth Thick / Thin | Bars | Thick |
| Peaks on/off | Peaks | On |
| Analyzer falloff Slowest … Fastest | Analyzer falloff slider (Winamp marks plus a slower end, ~2 s from full) | 1.6 s (between Winamp Slowest and the new floor) |
| Peak falloff Slowest … Fastest | Peak falloff slider (short hold, then a slow drift) | 1.6 s |
| Oscilloscope Dots / Lines / Solid | Oscilloscope style | Lines |
| (no equivalent) | Scope smoothing 0–10 | 7 |
| (no equivalent) | Sensitivity 0.5×–4× | 1.8× |
| (no equivalent) | Auto-gain | Off |
| (no equivalent; optional retro scale) | Pixel (original size) | Off |

Fire is no longer a separate type; it is the analyzer's Fire style, as in Winamp.
The leftover homemade fire canvas was removed. Geiss is not included yet.

Milkdrop's default cycle is now **30 seconds**. If the interval was still the old
shipped default of 15, it was moved to 30. A value you had already changed is kept.

The 10 popular Milkdrop presets:

1. Flexi, martin + geiss - dedicated to the sherwin maxawow
2. _Geiss - Desert Rose 2
3. Geiss - Brain Zoom 4
4. Aderrasi - Airhandler (Last Breath - Calm)
5. cope - soar (v2.0)
6. Flexi - mindblob [shiny mix]
7. Unchained - Unified Drag 2
8. Geiss + Flexi + Martin - disconnected
9. _Geiss - Artifact 01
10. Geiss - Reaction Diffusion 3

Backups for slower falloff, the curated 10, and the right-click hint:
`~/apps/winamp-mini/backup-falloff-popular-20261128/` (see `RESTORE.txt` there).
Earlier backups are still in `backup-classic-calm-20261128/`,
`backup-classic-hd-20261128/`, `backup-classic-vis-20261128/`, and
`backup-viz-picker-20261128/`.
