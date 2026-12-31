# Polestar Play

Polestar Play is a cloud app launcher with a Google Play style look. You can
search the Google Play Store, open an app page for any result (icon, developer,
rating, downloads, screenshots, description and app info), install apps to your
own library and launch them in a cloud session that streams to your browser.

It runs on Node.js and streams with WebRTC. When a direct WebRTC connection is
not possible, it falls back to a JPEG relay over the same WebSocket.

## Features

- **White Google Play style UI**: Play colors (`#01875f` green, white
  background), a pinned row, an Installed row, a top apps grid, search results
  and a full app detail page per app.
- **Play Store search**: `GET /polestar/v1/search?q=...` reads live results from
  the public Google Play Store pages. No API key is needed.
- **App pages**: `GET /polestar/v1/details?pkg=...` returns official icon,
  developer, rating, downloads, size/update info, screenshots and description.
- **Installs**: apps you install are saved in your browser library
  (`localStorage`) and shown in the Installed row. Open them from there or from
  their app page.
- **Pinned apps**: Android Emulator, Roblox, WhatsApp, Instagram, TikTok,
  Facebook, YouTube, Snapchat, X, Discord, Telegram, Chromium and Firefox.
  Social apps and Roblox use their official Play Store icons. Android Emulator
  uses the official Android robot logo.
- **OffiDocs desktop apps**: Chromium and Firefox run from OffiDocs cloud
  desktop sessions.
- **No session time limit**: sessions run until you exit. The timer counts up.
  Set `UPTOPLAY_MAX_SESSION_SECONDS` to add a cap.
- **Stream**: WebRTC video with a data channel for mouse, wheel and keyboard
  input, plus automatic relay fallback for hosts behind strict NAT or with UDP
  blocked.
- **Clean player pages**: the runner blocks ad networks and ad banners, removes
  ad frames and hides third-party branding from streamed pages. Android sessions
  never open an ad wrapper or redirect page.
- No demo apps and no quality selector.

## How it works

1. `play.js` handles the catalog:
   - scrapes Play Store search and app detail pages and caches the result in
     `play-cache.json` (git-ignored);
   - defines the pinned apps and the OffiDocs desktop apps;
   - fills pinned social app icons from the Play Store (official icons).
   `feeds.js` adds a public catalog of extra cloud apps (about 500 entries),
   read from public feed pages and cached in `feeds-cache.json`.
2. The launcher calls `POST /polestar/v1/createSession` with `app_id`
   (`ps:<package>`, `pin:<name>`, `web:chromium`, `web:firefox`, or a catalog
   id). The server starts a runner in headless Chromium:
   - a **sender browser** loads `/polestar/sender.html`, the WebRTC peer that
     owns the canvas and the video track;
   - a **web app** (Chromium, Firefox) loads its OffiDocs page; a **Play Store
     or pinned Android app** loads the clean local session page
     `/polestar/android-player.html`, or your own emulator embed when
     `POLESTAR_ANDROID_PLAYER` is set;
   - all requests to known ad networks and ad banners are blocked, and an
     injected script hides ad slots, removes ad frames and replaces third-party
     branding with Polestar Play;
   - the runner sends page frames to the sender and drives the page with
     Playwright for viewer input.
3. `POST /polestar/v1/startSession` returns ICE servers and the WebSocket URL.
   The browser is the WebRTC offerer; the sender answers. Input goes over the
   data channel to the sender and then to the runner.
4. When WebRTC is not live after 5 seconds (or ICE fails), the viewer sends
   `relay_request`. The server turns on relay mode, the sender streams JPEG
   frames over the WebSocket and the viewer sends input on the same socket.

## Project structure

```
├── server.js              Express API, sessions, WebSocket signaling
├── runner.js              Headless Chromium runner, ad blocking, page clean-up
├── play.js                Play Store search/details, pinned apps, OffiDocs apps
├── feeds.js               Public cloud app catalog feed
├── public/
│   ├── launcher.html      Launcher UI (white Google Play style)
│   ├── launcher.css
│   ├── launcher.js        Home, search, app page, installs, stream viewer
│   ├── sender.html        Streamer page loaded by the runner
│   ├── sender.js          WebRTC sender, canvas frames, data channel
│   ├── android-player.html Clean Android session page (local, no ads)
│   └── icon-*.svg         Pinned app fallback icons
├── package.json
├── install.sh
└── README.md
```

