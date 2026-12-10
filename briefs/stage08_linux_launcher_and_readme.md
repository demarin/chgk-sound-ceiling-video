# Wave 8 Brief — Linux Launcher (`start-linux.sh`), Linux Multi-Monitor Kiosk Support & Root `README.md` (`stage08-linux-launcher-and-readme`)

## Goal
1. Create an executable, production-grade Linux launcher (`start-linux.sh`, mode `0755`) analogous to `start-windows.bat`.
2. Extend `server.mjs` so Linux desktop sessions (`X11` / `XWayland` with `xrandr` and Chrome/Chromium) enjoy the exact same native multi-monitor detection and borderless `--app --kiosk` projector launch as Windows, while preserving 100% deterministic unit test pass rates across desktop Linux, Windows, and headless/Android environments.
3. Add a clear root `README.md` and harden `.gitignore` against Python bytecode (`__pycache__/`, `*.py[cod]`, `.projector-profile/`).

## Exact Changes Required

### 1. `start-linux.sh` (Mode `0755`, `chmod +x`, `#!/usr/bin/env bash`)
- `set -euo pipefail`
- Resolve repository root reliably even via symlinks or file-manager launch:
  `SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"` and `cd "$SCRIPT_DIR"`.
- Parse optional CLI arguments:
  - `--help` / `-h`: print concise Russian usage (`./start-linux.sh [--port 3000] [--host 0.0.0.0] [--no-browser]`) and exit `0`.
  - `--no-browser`: disable automatic browser launch (also respected if `CHGK_NO_BROWSER=1`).
  - `--port <PORT>` (default `${PORT:-3000}`) and `--host <HOST>` (default `${HOST:-0.0.0.0}`).
- Check `command -v node >/dev/null 2>&1` and verify Node.js major version `>= 18` via `node -p "process.versions.node.split('.')[0]"`; print a clear Russian error message and exit `1` if missing or `< 18`.
- Export `PORT` and `HOST`, print Russian startup info & OBS Browser Source reminder (`Control audio via OBS = ON`, `Shutdown source when not visible = OFF`).
- If browser launch is enabled AND (`[ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]`):
  - Spawn a background subshell that polls `http://127.0.0.1:${PORT}/api/network` using `node -e` (up to ~25 attempts x 200ms, zero `curl`/`wget` dependency!) and once reachable opens `http://localhost:${PORT}` using the first available executable among `google-chrome-stable`, `google-chrome`, `chromium`, `chromium-browser`, `brave-browser`, `microsoft-edge`, `xdg-open` (`>/dev/null 2>&1 &`).
- Execute `exec node server.mjs` so `SIGINT` / `SIGTERM` (`Ctrl+C`) goes directly to `node server.mjs` for clean shutdown without orphan processes.

### 2. `server.mjs` — Linux `xrandr` Display Detection & Chrome/Chromium Kiosk Support
- Export `parseLinuxXrandrDisplays(xrandrStdout)`:
  - Parses lines matching `/^(\S+)\s+connected\s+(?:(primary)\s+)?(\d+)x(\d+)([+-]\d+)([+-]\d+)\b/` from `xrandr --query` output.
  - Returns array of `{ id: name, label: `${name} (${width}\u00d7${height}${isPrimary ? ", Основной" : ", Внешний"})`, isPrimary, bounds: { x, y, width, height }, source: "linux-xrandr" }`.
- Add `findLinuxBrowserExecutable()`:
  - Returns `null` unless `process.platform === "linux"` and `Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)`.
  - Searches `process.env.PATH` directories for `google-chrome-stable`, `google-chrome`, `chromium`, `chromium-browser`, `brave-browser`, `microsoft-edge` using `fs.accessSync(candidate, fs.constants.X_OK)` and returns the first executable path found (or `null`).
- Add `detectLinuxDisplaysDefault()` calling `execFile("xrandr", ["--query"], { timeout: 2500 }, ...)` when `process.platform === "linux"` and `Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)`, resolving via `parseLinuxXrandrDisplays(stdout)` (never throwing on missing `xrandr`).
- Add unified `findNativeBrowserExecutable()` (`win32` -> `findWindowsBrowserExecutable()`, `linux` -> `findLinuxBrowserExecutable()`, else `null`) and support `allowNativeDetection = true` option in `createChgkServer({ ..., allowNativeDetection = true })` (when `allowNativeDetection === false` and no custom `displayDetector`/`kioskLauncher` is injected, skip OS display/browser probing and return `nativeKioskSupported: false, displays: []`).
- Use `findNativeBrowserExecutable()` and `detectLinuxDisplaysDefault()` in `detectDisplaysPayload()` and `handleProjectorLaunch()` so Linux desktop sessions get native borderless `--app --kiosk` projector launching just like Windows!

### 3. `.gitignore` & Root `README.md`
- Update `.gitignore` to add `__pycache__/`, `*.py[cod]`, and `.projector-profile/` (keep existing rules intact for this stage).
- Create root `README.md` in Russian documenting:
  - Architecture & key features (23 ChGK cues, click-free Web Audio fade-out/crossfade, dual-deck ceiling video crossfade with 24 FullHD procedural MP4s, hybrid multi-monitor kiosk projector, zero-software OBS Browser Source WebSocket/RAM audio bridge).
  - Quick launch on **Linux** (`./start-linux.sh`) and **Windows** (`start-windows.bat`).
  - Connecting ceiling projector & connecting OBS Studio on a second PC (`http://<LAN-IP>:3000/obs-audio.html`).
  - Customizing media (`media/manifest.json`, `media/audio/`, `media/video/`, `npm run generate:videos`) and running tests (`npm test`).

### 4. `tests/display-and-obs.test.mjs`
- Pass `allowNativeDetection: false` in the `"returns fallbackToBrowser: true on non-Windows hosts without custom launcher"` test's `createChgkServer(...)` call so that test stays 100% deterministic even when run on a desktop Linux/Windows machine that DOES have Chrome installed!
- Add tests verifying:
  1. `parseLinuxXrandrDisplays()` accurately parses multi-monitor `xrandr --query` output (`eDP-1 connected primary 1920x1080+0+0`, `HDMI-1 connected 1920x1080+1920+0`, disconnected ports skipped).
  2. `start-linux.sh` has executable mode (`0o111`), passes `bash -n start-linux.sh`, exits `0` on `./start-linux.sh --help`, and boots the live HTTP server cleanly with `./start-linux.sh --no-browser --port <ephemeral_or_free_port>` responding `200` on `/api/network` before shutting down cleanly on `SIGTERM`!
