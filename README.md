# NASBerry

A lightweight, touch-friendly web dashboard that turns a **Raspberry Pi** (designed around the **SunFounder Pironman 5** case) into a self-hosted **NAS File Explorer, Media Gallery, Multi-Source Audio Hub with PipeWire DSP Equalizer, Bluetooth Manager, Torrent Station, and Hardware Monitor** — installable as a Progressive Web App (PWA) on desktop, iOS, and Android.

---

## Table of Contents

1. [Hardware Requirements & Target Setup](#hardware-requirements--target-setup)
2. [Application Architecture & Features](#application-architecture--features)
   - [Header, Telemetry & Persistent Mini-Player](#1-header-telemetry--persistent-mini-player)
   - [File Explorer & Built-in Viewers](#2-file-explorer--built-in-viewers)
   - [Media Gallery](#3-media-gallery)
   - [Music & Audio Hub](#4-music--audio-hub)
   - [Downloads (Transmission + SKTorrent)](#5-downloads-transmission--sktorrent)
   - [Settings Reference](#6-settings-reference)
3. [Raspberry Pi Setup Guide (Step-by-Step)](#raspberry-pi-setup-guide-step-by-step)
   - [1. Operating System & Node.js](#step-1-operating-system--nodejs)
   - [2. Install System Packages](#step-2-install-system-packages)
   - [3. Install Latest yt-dlp & JS Runtime (Recommended)](#step-3-install-latest-yt-dlp--js-runtime-recommended)
   - [4. Configure PipeWire, Headless Audio & Bluetooth Permissions](#step-4-configure-pipewire-headless-audio--bluetooth-permissions)
   - [5. Configure MPD (Music Player Daemon)](#step-5-configure-mpd-music-player-daemon)
   - [6. Configure Transmission & SKTorrent](#step-6-configure-transmission--sktorrent)
   - [7. Optional: Spotify Connect (`spotifyd` + `playerctl`)](#step-7-optional-spotify-connect-spotifyd--playerctl)
   - [8. Optional: SunFounder Pironman 5 Case Controls](#step-8-optional-sunfounder-pironman-5-case-controls)
4. [Installing & Running NASBerry](#installing--running-nasberry)
   - [Clone, Build & Environment Variables](#clone-build--environment-variables)
   - [Auto-Start with systemd (Recommended User Service)](#auto-start-with-systemd-recommended-user-service)
   - [External Auto-Update Script (`../update.sh`)](#external-auto-update-script-updatesh)
   - [Installing as a Mobile / Desktop PWA](#installing-as-a-mobile--desktop-pwa)
5. [Data Persistence, Security & Privacy](#data-persistence-security--privacy)
6. [Troubleshooting](#troubleshooting)
7. [Tech Stack & License](#tech-stack--license)

---

## Hardware Requirements & Target Setup

NASBerry was designed and tuned for a low-power home server running **Raspberry Pi OS (64-bit, Bookworm or newer)** with PipeWire audio:

| Component | Recommended | Notes |
| --- | --- | --- |
| **Board** | Raspberry Pi 5 (4 GB / 8 GB) | Also works on Raspberry Pi 4B (64-bit OS). |
| **Case *(optional)*** | **SunFounder Pironman 5** | Native control panel for RGB LEDs, cooling fan, and OLED telemetry via `pironman5` CLI. Works fine without it — Pironman controls gracefully fall back if not installed. |
| **Storage** | NVMe M.2 SSD or USB 3.0 Drive | OS on microSD/NVMe; media/NAS share mounted e.g. at `/mnt/nas` or `~/share`. |
| **Audio** | Bluetooth speaker / headphones, USB DAC, or HDMI | Uses **PipeWire** + **WirePlumber** (`wpctl`, `pw-dump`, `pw-cli`) and **BlueZ** (`bluetoothctl`). |
| **Network** | Gigabit Ethernet or 5 GHz Wi-Fi | mDNS (`avahi-daemon`) lets you access the UI via `http://nasberry.local:3000`. |

---

## Application Architecture & Features

NASBerry is a full-stack **React + Vite** single-page app served by an **Express + WebSocket** Node.js backend (`server.ts`) on a single port (default `3000`).

### 1. Header, Telemetry & Persistent Mini-Player

- **Top Status Bar:** Shows real-time **CPU %**, **RAM %**, **SoC temperature (°C)**, **NAS disk usage bar** (`used / total` capacity — tappable on mobile to toggle `%`), and **Torrent transfer indicators** (active download ↓ / upload ↑ arrows that jump straight to Downloads).
- **Persistent Mini-Player:** Docked as a bottom bar on mobile and a floating widget in the bottom-right corner on desktop across all views (hidden automatically inside the full Music Player view).
  - Displays current track title, active source (Local Music / YouTube / Spotify / Noise), and active Bluetooth speaker name + battery percentage.
  - Provides instant Play/Pause and a quick-jump button back to the active player tab.
  - Automatically expires and hides idle paused players after a configurable timeout (**15 minutes** by default, or **5 / 30 / 60 min** / never), or can be dismissed immediately / disabled completely in **Settings → Player & Audio**.

### 2. File Explorer & Built-in Viewers

- Browse your configured NAS root directory with virtualized lists/grids for smooth mobile scrolling even in huge folders.
- **File Actions:** Upload files, download single files or multi-selected **ZIP archives** (`archiver`, fast compression level 1), create folders, rename, copy, move, and delete.
- **Quick Shortcuts:** Launch a **Media Slideshow** directly from any folder containing photos/videos, or add audio files/folders directly to the **Music Player Queue**.
- **Built-in Previewer (`FileViewer`):**
  - Images (`jpg`, `png`, `webp`, `gif`, `svg`, etc.) and HTML5 audio/video streaming with byte-range seeking (`HTTP 206`).
  - **PDF documents** (inline embed on desktop, touch-friendly fallback on mobile browsers).
  - **Plain text & source code** (`txt`, `md`, `json`, `ts`, `py`, `sh`, `conf`, etc.).
  - **Word & Spreadsheets:** Client-side sanitized previews for `.docx` (via **Mammoth**) and `.xlsx` / `.xls` / `.ods` / `.csv` (via **SheetJS**).

### 3. Media Gallery

- Recursively scans your configured **Gallery Path** and indexes media files by **EXIF capture date** (or file `mtime` fallback) into a local **SQLite WAL database** (`.cache/metadata.db`) to minimize SD card wear and speed up repeat visits.
- Generates cached JPEG thumbnails via **Sharp** (images) and **FFmpeg** (video frames) under `.cache/thumbnails/` with automatic background pruning of entries older than 60 days.
- **Month/Year timeline grouping**, full-screen **Lightbox** with swipe/keyboard navigation, **EXIF metadata inspector** (camera, lens, ISO, aperture, shutter, resolution), and configurable **Slideshow mode**.

### 4. Music & Audio Hub

Four integrated audio backends share unified **WirePlumber (`wpctl`) volume control** and automatically pause each other when starting playback:

- **Local Music Player (`mpd` + `mpc`):**
  - Browse your music collection by **Artist → Album → Track** or **Folder hierarchy**, trigger an MPD database rescan, and enqueue single tracks or whole folders (*Play Now* vs. *Add to Queue*).
  - Extracted embedded album artwork (`music-metadata`) with cached playback controls: Shuffle, Repeat, Consume, quick jump buttons (`-60s`, `-30s`, `-15s`, `+15s`, `+30s`, `+60s`), interactive **hold-and-drag seek tooltip**, clickable timestamps (jump to exact `mm:ss` or toggle remaining time), and **automatic resume memory** for long local tracks & audiobooks (default **≥ 10 minutes**, configurable `5–30 min` or disabled in **Settings → Player & Audio**).
- **YouTube Audio (`yt-dlp` + `mpv`):**
  - Search YouTube directly without browser ads, organize favorites into browser-tab-style playlists (`~/.nasberry/youtube_library.json` & `~/.nasberry/youtube_playlists.json`) with multi-playlist membership checkmarks, custom tab colors/emojis, drag-and-drop/arrow reordering, in-playlist filter, Shuffle Play, whole-playlist enqueue/play-all, configurable auto-save popup timeout, and import from YouTube playlist URLs or pasted/`.txt` lists of video links; build a queue and stream audio-only via `mpv` over IPC socket (`/tmp/mpvsocket`).
  - **No-cookies-first adaptive extraction:** Public tracks start immediately without cookies (preventing unnecessary delays and token rotation), dynamically ranking strategies by real playback success (`~/.nasberry/youtube_strategy_stats.json`), validating pre-fetched streams (`HTTP 403` cooldown protection), preferring Node.js as the fastest JS runtime on Node 20+ with automatic Deno fallback, and caching recently verified stream URLs for 10 minutes for instant replays.
  - **Next-track pre-resolution:** Automatically resolves and probes the stream URL of the next queued video ~28 seconds before the current track finishes for near-instant transitions.
  - **Resume memory:** Remembers watch/listen position (`~/.nasberry/youtube_progress.json`) and offers a resume prompt.
  - **Age-restricted (18+) playback & alerts:** Detects age-restriction prompts immediately and switches directly to cookie strategies; favorites remember their `18+` status and last working strategy so repeat playback starts on the right client right away, and expired/missing cookies trigger a direct prompt linking to **Settings → Player & Audio**.
  - **Hardware buttons:** Registers an **MPRIS2 D-Bus service** (`org.mpris.MediaPlayer2.nasberry_youtube`) + listens to AVRCP `/dev/input/event*` media keys so Play/Pause/Next/Previous buttons on Bluetooth speakers control YouTube natively.
- **Spotify Connect (`spotifyd` + `playerctl`):**
  - Displays live track metadata, album cover, playback position, shuffle/loop status, and full transport controls for `spotifyd` via `playerctl`.
- **Ambient Noise Generator (`ffplay` + PipeWire):**
  - Synthesizes continuous **White**, **Pink**, and **Brown** noise locally using FFmpeg's `anoisesrc` filter, with optional **ocean-wave amplitude modulation** (configurable period and depth) and a **fade-out sleep timer**.

### 5. Downloads (`Transmission` + `SKTorrent`)

- Monitors active, paused, seeding, and completed torrents via **`transmission-daemon` JSON-RPC** (`http://localhost:9091/transmission/rpc`).
- **Built-in Search Integration:**
  > **Important:** Built-in tracker search and one-click `.torrent` queuing currently supports **only [SKTorrent](https://sktorrent.eu)** (`sktorrent.eu`) and requires your own SKTorrent user account. Active Transmission monitoring, speed tracking, pause/resume, and removal work for *any* torrent already added to Transmission (e.g., via Transmission Remote or another client).
- When sending a release from SKTorrent search to Transmission, you choose its destination category (**Movies**, **Series**, **Music**, or **Other**), mapped to the directory paths configured in Settings.

### 6. Settings Reference

Settings are organized into 8 categories:

1. **General:** Interface language (**English** / **Čeština**), Dark/Light theme, and Core Library Paths (Files root, Photo Gallery, and Music folders).
2. **Media & Gallery:** Slideshow interval (seconds) & transition effect (`none`, `fade`, `slide`, `zoom`), Thumbnail cache clear button, and comma-separated extensions recognized for Images, Videos, Audio, Text/Code, Documents (`.docx`), and Spreadsheets (`.xlsx`, `.ods`, etc.).
3. **Player & Audio:** Floating/pinned Mini-Player toggle & paused auto-hide timeout (`5/15/30/60 min` or never), Disappearing Queue toggle (removes finished tracks from the Music Player queue), configurable Music Player resume memory threshold (`0/5/10/15/30 min`), configurable YouTube favorite auto-save timeout (`off` or `2–10 s`), Noise wave modulation period & amplitude, YouTube `cookies.txt` upload/test tool, separate **YouTube Playback Memory** and **Music Player Memory** counters/clear actions, and the **10-Band PipeWire DSP Equalizer** (29 Hz – 16 kHz, interactive frequency curve, presets, and live gain updates via `pw-cli`).
4. **Bluetooth:** Scan nearby devices, pair, connect, disconnect, rename device aliases (`bluetoothctl`), select default PipeWire sink, configure **per-device EQ preset + default safe volume profiles** (auto-applied on reconnect), and configure Bluetooth Auto-Sleep idle timeout.
5. **Downloads:** SKTorrent username & password (encrypted with AES-256-CBC), Transmission RPC URL, and download directories for Movies / Series / Music / Other.
6. **Pironman 5:** RGB LED enable toggle, hex color picker, animation style, brightness, speed; GPIO cooling fan mode & fan LED behavior; OLED enable toggle, sleep timeout, monitored disk, monitored network interface; `pironman5.service` restart and guarded Raspberry Pi Reboot / Shut Down actions.
7. **System & Updates:** Update script path, System telemetry refresh interval (seconds), **Run System Update** button (`../update.sh` in a detached systemd/background scope), **Last Update Log** viewer (`~/.nasberry/update.log`), current version, build timestamp, and changelog.
8. **Debug Log:** Live client/backend activity log with one-click copy and clear controls.

---

## Raspberry Pi Setup Guide (Step-by-Step)

### Step 1: Operating System & Node.js

Start with **Raspberry Pi OS (64-bit, Debian Bookworm or Trixie)** and update the system:

```bash
sudo apt update && sudo apt full-upgrade -y
```

Install **Node.js v22 LTS** (recommended because `"start": "node server.ts"` uses Node.js native TypeScript type-stripping introduced in Node v22.6+):

```bash
# Option A: Using NodeSource for Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git build-essential python3 sqlite3
node -v   # Should be v22.6.0 or higher
```

*(If you run Node.js 20.x instead of 22.6+, launch production mode with `npx tsx server.ts` instead of `node server.ts`.)*

---

### Step 2: Install System Packages

Install the audio, media, Bluetooth, and torrent backend tools used by NASBerry:

```bash
sudo apt install -y \
  mpd mpc \
  mpv ffmpeg \
  pipewire wireplumber pipewire-pulse \
  bluez bluez-tools \
  transmission-daemon
```

Optional packages:
- **Spotify Connect & MPRIS control:**
  ```bash
  sudo apt install -y playerctl
  # Install spotifyd via apt (if available on your distro release) or GitHub binary release
  ```
- **SunFounder Pironman 5 Case:** Follow [Step 8](#step-8-optional-sunfounder-pironman-5-case-controls).

---

### Step 3: Install Latest `yt-dlp` & JS Runtime (Recommended)

Debian's `apt` version of `yt-dlp` quickly becomes outdated when YouTube updates player challenges. NASBerry automatically prioritizes newer binaries in `~/.local/bin/yt-dlp` and `/usr/local/bin/yt-dlp` over `/usr/bin/yt-dlp`:

```bash
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp
yt-dlp --version
```

YouTube's newer EJS challenges may also require a JavaScript runtime (`deno` or `node`) — NASBerry auto-detects **Deno** (`~/.deno/bin/deno` or in `PATH`) or falls back to **Node.js**. To install Deno (optional, fastest `yt-dlp` compatibility):

```bash
curl -fsSL https://deno.land/install.sh | sh
```

---

### Step 4: Configure PipeWire, Headless Audio & Bluetooth Permissions

1. **Enable headless user lingering** so PipeWire, WirePlumber, `spotifyd`, and NASBerry keep running even when no desktop monitor or SSH session is open:
   ```bash
   sudo loginctl enable-linger $USER
   ```

2. **Verify PipeWire user services are active:**
   ```bash
   systemctl --user enable --now pipewire pipewire-pulse wireplumber
   wpctl status
   ```
   *(If you previously used PulseAudio, Raspberry Pi OS Bookworm+ uses PipeWire by default. Ensure `pulseaudio.service` is disabled if present so it doesn't fight PipeWire for Bluetooth A2DP.)*

3. **Grant Bluetooth & hardware media-button permissions:**
   ```bash
   sudo usermod -aG bluetooth,input $USER
   ```
   - `bluetooth` allows managing adapters/devices via `bluetoothctl`.
   - `input` allows NASBerry to read `/dev/input/event*` AVRCP keys from Bluetooth speakers (Play/Pause/Next/Prev hardware buttons).

4. **Enable BlueZ `mpris-proxy` (for Bluetooth speaker hardware buttons with YouTube / Spotify):**
   ```bash
   mkdir -p ~/.config/systemd/user
   cat << 'EOF' > ~/.config/systemd/user/mpris-proxy.service
   [Unit]
   Description=Bluetooth MPRIS Proxy
   After=bluetooth.target dbus.service

   [Service]
   ExecStart=/usr/bin/mpris-proxy
   Restart=on-failure

   [Install]
   WantedBy=default.target
   EOF

   systemctl --user daemon-reload
   systemctl --user enable --now mpris-proxy.service
   ```
   Log out and back in (or reboot) once so group memberships take effect.

> **10-Band PipeWire Equalizer:** No manual PipeWire configuration is required! When you toggle the equalizer in **Settings → Player & Audio**, NASBerry automatically writes `~/.nasberry/pipewire-eq.conf`, launches `pipewire -c ~/.nasberry/pipewire-eq.conf`, sets `NASBerry Equalizer` as the default sink via `wpctl`, moves active streams, and updates band gains live via `pw-cli`.

---

### Step 5: Configure MPD (Music Player Daemon)

Configure `/etc/mpd.conf` so MPD reads the exact same folder you configure as your **Music Path** in NASBerry and outputs through **PipeWire**:

1. Edit MPD config:
   ```bash
   sudo nano /etc/mpd.conf
   ```
2. Update `music_directory` (example: `/home/pi/share/Music` or `/mnt/nas/Music`) and set `audio_output` to PipeWire (or Pulse):
   ```conf
   music_directory    "/mnt/nas/Music"
   playlist_directory "/var/lib/mpd/playlists"
   db_file            "/var/lib/mpd/tag_cache"

   # Bind localhost so mpc / NASBerry can talk to MPD
   bind_to_address    "127.0.0.1"

   audio_output {
       type    "pipewire"
       name    "PipeWire Sound Server"
   }
   ```
   *(If MPD runs as system user `mpd` while PipeWire runs under your user account, either run MPD as a **user service** under your own Linux user — recommended! — or configure PipeWire TCP / `pulse` output to `127.0.0.1`.)*

   **Recommended: Run MPD as your own user service** so it shares the exact same PipeWire + Bluetooth session:
   ```bash
   sudo systemctl disable --now mpd mpd.socket
   mkdir -p ~/.config/mpd/playlists
   cat << 'EOF' > ~/.config/mpd/mpd.conf
   music_directory    "/home/YOUR_USER/share/Music"
   playlist_directory "~/.config/mpd/playlists"
   db_file            "~/.config/mpd/database"
   state_file         "~/.config/mpd/state"
   bind_to_address    "127.0.0.1"

   audio_output {
       type    "pipewire"
       name    "PipeWire Audio"
   }
   EOF
   systemctl --user enable --now mpd
   mpc status
   ```

---

### Step 6: Configure Transmission & SKTorrent

1. Stop Transmission before editing its config (otherwise it overwrites `settings.json` on exit):
   ```bash
   sudo systemctl stop transmission-daemon
   sudo nano /etc/transmission-daemon/settings.json
   ```

2. Ensure RPC is enabled on localhost:
   ```json
   "rpc-enabled": true,
   "rpc-port": 9091,
   "rpc-url": "/transmission/",
   "rpc-bind-address": "0.0.0.0",
   "rpc-whitelist-enabled": true,
   "rpc-whitelist": "127.0.0.1,192.168.*.*",
   "rpc-authentication-required": false,
   "download-dir": "/mnt/nas/Other",
   "umask": 2
   ```
   *(Tip: Check that user `debian-transmission` has write permissions to your Movies / Series / Music / Other folders, or configure Transmission's systemd override to run under your user / shared group.)*

3. Start Transmission again:
   ```bash
   sudo systemctl enable --now transmission-daemon
   ```

4. In NASBerry **Settings → Downloads**:
   - Leave **Transmission RPC URL** as `http://localhost:9091/transmission/rpc`.
   - Enter your **SKTorrent** (`sktorrent.eu`) username and password and set your destination folders.

---

### Step 7: Optional: Spotify Connect (`spotifyd` + `playerctl`)

To appear as a Spotify Connect speaker on your phone/desktop and control playback inside NASBerry's **Spotify** tab:

1. Install `spotifyd` (from Debian packages or [spotifyd releases](https://github.com/Spotifyd/spotifyd/releases) for `aarch64`) and `playerctl`.
2. Create `~/.config/spotifyd/spotifyd.conf`:
   ```toml
   [global]
   device_name = "NASBerry"
   backend = "pulseaudio"
   device_type = "speaker"
   bitrate = 320
   use_mpris = true
   dbus_type = "session"
   ```
   *(Because `pipewire-pulse` provides a PulseAudio compatibility socket, `backend = "pulseaudio"` routes Spotify directly through PipeWire and the NASBerry 10-band equalizer.)*
3. Enable as a user service:
   ```bash
   systemctl --user enable --now spotifyd
   playerctl -p spotifyd status
   ```

---

### Step 8: Optional: SunFounder Pironman 5 Case Controls

If you are using the **SunFounder Pironman 5** case:

1. Install the official `pironman5` software following SunFounder's guide:
   ```bash
   git clone -b base https://github.com/sunfounder/pironman5.git --depth 1
   cd pironman5 && sudo python3 install.py
   ```
2. Verify CLI works:
   ```bash
   sudo pironman5 -c
   ```
3. Allow your NASBerry user to run **only** the allowlisted Pironman/power commands without a password prompt by creating `/etc/sudoers.d/nasberry`:
   ```bash
   sudo visudo -f /etc/sudoers.d/nasberry
   ```
   Add (replace `YOUR_USER` with your Raspberry Pi username):
   ```sudoers
   YOUR_USER ALL=(ALL) NOPASSWD: /usr/local/bin/pironman5, /usr/bin/systemctl restart pironman5.service, /usr/sbin/reboot, /usr/sbin/poweroff
   ```
   *(Verify exact binary paths on your system with `which pironman5 systemctl reboot poweroff`.)*

---

## Installing & Running NASBerry

### Clone, Build & Environment Variables

1. **Clone the repository** into a folder alongside where your external update script will live (e.g. `~/apps/nasberry`):
   ```bash
   mkdir -p ~/apps && cd ~/apps
   git clone https://github.com/<your-username>/nasberry.git
   cd nasberry
   ```

2. **Install Node.js dependencies:**
   ```bash
   npm install
   ```

3. **Create `.env`:**
   ```bash
   cp .env.example .env
   ```
   Available variables in `.env`:
   - `PORT` — HTTP & WebSocket port (default: `3000`).
   - `ENCRYPTION_KEY` — Optional 32-char secret for encrypting saved tracker credentials. If left blank, NASBerry automatically generates a random key in `~/.nasberry/.secret.key` (`chmod 600`).
   - `APP_URL` — Optional URL where your Pi is accessed (e.g. `http://nasberry.local:3000`).

4. **Build the frontend & verify:**
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```
   Open `http://<raspberry-pi-ip>:3000` (or `http://nasberry.local:3000`) in your browser.

---

### Auto-Start with `systemd` (Recommended User Service)

Running NASBerry as a **systemd user service** ensures it shares the exact same `XDG_RUNTIME_DIR` (`/run/user/1000`), `DBUS_SESSION_BUS_ADDRESS`, PipeWire socket (`pipewire-0`), Bluetooth audio sinks, and `spotifyd`/`mpd` session as your user.

Create `~/.config/systemd/user/nasberry.service`:

```ini
[Unit]
Description=NASBerry Home NAS & Audio Server
After=network-online.target pipewire.service pipewire-pulse.service wireplumber.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/YOUR_USER/apps/nasberry
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=PATH=/home/YOUR_USER/.local/bin:/home/YOUR_USER/.deno/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node /home/YOUR_USER/apps/nasberry/server.ts
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

Enable and start it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now nasberry.service
journalctl --user -u nasberry.service -f
```

*(If you run a system-level `/etc/systemd/system/nasberry.service` instead, set `User=YOUR_USER` and ensure `XDG_RUNTIME_DIR=/run/user/1000` and `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus` are set in `Environment=`.)*

---

### External Auto-Update Script (`../update.sh`)

By default, **Settings → System → Update Script Path** is set to `../update.sh` (one directory level above the `nasberry` repo, e.g. `~/apps/update.sh`). Keeping the script outside the repo allows clean `git pull` updates without dirtying the working tree.

When triggered from the UI, NASBerry runs the script inside an isolated transient systemd unit (`systemd-run` / `systemd-run --user`, with `setsid` fallback) so restarting `nasberry.service` mid-script never kills the updater before it finishes.

Create `~/apps/update.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/nasberry" && pwd)"
cd "$APP_DIR"

echo "[$(date -Is)] Pulling latest changes..."
git pull --ff-only

echo "[$(date -Is)] Installing dependencies & building..."
npm ci
npm run build

echo "[$(date -Is)] Restarting nasberry user service..."
systemctl --user restart nasberry.service
echo "[$(date -Is)] Update complete."
```

Make it executable:

```bash
chmod +x ~/apps/update.sh
```

*(If you run NASBerry as a system service instead of a user service, replace `systemctl --user restart nasberry.service` with `sudo systemctl restart nasberry.service` and add `systemctl restart nasberry.service` to `/etc/sudoers.d/nasberry`.)*

---

### Installing as a Mobile / Desktop PWA

NASBerry ships with a full Web App Manifest, icons, and offline Workbox service worker:
- **iOS (Safari):** Open NASBerry URL → tap **Share** → **Add to Home Screen**.
- **Android (Chrome) / Desktop (Chrome/Edge):** Use the **Install App** button shown in the UI or browser address-bar install prompt.

*(Note: iOS Safari requires HTTPS for full Service Worker installation unless using local workarounds, while "Add to Home Screen" standalone full-screen mode works directly over LAN HTTP as well.)*

---

## Data Persistence, Security & Privacy

All runtime settings, keys, caches, and databases are excluded from Git via `.gitignore`:

| Location | Contents | Purpose |
| --- | --- | --- |
| `./config.json` | Paths, UI preferences, encrypted SKTorrent credentials | App configuration (never commit to Git) |
| `./.cache/metadata.db` | SQLite WAL EXIF & file scan cache | Fast gallery loading without SD wear |
| `./.cache/thumbnails/` | Sharp & FFmpeg JPEG thumbnails | Pruned automatically after 60 days |
| `~/.nasberry/.secret.key` | Auto-generated 256-bit AES key (`0600`) | Encrypts `skPassword` in `config.json` |
| `~/.nasberry/youtube_library.json` | Saved YouTube favorites (with `18+` & preferred strategy hints) | Survives repo wipes/updates |
| `~/.nasberry/youtube_playlists.json` | YouTube favorite playlist tabs & last-used folder | Auto-migrates existing favorites |
| `~/.nasberry/youtube_strategy_stats.json` | Dynamic YouTube extraction strategy scores & cooldowns | Adapts client order to real playback |
| `~/.nasberry/youtube_progress.json` | YouTube resume timestamps | Survives repo wipes/updates |
| `~/.nasberry/youtube_cookies.txt` | Optional incognito cookies for 18+ videos | Stored privately outside repo |
| `~/.nasberry/mpc_progress.json` | Long local audio (≥ 10 min) resume positions | Survives repo wipes/updates |
| `~/.nasberry/equalizer.json` & `pipewire-eq.conf` | 10-band EQ settings & generated PipeWire filter-chain | Active DSP configuration |
| `~/.nasberry/bt_profiles.json` | Per-Bluetooth MAC EQ preset + safe volume | Auto-applied when speakers connect |
| `~/.nasberry/update.log` | Last external `../update.sh` execution log | Viewable in Settings → System |

**Security protections built into `server.ts`:**
- Path traversal checks block reads/writes outside configured roots and explicitly deny access to `config.json` and `.secret.key`.
- Saved passwords are encrypted with AES-256-CBC and always returned masked (`••••••••`) by `/api/config`.
- System commands use `execFile` / `spawn` with strict argument arrays and allowlists (no shell interpolation).
- `.docx` and `.xlsx` HTML previews are sanitized client-side to strip `<script>`, `<iframe>`, and event handlers.

---

## Troubleshooting

- **Bluetooth speaker connects, but audio shows "Dummy Output" or no sound when SSH is closed:**
  Run `sudo loginctl enable-linger $USER` and make sure NASBerry runs as a **systemd user service** (or sets `XDG_RUNTIME_DIR=/run/user/1000`).
- **Bluetooth speaker Play/Pause hardware buttons don't control YouTube:**
  Verify your user is in the `input` group (`groups` should include `input`), `mpris-proxy.service` is running (`systemctl --user status mpris-proxy`), and check Settings → Log / Bluetooth events for AVRCP errors.
- **PipeWire Equalizer fails with `pipewire-0=missing`:**
  PipeWire isn't running or `XDG_RUNTIME_DIR` does not match the logged-in audio user. Check `ls -la /run/user/$(id -u)/pipewire-0`.
- **YouTube fails to play or age-restricted videos return 403 / Sign-in errors:**
  Update `/usr/local/bin/yt-dlp` (`sudo yt-dlp -U`), ensure `deno` or `node` is in `PATH`, and for 18+ videos export fresh cookies from an **incognito browser window** (then close the incognito tab immediately so YouTube doesn't rotate session tokens) and upload them in **Settings → Player & Audio**.
- **Music Library is empty or shows "MPD may not know this path yet":**
  Verify `music_directory` in MPD's `mpd.conf` matches **Settings → General → Music Folder**, then click the database refresh button in the Library view (`mpc update --wait`).
- **SKTorrent downloads fail to start:**
  Check that `transmission-daemon` is running on port `9091`, `rpc-whitelist` includes `127.0.0.1`, and the Transmission system user has write permissions to your Movies/Series/Music/Other directories.

---

## Tech Stack & License

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Motion, `@tanstack/react-virtual`, Mammoth, SheetJS (`xlsx`), `vite-plugin-pwa`.
- **Backend:** Node.js, Express 4, WebSockets (`ws`), `better-sqlite3`, Sharp, Archiver, Multer, Cheerio, Axios, `dbus-next`, `music-metadata`, `youtube-dl-exec`.
- **License:** [MIT](./LICENSE)