## Requirements

- Node.js 18 or newer
- Chromium for `playwright-core` (`install.sh` installs it, or run
  `npx playwright-core install chromium`)
- Internet access from the server to `play.google.com`, `www.offidocs.com`
  and the public catalog feed

## Install and run locally

```bash
git clone https://github.com/skoopplayz/uptoplay.git
cd uptoplay
chmod +x install.sh
./install.sh
npm start
```

Open the launcher in your browser:

```
http://127.0.0.1:3000/polestar/launcher.html
```

The server listens on `0.0.0.0:3000` by default. Keep it on localhost by
setting `UPTOPLAY_HOST=127.0.0.1`.

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `UPTOPLAY_PORT` | `3000` | HTTP port (`PORT` also works) |
| `UPTOPLAY_HOST` | `0.0.0.0` | Bind address (`127.0.0.1` for localhost only) |
| `UPTOPLAY_CHROME` | auto | Chromium executable path |
| `UPTOPLAY_PROXY` | none | Proxy for the runner browser |
| `UPTOPLAY_MAX_SESSIONS` | `3` | Max concurrent sessions |
| `UPTOPLAY_MAX_SESSION_SECONDS` | `0` | Session length limit; `0` = no limit |
| `UPTOPLAY_FEED_TTL_MS` | `21600000` | Catalog cache lifetime (6 hours) |
| `UPTOPLAY_TURN_URL` | none | TURN URL(s), comma separated |
| `UPTOPLAY_TURN_USER` | none | TURN username |
| `UPTOPLAY_TURN_PASS` | none | TURN password |
| `POLESTAR_ANDROID_PLAYER` | none | Emulator embed URL template for Android apps; `{pkg}` becomes the package name |
| `POLESTAR_APK_URL` | none | Direct APK URL template; `{pkg}` becomes the package name |

The `UPTOPLAY_*` names are legacy internal variable names kept for
compatibility. They are not visible in the UI.

## API endpoints

| Endpoint | Description |
| --- | --- |
| `GET /polestar/v1/health` | Server status, session count |
| `GET /polestar/v1/feeds?refresh=1` | Pinned apps and catalog apps |
| `GET /polestar/v1/search?q=<text>` | Live Google Play Store search |
| `GET /polestar/v1/details?pkg=<package>` | Play Store app details |
| `GET /polestar/v1/app?id=<app_id>` | One app entry |
| `POST /polestar/v1/createSession` | Start a runner (NDJSON progress) |
| `POST /polestar/v1/startSession` | Open the stream |
| `POST /polestar/v1/pingSession` | Keep a session alive |
| `POST /polestar/v1/quitSession` | End a session |
| `WS /polestar/v1/rtc/<uuid>?role=viewer` | Viewer signaling |
| `WS /polestar/v1/rtc/<uuid>?role=sender` | Streamer signaling (runner only) |

## Notes and limits

- **APK run location**: Play Store apps are matched by package name. This
  project does not download or upload APKs to a device. To run Android apps in
  a real emulator, set `POLESTAR_ANDROID_PLAYER` to an emulator embed URL
  template (for example a self-hosted Android emulator that accepts a package
  or APK URL). The runner loads it in the session browser, blocks ads and hides
  third-party branding.
- **When no emulator embed is set**: Android apps and the Android Emulator open
  the clean local session page. It shows the app name and package and a clear
  status message. It never shows ads or third-party branding.
- **OffiDocs desktop apps** depend on OffiDocs availability from the server.
- **Play Store pages** are public web pages; if Google changes the markup,
  search or details could need a parser update.
- No Play Store, OffiDocs or emulator API keys are used by this project.
- Cloud apps belong to their owners. Use this service only where it is
  allowed, and follow the terms of service of the sites it opens.
- Browsers behind strict NAT, and hosts with UDP blocked, use the relay
  fallback automatically. TURN (`UPTOPLAY_TURN_*`) is optional.
- The sender WebSocket is only accepted for active sessions created by the API.
