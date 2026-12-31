# UptoPlay Cloud

UptoPlay Cloud is a cloud app launcher in the style of
[Kyro Cloud](https://github.com/algebra2day/Kyro-Cloud), built around
[uptoplay.net](https://www.uptoplay.net/). It fetches the UptoPlay app feed
(Android games and other cloud apps), starts a cloud runner for the selected
app, and streams that app to the browser with WebRTC.

It includes a demo launcher (the web UI) and two built-in demo apps that run
through the same WebRTC video + input channel, so the pipeline can be shown
even when UptoPlay or its Android player is unreachable.

## Features

- Fetches the UptoPlay feed: Featured, Action, Arcade, Board, Casual, Puzzle,
  Simulation, Sports, Strategy, Word and Unblocked (about 500 apps).
- Search and category filters in the launcher.
- Cloud runner per session: opens the UptoPlay app page and the ApkOnline
  Android player in a headless Chromium, then streams its screen.
- WebRTC video from the runner to the browser, plus a WebRTC data channel for
  mouse, wheel and keyboard input.
- Stream quality grades: Speed, Standard, High, Very-High, Top.
- Built-in demo apps (Neon Pong, Bubble Pop) rendered by the streamer itself.
- Session limits (20 minutes), idle cleanup and session reaping.
- REST API and WebSocket signaling, same shape as Kyro Cloud.

## How it works

1. `feeds.js` downloads the UptoPlay feed pages and parses app links
   (`/<slug>-online-game/<package>`), names, icons and categories. The result
   is cached in `feeds-cache.json` (6 hours by default).
2. The launcher calls `POST /uptoplay/v1/createSession`. The server starts a
   runner in a headless Chromium:
   - a **sender browser** loads `/uptoplay/sender.html`, which is the WebRTC
     peer that owns a canvas and the video track;
   - for UptoPlay apps, an **app browser** loads the UptoPlay app page and the
     ApkOnline Android player (`/runapk/create-androidapk.html?...&titleapp=<package>`),
     then the runner sends its screenshots to the sender canvas;
   - for demo apps, the sender draws the app directly on the canvas.
3. `POST /uptoplay/v1/startSession` returns ICE servers and the signaling
   WebSocket URL. The browser is the WebRTC offerer; the sender answers.
   Video goes through WebRTC. Input goes over a WebRTC data channel (`input`)
   to the sender, then to the runner, which drives the app page with Playwright.
4. `POST /uptoplay/v1/setQuality` changes the WebRTC bitrate and frame rate.

The stream is peer-to-peer, so only signaling and the screenshot relay pass
through the server.

## Project structure

```
uptoplay/
├── server.js              Express API, sessions, WebSocket signaling
├── runner.js              Headless Chromium runner (sender + app page, input)
├── feeds.js               UptoPlay feed fetcher and demo app entries
├── public/
│   ├── launcher.html      Demo launcher UI
│   ├── launcher.css
│   ├── launcher.js        Feed list, WebRTC viewer, input capture
│   ├── sender.html        Streamer page loaded by the runner
│   ├── sender.js          WebRTC sender, canvas frames, data channel
│   ├── demo.js            Built-in demo apps (Neon Pong, Bubble Pop)
│   ├── demo-pong.svg
│   └── demo-bubbles.svg
├── package.json
├── install.sh
└── README.md
```

## Requirements

- Node.js 18 or newer
- Linux host (Ubuntu 22.04+ / Debian 12+ recommended for a VPS)
- Chromium for `playwright-core` (installed by `install.sh`)
- Internet access from the server to `www.uptoplay.net` (and
  `www.apkonline.net` for the Android player)
- Optional: a domain and HTTPS reverse proxy (Caddy, Nginx)
- Optional: a TURN server for browsers behind strict NAT

## Installation

```bash
git clone https://github.com/skoopplayz/uptoplay.git
cd uptoplay
chmod +x install.sh
./install.sh
npm start
```

Open the launcher:

```
http://127.0.0.1:3000/uptoplay/launcher.html
```

The server listens on `0.0.0.0:3000` by default. Set `UPTOPLAY_PORT` and
`UPTOPLAY_HOST` to change it.

### Keeping it running (PM2)

```bash
npm install -g pm2
pm2 start server.js --name uptoplay-cloud
pm2 save
pm2 startup
```

### HTTPS

WebRTC and the signaling WebSocket work on plain HTTP for local tests, but a
public deployment should use HTTPS. Example Caddyfile:

```
cloud.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

The server reads `X-Forwarded-Proto` to build `wss://` signaling URLs.

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `UPTOPLAY_PORT` | `3000` | HTTP port (`PORT` also works) |
| `UPTOPLAY_HOST` | `0.0.0.0` | Bind address |
| `UPTOPLAY_CHROME` | auto | Chromium executable path |
| `UPTOPLAY_PROXY` | none | Proxy for the runner browser, e.g. `http://host:port` |
| `UPTOPLAY_MAX_SESSIONS` | `3` | Max concurrent sessions |
| `UPTOPLAY_MAX_SESSION_SECONDS` | `1200` | Session length limit |
| `UPTOPLAY_QUALITY` | `7` | Default quality grade (6–10) |
| `UPTOPLAY_FEED_TTL_MS` | `21600000` | Feed cache lifetime (6 hours) |
| `UPTOPLAY_TURN_URL` | none | TURN URL(s), comma separated |
| `UPTOPLAY_TURN_USER` | none | TURN username |
| `UPTOPLAY_TURN_PASS` | none | TURN password |

## API endpoints

| Endpoint | Description |
| --- | --- |
| `GET /uptoplay/v1/health` | Server status, session count |
| `GET /uptoplay/v1/feeds?refresh=1` | UptoPlay app feed and categories |
| `GET /uptoplay/v1/app?id=<app_id>` | One app entry with details |
| `POST /uptoplay/v1/createSession` | Start a runner (NDJSON progress) |
| `POST /uptoplay/v1/startSession` | Open the WebRTC stream |
| `POST /uptoplay/v1/pingSession` | Keep a session alive |
| `POST /uptoplay/v1/setQuality` | Change stream quality |
| `POST /uptoplay/v1/quitSession` | End a session |
| `WS /uptoplay/v1/rtc/<uuid>?role=viewer` | Viewer signaling |
| `WS /uptoplay/v1/rtc/<uuid>?role=sender` | Streamer signaling (runner only) |

## Notes and limits

- UptoPlay app entries point at the ApkOnline Android player
  (`www.apkonline.net/runapk/...`). If that player cannot be reached from the
  server, the runner keeps the UptoPlay app page as the stream source.
- Real Android gameplay speed depends on the remote player and the screenshot
  relay. Demo apps run fully in the runner browser and are the fastest way to
  check the WebRTC path.
- Cloud apps belong to their owners. Use this service only where it is
  allowed, and follow the UptoPlay and ApkOnline terms of service.
- Browsers behind strict NAT may need TURN (`UPTOPLAY_TURN_*`).
- The sender WebSocket is only accepted for active sessions created by the
  API, and only apps present in the feed can be launched.
