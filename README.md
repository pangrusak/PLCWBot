# Capri

A Windows desktop assistant that opens installed apps, answers questions out loud, and can look at your screen.

Built with Electron and NVIDIA's hosted AI API (free developer tier at build.nvidia.com), so nothing heavy runs on the PC.

## What it does

- **Open apps by name or voice**: `Open Minecraft`, `Launch Spotify`, `Open VS Code`.
- **Ask anything**: `Explain what a black hole is` → shown in the app and spoken aloud.
- **Look at the screen**: press **Look at screen** (or just ask "What am I looking at?") and Capri captures the screen and answers a question about it with a vision model.
- Compact command popup with a global shortcut, tray icon, optional start with Windows.
- Speech input and spoken replies use the built-in Windows speech (SAPI) — no extra installs.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+O` | Show the compact launcher |
| `Ctrl+Shift+U` | Start voice input |
| `Enter` | Run what is in the input box |
| `Escape` | Hide the compact launcher |

## Using it (Windows)

1. Extract the `Capri-windows-x64.zip` folder anywhere (no installer needed).
2. Run `Capri.exe`. Because the build is unsigned, Windows SmartScreen may show "Windows protected your PC" → **More info → Run anyway**.
3. Optionally set your own NVIDIA API key in **Settings** (a working key is bundled for getting started; keys start with `nvapi-`, get one free at build.nvidia.com).
4. Type a command/question and press Enter, or press `Ctrl+Shift+U` and speak.

Closing the window hides Capri to the tray. Use the tray menu to quit.

Voice recognition needs the English (US) speech language pack in Windows Settings → Time & language → Language.

## Models

- Chat: `qwen/qwen4-35b-a3b`
- Screen vision: `nvidia/nemotron-3.5-super-vl-120b-a12b`

Both can be changed in `ai-defaults.json` (or the saved settings in the app's data folder) — only models served by `integrate.api.nvidia.com` work.

## Developing

Requires Node.js LTS and npm.

```powershell
cd orbit-desktop
npm install
npm start
```

First time, Electron's binary may need to download: `node node_modules/electron/install.js` if `npm start` complains it is missing.

### Packaging

On Windows, to build an NSIS installer:

```powershell
npm run dist
```

Cross-platform zip (what ships as `Capri-windows-x64.zip`):

```powershell
npm run pack:win-zip
```

`release/Capri-win32-x64/` then holds `Capri.exe` alongside its resources.

### How it works

```text
typed or spoken input
   │  "open …" / "launch …" / "start …"  → app catalog match (Get-StartApps) → launch
   │  anything else                       → NVIDIA chat (tools: open_app, look_at_screen)
   ▼
answer shown in the app (and spoken if enabled)
```

- `orbit-desktop/ai.js` — NVIDIA chat, screenshot capture, vision look, speech output, settings.
- `orbit-desktop/app-launcher.js` — Windows Start-menu app catalog, alias matching, launch, recents.
- `orbit-desktop/desktop-controls.js` — tray, global shortcuts, voice input, quick launcher.
- `orbit-desktop/renderer.js`, `index.html`, `style.css` — the window.
- `orbit-desktop/ai-defaults.json` — the bundled starting settings (git-ignored; contains the API key). `ai-defaults.example.json` is the placeholder copy.
- `orbit-desktop/app-config.json` — display name, tagline and colors.

Settings saved in the app (Windows `%APPDATA%\capri-desktop\capri-data\ai-settings.json`) override the defaults.

### Notes

- `orbit-data` and `ORBIT_APP_ID` / `ORBIT_LISTENING` are internal identifiers kept from the original code; they are not user-visible.
- The app never installs anything; an app not in the Start menu (portable apps) cannot be opened by name.
- The screen capture uses Electron's `desktopCapturer`, so the answer will include the Capri window itself if it is on screen.
