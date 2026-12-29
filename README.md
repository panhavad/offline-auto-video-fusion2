# Offline Auto Video Fusion

Merge every video in a local folder into one file — entirely in the browser.
Nothing is uploaded, nothing is installed, and once the page has been loaded it keeps working
even when the server is gone. A small built-in server adds sign-in, an administrator area and a
public landing page around the tool.

![Offline Auto Video Fusion — main screen](docs/screenshots/01-app-overview.png)

## Contents

- [Quick start (local development)](#quick-start-local-development)
- [Quick start with Docker](#quick-start-with-docker)
- [Accounts, sign-in and administration](#accounts-sign-in-and-administration)
- [Landing page](#landing-page)
- [Onboarding tour](#onboarding-tour)
- [Themes, icons and version](#themes-icons-and-version)
- [Updates reach users immediately](#updates-reach-users-immediately)
- [Architecture](#architecture)
  - [System structure](#system-structure)
  - [Component communication](#component-communication)
  - [Feature workflows](#feature-workflows)
- [Security](#security)
- [Testing](#testing)
- [Using the app](#using-the-app)
- [Highlight reels](#highlight-reels)
- [Deployment](#deployment)
- [What it does](#what-it-does)
- [How it stays fast and light on memory](#how-it-stays-fast-and-light-on-memory)
- [Stabilization](#stabilization)
- [GPS matching](#gps-matching)
- [Face privacy](#face-privacy)
- [Voice privacy](#voice-privacy)
- [Clock](#clock)
- [Time, location & weather stamp](#time-location--weather-stamp)
- [Offline](#offline)
- [Browser support](#browser-support)
- [Project layout](#project-layout)

## Quick start (local development)

The lightest way to work on the app is the Vite dev server on the host — no container needed. It
mounts the real server code as middleware, so sign-in, the administrator area, the landing-page
switch and the page gate all behave exactly as in production.

```bash
npm install
cp .env.example .env    # optional: ports and server options (PowerShell: Copy-Item .env.example .env)
npm run dev             # http://localhost:5173 (or $DEV_PORT)
```

On the first start the terminal prints a one-time **setup code**. Open the app, choose *Sign in*,
enter the code and create the administrator account. Accounts live in `./data` (git-ignored).

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload and the full API |
| `npm run build` | Bundles the three pages and generates the offline service worker into `dist/` |
| `npm start` | Production server: serves `dist/` and the API on `$PORT` (default `80`) |
| `npm run preview` | Serves `dist/` through Vite on `$PREVIEW_PORT` (default `4173`), also with the API |
| `npm test` | Type check, all automated tests including the security tests, dependency audit; writes [`test-reports/`](test-reports/test-report.md) |
| `npm run typecheck` | TypeScript only |

Port `80` usually needs elevated rights on a workstation, so run the production server locally on
another port: `PORT=8080 npm start` (PowerShell: `$env:PORT=8080; npm start`).

### Configuration

All options are environment variables with safe defaults; [`.env.example`](.env.example) documents
every one. `.env` is ignored by git and Docker.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `80` | port of the production server (`npm start`, container) |
| `DATA_DIR` | `data` | where accounts, sessions and settings are stored |
| `TRUST_PROXY` | `false` (`true` in compose) | `true`: right-most `X-Forwarded-For` entry is the client; `cloudflare`: `CF-Connecting-IP`; HTTPS from `X-Forwarded-Proto` |
| `COOKIE_SECURE` | `auto` | `auto` sets `Secure` on the session cookie for HTTPS requests; `true`/`false` force it |
| `SESSION_TTL_HOURS` | `168` | sign-in lifetime; extended while the user is active |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` | `5` / `15` | failed sign-ins per account before it is locked for the window |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | empty | create the first administrator at startup instead of using a setup code |
| `SETUP_CODE` | random | fixed setup code (automation); normally a random one is printed to the log |
| `DEV_PORT` / `PREVIEW_PORT` | `5173` / `4173` | Vite dev and preview ports |

## Quick start with Docker

The image is built locally from the [`Dockerfile`](Dockerfile); compose uses `pull_policy: build`,
so the application image is never looked up on Docker Hub (only the `node:22-alpine` base image is
pulled). The container listens on port **80** internally and publishes **no host ports**: it joins
the external Docker network `tunnel_net`, where a tunnel (for example `cloudflared`) or a reverse
proxy container reaches it at `http://auto-video-fusion:80`.

```bash
docker network create tunnel_net          # once per host
cp .env.example .env                      # optional settings (ADMIN_USERNAME / ADMIN_PASSWORD, ...)
docker compose up -d --build              # build (runs all tests first) and start
docker compose logs app                   # shows the one-time setup code on first start
docker compose down                       # stop (accounts stay in the app_data volume)
```

There is no auto-updater: deploy a new version by pulling the repository and running
`docker compose up -d --build` again. Users get the new version on their next request (see
[Updates reach users immediately](#updates-reach-users-immediately)).

### What is in the image

| Stage | Base | Purpose |
| --- | --- | --- |
| `deps` | `node:22-alpine` | `npm ci` once, reused by the other stages |
| `dev` | `node:22-alpine` | Vite dev server with the API on port 80 (`docker compose --profile dev up dev`) |
| `build` | `node:22-alpine` | `npm run build` → `dist/` incl. the generated service worker |
| `test` | `build` | `npm test`: type check, functional and **security tests**, dependency audit — the build stops here on any failure |
| `runtime` | `node:22-alpine` | `node server/index.mjs` as the unprivileged `node` user, port 80, `HEALTHCHECK` on `/api/health`, data in the `/data` volume |

The runtime stage copies the test report out of the `test` stage, so an image can only be produced
after the security tests passed. The server has no npm dependencies; the runtime image contains
only `server/`, `dist/` and the report.

## Accounts, sign-in and administration

- **First administrator.** Either set `ADMIN_USERNAME` and `ADMIN_PASSWORD`, or start without them:
  the server prints a one-time setup code to its log, and the sign-in page switches to *Create the
  administrator* until that code is used. Without the code nobody can claim the installation.
- **Sign-in.** `/login/` — username and password, with icons inside every field and a show/hide
  password toggle. Usernames are case-insensitive. Sessions are kept in an `HttpOnly`,
  `SameSite=Strict` cookie and last `SESSION_TTL_HOURS`, extended while the user is active.
- **Account menu** (top right of the app): take the tour again, change your password (other
  sessions are signed out), open *Administration* (administrators only), go to the home page,
  sign out.
- **Administration** (dialog inside the app): require sign-in or make the tool free to use; switch
  the landing page on or off; add users with an initial password and role; promote or demote; reset
  passwords (signs that user out everywhere); delete users. The last administrator can neither be
  demoted nor deleted, and nobody can delete their own account.
- **Free to use (no sign-in).** Under *Administration → Access*, turn off *Require sign-in to use
  the app* and anyone can open `/app/` without an account. Visitors appear as **Guest** (their tour
  progress is kept on their own device), the landing page offers *Start now - no account needed*,
  and the sign-in page says sign-in is optional. Administration, user management and every account
  endpoint still require a signed-in administrator. Sign-in stays **required by default**, and older
  data files keep requiring it.
- **Offline.** When the server cannot be reached at all, the cached app keeps working for the
  account that last signed in on that browser, exactly like the tool worked offline before.

![Sign-in page](docs/screenshots/07-sign-in.png)

![Administration dialog](docs/screenshots/08-administration.png)

## Landing page

`/` is a public landing page that introduces the tool and links to sign-in (or straight into the
app when the visitor is already signed in). It is **enabled by default**. An administrator can turn
it off under *Administration → Landing page*; the site root then redirects to `/app/` when the
visitor is signed in or the app is free to use, and to `/login/` otherwise. The setting is stored
on the server and takes effect immediately.

![Landing page](docs/screenshots/06-landing-page.png)

## Onboarding tour

The first time a user signs in, a guided tour highlights each part of the app in turn — source
folder, settings, overlays, clip list, output and preview, merge, theme, account menu — with
*Back*, *Next*, *Skip* and keyboard navigation (arrow keys, `Esc`). Completion is stored per user on
the server, so it does not reappear on another device. The **Tour** button in the header and
*Take the tour* in the account menu replay it at any time.

![Onboarding tour](docs/screenshots/09-onboarding-tour.png)

## Themes, icons and version

- **Dark and light mode** on every page (landing, sign-in, app), toggled from the header. The choice
  is stored with the app settings, so all pages agree.
- **Icons, no emoji.** All icons are [Lucide](https://lucide.dev) SVGs (ISC license) from one shared
  set in [`src/shared/icon-set.ts`](src/shared/icon-set.ts). Every input field has an icon inside or
  next to it. The burned-in time/place/weather stamp draws the same vector icons into the video.
  An automated test fails if an emoji appears anywhere in the code, pages or README.
- **Version.** The current version (`<package version>+<source fingerprint>`, e.g.
  `1.0.0+a1b2c3d4e5f6`) and its build date are shown on the sign-in page, in the app header and in
  the footers. The fingerprint changes whenever application source, server, public assets, build
  scripts or build configuration change; set the release line with `npm version patch|minor|major`.

## Updates reach users immediately

A deployment is picked up on the very next request, without users clearing caches or cookies:

1. **HTTP caching.** Pages, the manifest, icons and `version.json` are sent with `Cache-Control:
   no-cache` and an `ETag`, so the browser revalidates them on every use; `sw.js` is `no-store`;
   only content-hashed files in `/assets/` are cached long-term. API responses are `no-store`.
2. **Service worker.** Registered with `updateViaCache: 'none'`; it serves hashed assets from its
   cache and fetches everything else from the network first. API calls and `version.json` always
   bypass it. A new worker activates immediately and deletes the previous cache.
3. **Version check.** The app compares the version it was built with to `/api/version` every
   minute and whenever the tab becomes visible. On a mismatch it updates the service worker and
   reloads. While a merge is running, or clips or a GPS track are loaded, it shows a *new version
   available* banner with a *Reload now* button instead, so no work is lost.
4. **Cookies.** A session cookie the server no longer recognises (expired, revoked, data reset) is
   answered with `401` plus a cookie that deletes it, so a stale cookie can never pin an old session.
   Stored settings are sanitised on load, so older saved settings keep working.

## Architecture

### System structure

```mermaid
flowchart LR
    subgraph Browser["Browser (user's device)"]
        direction TB
        Landing["Landing page<br/>index.html · src/pages/landing.ts"]
        Login["Sign-in page<br/>login/index.html · src/pages/login.ts"]
        subgraph App["App page · app/index.html"]
            Shell["App shell<br/>src/app/shell.ts<br/>session, account menu,<br/>admin dialog, tour, update banner"]
            Main["Merge UI<br/>src/main.ts"]
            Preview["Live preview<br/>src/preview-player.ts"]
        end
        Worker["Pipeline worker(s)<br/>src/worker/*<br/>probe, decode, composite,<br/>stabilize, blur, encode, mux"]
        SW["Service worker<br/>dist/sw.js<br/>precache + offline"]
        Disk[("Local folder<br/>File System Access API")]
        LS[("localStorage<br/>settings, theme,<br/>stamp cache")]
    end

    subgraph Server["Node server (container, port 80)"]
        direction TB
        Gate["Page gate<br/>server/app.mjs"]
        API["JSON API /api/*<br/>server/app.mjs"]
        Auth["Auth primitives<br/>server/auth.mjs<br/>scrypt, tokens, rate limits"]
        Static["Static files<br/>server/static.mjs<br/>cache rules, gzip, CSP"]
        Store[("data/store.json<br/>users, sessions, settings")]
    end

    Ext1["OpenStreetMap Nominatim"]
    Ext2["Open-Meteo"]
    Tunnel["Tunnel / reverse proxy<br/>on tunnel_net"]

    Browser -- HTTPS --> Tunnel --> Server
    Landing & Login & Shell -- fetch --> API
    Main <-- postMessage --> Worker
    Main --> Preview
    Worker -- read / write --> Disk
    Main --> LS
    SW -. caches .-> Static
    Gate --> Static
    API --> Auth --> Store
    API --> Store
    Main -- coordinates + hour only --> Ext1 & Ext2
```

The server never sees a video: it serves the application, keeps accounts and sessions, and stores
the landing-page setting. All media processing happens in the browser.

### Component communication

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant P as Page (main thread)
    participant SW as Service worker
    participant S as Server
    participant W as Pipeline worker
    participant FS as Local folder

    U->>P: open /app/
    P->>SW: navigation request
    SW->>S: network first (cached copy when offline)
    S-->>SW: 302 to ../login/ without a session, otherwise app HTML
    P->>S: GET /api/auth/session (bypasses the service worker)
    S-->>P: 200 user, or 401 (stale cookie cleared)
    U->>P: choose folder
    P->>FS: showDirectoryPicker, list files
    P->>W: {type: 'probe', id, file} per clip
    W-->>P: {type: 'probed', result} (metadata + thumbnail)
    U->>P: start merge
    P->>W: {type: 'merge', request}
    loop every clip / frame
        W-->>P: {type: 'progress'} / {type: 'log'}
        W-->>P: {type: 'item-done' | 'item-failed'}
    end
    W->>FS: stream output in 8 MiB chunks
    W-->>P: {type: 'done'} (or 'canceled' / 'error')
    loop every minute and on tab focus
        P->>S: GET /api/version
        S-->>P: {version}
        P->>P: reload when it differs and nothing is loaded (banner otherwise)
    end
```

### Feature workflows

**First start and sign-in**

```mermaid
flowchart TD
    A[Server starts] --> B{Any accounts?}
    B -- yes --> R[Ready]
    B -- no --> C{ADMIN_USERNAME and<br/>ADMIN_PASSWORD set?}
    C -- yes --> D[Create administrator] --> R
    C -- no --> E[Print one-time setup code to the log] --> R
    R --> F[Visitor opens /login/]
    F --> G{Setup required?}
    G -- yes --> H[Create administrator form<br/>setup code + username + password] --> I
    G -- no --> J[Sign-in form] --> K{Throttled?}
    K -- yes --> L[429 Retry-After]
    K -- no --> M{Password correct?<br/>scrypt, constant time}
    M -- no --> N[401 generic error, count failure]
    M -- yes --> I[New session: random token,<br/>SHA-256 stored, HttpOnly cookie]
    I --> O[Redirect to /app/]
```

**Page gate, sign-in requirement and landing page switch**

```mermaid
flowchart TD
    A[Top-level navigation] --> B{Path}
    B -- "/" --> C{Landing page enabled?}
    C -- yes --> D[Serve landing page]
    C -- no --> E{Signed in, or app<br/>free to use?}
    E -- yes --> F[302 app/]
    E -- no --> G[302 login/]
    B -- "/app/" --> H{Signed in, or app<br/>free to use?}
    H -- yes --> I[Serve app<br/>signed-in user or Guest]
    H -- no --> J[302 ../login/]
    B -- "/login/" --> K{Signed in?}
    K -- yes --> L[302 ../app/]
    K -- no --> M[Serve sign-in]
    N[Admin toggles a switch] --> O[PUT /api/admin/settings<br/>landingPageEnabled / signInRequired] --> P[(store.json)] --> C & E & H
```

**Onboarding tour**

```mermaid
flowchart LR
    A[App loads, session confirmed] --> B{user.tourCompleted<br/>or seen on this device?}
    B -- no --> C[Start tour automatically]
    B -- yes --> D[Idle]
    D -- Tour button or menu --> C
    C --> E[Step: spotlight element + card]
    E -- Next / Back / arrows --> E
    E -- Finish / Skip / Esc --> F[POST /api/account/tour] --> D
```

**User administration**

```mermaid
sequenceDiagram
    participant A as Administrator
    participant UI as Admin dialog
    participant API as /api/admin/*
    participant ST as store.json
    A->>UI: open Administration
    UI->>API: GET settings, GET users
    API-->>UI: landing flag, users (no password hashes)
    A->>UI: add user / change role / reset password / delete
    UI->>API: POST / PATCH / DELETE (same-origin JSON only)
    API->>API: require admin, validate, protect last admin
    API->>ST: write atomically, revoke affected sessions
    API-->>UI: result, list refreshed
```

**Merge and highlight pipeline**

```mermaid
flowchart LR
    A[Folder scan] --> B[Probe pool<br/>metadata, dates, location, thumbnail]
    B --> C[Clip list<br/>filter, sort, manual order]
    C --> D{Output mode}
    D -- Full merge --> E[Plan: trimmed clips<br/>+ optional intro teaser]
    D -- Highlight reel --> F[Plan: one segment per clip<br/>fitted into max length]
    E & F --> G[Render lanes in parallel]
    G --> H[Demux + hardware decode]
    H --> I[Stabilize?] --> J[Face blur?] --> K[Composite: framing,<br/>transitions, title, stamp, GPS map]
    H --> V[Audio: voice removal?<br/>normalize to 48 kHz stereo]
    K & V --> L[Encoder AVC/HEVC/AV1/VP9 + AAC/Opus]
    L --> M[MP4 muxer] --> N[Stream into the folder<br/>or offer a download]
```

**GPS matching, stamp lookup and offline use**

```mermaid
flowchart TD
    subgraph GPS
        G1[Load GPX/KML/GeoJSON/CSV] --> G2[Clip recording time] --> G3[Binary search on the track]
        G3 --> G4[Interpolate position, altitude, speed]
        G4 --> G5{Within tolerance?<br/>clock offset? location check}
        G5 -- yes --> G6[Mini map per frame]
        G5 -- no --> G7[No map for that clip]
    end
    subgraph Stamp
        S1[Clip location from camera tag or GPS match] --> S2{Cached in localStorage?}
        S2 -- yes --> S5[Draw time, place, weather with vector icons]
        S2 -- no --> S3[Nominatim: place name<br/>Open-Meteo: weather at that hour] --> S4[Cache] --> S5
    end
    subgraph Offline
        O1[First visit online] --> O2[Service worker precaches every file]
        O2 --> O3[Server unreachable] --> O4[Pages and assets from cache]
        O4 --> O5[Last signed-in user keeps working offline]
    end
```

## Security

Security testing runs before every deployment: the Docker `test` stage runs `npm test`, and the
runtime image cannot be built unless it passes. The suite in
[`tests/security.test.mjs`](tests/security.test.mjs) covers:

| Area | Protection | Verified by tests |
| --- | --- | --- |
| Passwords | scrypt (N=16384, r=8, p=1) with a random salt, constant-time comparison, NFKC normalisation | hashes only in the data file, never in responses |
| Sessions | 256-bit random token; only its SHA-256 is stored; `HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS; sliding expiry; revoked on password reset, role change and deletion | forged and expired cookies rejected and cleared |
| Brute force | attempts counted before the password check (no parallel bypass); per-account and per-address limits (`429` + `Retry-After`), setup code throttled; only the proxy-appended `X-Forwarded-For` entry (or `CF-Connecting-IP` in `cloudflare` mode) is trusted | lockout, password spraying, parallel guesses, spoofed forwarding headers |
| User enumeration | identical response and timing work for unknown users and wrong passwords | same status and message |
| CSRF | state changes require same-origin `Origin` (or `Sec-Fetch-Site`) and a JSON body; no CORS | foreign / `null` origin, `text/plain`, preflight |
| Authorization | admin endpoints require the admin role; last administrator protected; free-to-use mode opens only the app page, never the account or admin API | user cannot read users, change settings (incl. the sign-in requirement) or self-promote |
| Headers | CSP on pages (`script-src 'self'`, no eval, `frame-ancestors 'none'`), `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, HSTS over HTTPS | present on pages and API |
| Input | 16 KB body limit, strict JSON, username whitelist, path traversal and dotfile blocking, malformed URLs | traversal variants, `.env`, oversized and malformed bodies |
| Container | runs as the unprivileged `node` user, no host ports, data in a volume with `0600` file mode | file mode (POSIX) |
| Dependencies | `npm audit` of production dependencies on every test run; high or critical findings fail it | audit section of the report |

The render worker gets no CSP because OpenCV.js builds functions at runtime; it only ever loads the
application's own bundled code.

## Testing

`npm test` runs everything and saves the report inside the project:

- [`test-reports/test-report.md`](test-reports/test-report.md) — the latest run, every test listed
- [`test-reports/test-report.json`](test-reports/test-report.json) — the same, machine readable
- [`test-reports/history.md`](test-reports/history.md) — one line per run

Run it after every feature that is added or removed. The suites:

| Suite | File | Covers |
| --- | --- | --- |
| API and features | `tests/server-api.test.mjs` | setup, sign-in/out, sessions, tour flag, landing switch and page gate, free-to-use mode, user administration, password change, data-file compatibility |
| Security | `tests/security.test.mjs` | see [Security](#security) |
| Static serving and caching | `tests/static.test.mjs` | cache rules, ETag/304, gzip, service worker headers, 404 |
| Project requirements | `tests/requirements.test.mjs` | no emoji anywhere, an icon next to every input, version/theme/tour/admin hooks, Docker rules (`tunnel_net`, no ports, no updater, local builds, tests before runtime) |
| Type check | `tsc --noEmit` | the whole front end |

### Latest test summary

- **Result:** PASS
- **Run at:** 2026-11-28T08:53:18.416Z
- **Node.js:** v26.13.0 (win32-x64)

| Check | Passed | Failed | Skipped | Time |
| --- | ---: | ---: | ---: | ---: |
| TypeScript type check | 1 | 0 | 0 | 4.5 s |
| Project requirements | 80 | 0 | 0 | 0.1 s |
| Security | 33 | 0 | 1 | 3.2 s |
| API and features | 38 | 0 | 0 | 1.3 s |
| Static serving and caching | 8 | 0 | 0 | 0.0 s |
| **All automated tests** | **159** | **0** | **1** | **10.9 s** |

Dependency audit (production dependencies):

| Critical | High | Moderate | Low |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 |

High or critical findings fail the run.

Full details: [test-reports/test-report.md](test-reports/test-report.md).

## Using the app

Sign in and open the app in Chrome or Edge (see [Accounts](#accounts-sign-in-and-administration)). The badge in the header tells you whether the offline cache is
ready; a second badge appears if the browser is missing a required capability.

**1 · Pick the source folder.** *Choose folder* opens the native directory picker; tick *Include
subfolders* to scan recursively. The files are read straight from disk — they are never uploaded,
copied or duplicated. Browsers without the File System Access API fall back to a multi-file picker
instead.

**2 · Configure the merge.** Every control applies to all clips and is remembered between sessions:

| Setting | Meaning |
| --- | --- |
| Orientation | Only clips matching *landscape* / *portrait* are merged (*any* disables the filter). Skipped clips still show up in the list. |
| Keep original ratio (no crop) | Offered with *Any orientation* in a full merge (off by default). Every clip is shown whole in its own aspect ratio: scaled evenly to fit the output frame and centred, with black bars where its shape differs. Nothing is cropped or stretched, even when the aspect ratio or resolution is forced. |
| Max length per clip | Longer clips are trimmed to this many seconds; `0` keeps the full length. |
| Resolution | *Auto* (default) keeps the first clip's size. A preset rescales the frame so its short edge is 2160/1440/1080/720/480. |
| Aspect ratio | *Auto* (default) keeps the first clip's shape. Pick 16:9, 9:16, 4:3, 3:4, 1:1, 4:5 or 21:9 to force a different frame. |
| Title text / position / color / size | Text burned into every frame, at one of 9 positions. `\n` starts a second line. A full merge defaults to *bottom right* at size *4*. |
| Title style | *Classic* (default for a full merge), or one of the short-form styles: *Bold outline (TikTok)*, *Caption box* (text on a rounded box in the chosen colour), *Neon glow*, *Meme (Impact)* and *Pop 3D*. They only use fonts that ship with the operating system, so they work offline. Full merges and highlight reels each remember their own position, size and style (a highlight starts at *top center*, size *5*, *Bold outline*); the text and colour are shared. |
| Frame rate | Upper limit — source frames are never duplicated to reach it. *Auto* (default) matches the fastest selected clip, or falls back to a 120 fps limit when no source rate can be detected. |
| Stabilizer | Software stabilization applied automatically to **every** clip. *Off* (default) skips it entirely; *Light* / *Standard* / *Strong* trade an increasing crop for an increasingly steady picture. See [Stabilization](#stabilization). |
| Face privacy | Automatically finds human faces and hides them. *Off* (default) skips detection entirely; *Blur faces* / *Blur faces (strong)* soften them, *Pixelate faces* replaces them with blocks. See [Face privacy](#face-privacy). |
| Voice privacy | Removes people talking near the camera and keeps the background sound. *Off* (default) keeps all sound; *Remove voices, keep background* cleans the speech it detects; *strict* is more sensitive and leaves wider margins. Every clip shows whether a voice was found and removed. See [Voice privacy](#voice-privacy). |
| Clock | A large running clock on the video that starts at each clip's own recording time and counts up with it, with a choice of position, size and an optional date (default *off*). See [Clock](#clock). |
| Time, location & weather stamp | Three independent toggles (or *Show all*) that burn the recording time (ticking with the video, in the place's own time zone), the place name and the weather at that hour into a corner of the video. See [Time, location & weather stamp](#time-location--weather-stamp). |
| GPS mini map | An optional GPS group accepts GPX, KML, GeoJSON or CSV and previews the route in the shared output preview before merging. A timestamped track is matched by recording time: every frame looks up the track position for the clip's recording timestamp plus the elapsed time inside the clip, interpolated between the surrounding GPS fixes. See [GPS matching](#gps-matching). |
| Time match tolerance | How long before the first or after the last GPS fix a clip may be recorded and still snap to that end of the route (default ±15 minutes; *Exact track time only* disables it). |
| Mini map display | Places the overlay in any corner, defaults to 25% of the video width, sizes it from 15–50%, adjusts its opacity, rotates it through 0–359°, chooses a plain or illustrative offline-map background, and independently shows, hides, or reorders speed, altitude profile, traveled distance, coordinates, and the video's date and time. |
| Acceleration | How much of the machine the merge may use. *Auto* (default) sizes the pipeline from the detected GPU, core count and memory; *Maximum* pushes further on a workstation; *Balanced* leaves headroom for other work; *Compatibility* falls back to the strictly sequential pipeline. The detected GPU is written to the log when the app starts. |

With both frame controls on *auto* the output is exactly the first clip's frame, and clips of a
different shape are letterboxed into it. As soon as either one is set, the frame is forced and
**every clip that does not fit it is cropped to fill** instead — unless *Keep original ratio (no crop)*
is ticked, which letterboxes those clips whole. The two controls are independent:
the ratio picks the shape and the resolution picks the size, so forcing only the ratio keeps the
first clip's short edge and therefore its level of detail. If the encoder cannot handle the
requested size, the frame is scaled down automatically and a warning is logged.

Quality, title shadow, and audio use their optimized defaults. Processing always requests GPU
encoding and falls back to software automatically when hardware encoding is not available.

GPS CSV files need `latitude` and `longitude` columns and may also include `time`/`timestamp`,
`elevation` and `speed` (metres per second). Timestamps without a time zone
(`2026-08-22 08:34:25`, `2026/08/22 08:34:25`) are read as local time. Points without a timestamp
in an otherwise timed file (for example GPX waypoints next to the recorded track) are ignored.
Each clip's recording time is looked up in four steps: the video's creation metadata tag
(*CreateDate*, e.g. `com.apple.quicktime.creationdate`), then the
container header creation time (what Windows Explorer shows as *Media created*, which is all most
cameras write), then a timestamp in the file name (`VID_20240501_102233.mp4` and similar), and
finally the file's modified time. Date-only tags (such as a bare year) are ignored because they are
too coarse to match. The clip list shows where each date came from in the *Created*
column tooltip, and the log summarises the mix after every scan. Untimed routes are advanced across
each clip by relative progress. The mini map uses no online map tiles, so GPS rendering remains
private and works offline. Its built-in cartographic background adds illustrative streets, blocks,
water and a rotating north indicator for visual route context; it is not live road data. Enabling
*Altitude graph* adds the complete elevation profile under the route, with a moving progress marker
and the current interpolated altitude. Enabling *Date & time* shows the video's own recording time
and advances it with each frame.
Altitude, distance, and date/time are enabled by default. Use the arrow controls to set their
top-to-bottom order. Click the preview, or its *Full screen* button, to inspect it full screen.

The **Text & GPS overlays** section keeps the title controls and the GPS controls in one panel,
split by a separator, and both share a single live preview to save space. The preview follows the
selected aspect ratio (or the first eligible clip in *Auto*) and shows the title style together
with the selected mini map size, corner, opacity and information fields in the same output frame.

**3 · Review the clips.** Each clip is probed in a worker: resolution, orientation, duration, dates
and a decoded thumbnail. Sort by name, modified or created date (ascending/descending), or pick
*Manual order* and arrange the clips yourself by dragging rows by their grip handle or with the up and down buttons —
**the list order is exactly the order in which clips are concatenated** — and untick anything you do
not want. Manual order starts from the order shown before switching and survives a *Rescan* (newly
found clips are appended at the end); picking another folder starts over in name order.

![Clip list with thumbnails and metadata](docs/screenshots/02-clip-list.png)

**4 · Output & preview.** Choose *Full merge* (every clip back to back) or *Highlight reel* (a
short 9:16 or 16:9 clip with a moment of every video — see [Highlight reels](#highlight-reels)).
The live preview next to it plays the output exactly as it will be encoded, straight from the local
files and without encoding anything: the frame has the output's real shape and orientation, and it
shows the clip order, cropping or blurred-background framing, transitions, title style and GPS mini
map. *Play* / *Pause* (or a click on the picture) plays and pauses, *Previous* and *Next* jump between
clips, the slider scrubs through the timeline, the speaker button mutes and *Full screen* enlarges it. Stabilization, face privacy and voice privacy are
only applied while rendering. A clip the browser's `<video>` element cannot play (for example an
unusual codec) is shown as a placeholder for its duration but still renders normally.

**5 · Merge.** *Start merge* writes the result directly into the selected folder as
`merged-<date>-<time>.mp4` (or offers a download when the folder cannot be written to); in highlight
mode the button reads *Create highlight* and the file is called `highlight-<date>-<time>.mp4`. The progress
panel shows percentage, current clip, ETA, elapsed time, encode speed, output size and a log;
*Cancel* stops and discards the partial file.

![Merge in progress with live ETA and encode speed](docs/screenshots/03-merge-progress.png)

When it is done, every merged clip is marked and *Open output* / *Download result* appear next to
the summary.

![Finished merge with the result ready to open or download](docs/screenshots/04-merge-complete.png)

The header toggle switches between the dark and the light theme; the choice is persisted along with
the other settings.

![Light theme](docs/screenshots/05-light-theme.png)

## Highlight reels

A highlight turns the whole folder into one short, shareable clip for TikTok, Instagram Reels,
YouTube Shorts and the like. Pick *Highlight reel* in **Output & preview**:

| Setting | Meaning |
| --- | --- |
| Format | *9:16 Vertical* (default — TikTok, Reels, Shorts) or *16:9 Landscape* (YouTube, Facebook, X). Larger sources are scaled down to 1080p, the resolution those platforms publish at; an explicit *Resolution* setting still wins. |
| Seconds per clip | How much of every clip is used (default *2 s*). |
| Max length | Upper limit of the whole reel (default *30 s*). |
| Take from | *Middle of each clip* (default), *start* or *end*. The middle avoids the usual fumbling at the start and end of a recording. |
| Framing | *Blurred background* (default) fits every clip completely and fills the rest of the frame with a blurred, darkened copy of itself — the common way to show landscape footage in a vertical video. *Crop to fill* zooms in instead. |
| Transition | The effect at every cut: *Mix* (default, changes from cut to cut), *Zoom punch*, *Whip pan*, *Flash*, *Glitch*, *Spin*, *Dip to black* or *Hard cut*. |

**Every selected clip is always in the reel.** Each clip gets *Seconds per clip*; when that would
exceed *Max length*, all segments are shortened evenly instead of dropping clips — 20 clips in a
30-second reel get 1.5 s each — and the time a clip that is shorter than its share cannot use is
handed to the others. The reel takes clips of every orientation (the orientation filter and *Max
clip* do not apply) in the order of the clip list, and the summary and the panel show the exact
plan before anything is rendered.

Each transition is split across the cut: the outgoing clip performs the first half (zooming in,
whipping away, flashing up …) and the incoming clip the mirrored second half, which reads as one
continuous effect while every clip is still rendered independently in its own lane. Each half lasts
up to 0.2 s. The title pops in at the start of the reel, and the audio gets a 25 ms fade at every
cut so fast cuts never click. Audio and video are cut at exactly the planned length, so a 30-second
reel does not run over. The title keeps a separate look in highlight mode — *top center*, size *5*,
*Bold outline* by default — so switching modes never changes the full merge's title.

**Built for the app feed.** TikTok, Reels and Shorts draw their own interface over a vertical
video: the header tabs along the top, the like/comment/share column on the right and the username,
caption and music bar along the bottom. In a highlight, the title and the GPS mini map are placed
inside the area that stays visible: 14 % below the top, 24 % above the bottom, 16 % in from the
right and 6 % from the left. 16:9 reels keep clear of the player's title bar and progress bar. The
mini map also steps aside for the title, below it in a top corner and above it in a bottom corner,
instead of covering it. Tick *Show app UI zones* under the preview to shade those areas. The guide
is only drawn in the preview, never into the video.

### Intro teaser for a full merge

A *Full merge* can open with a teaser that shows viewers everything that is coming before the full
video starts. Tick **Intro teaser** in **Output & preview**:

| Setting | Meaning |
| --- | --- |
| Seconds per clip | Length of each clip's moment in the teaser (default *1.5 s*, 0.5–5 s). |
| Max intro | Upper limit of the whole teaser (default *15 s*, 3–60 s). |
| Take from | *Middle of each clip* (default), *start* or *end* of the part the full merge uses. |
| Transition | Effect at every teaser cut, including the cut into the full video (default *Mix*). |

The teaser is planned exactly like a highlight reel — every clip gets a moment, and the moments are
shortened evenly when they would exceed *Max intro* — then the clips follow in full, in list order.
The title is shown **big and centred** over the whole teaser, like the opening of a film: it is wrapped
and sized automatically to fill the frame, in the text style and colour you chose. It pops in with
the first shot and fades out at the end; the full video then uses the *Position* and *Size* from the
text settings. The teaser's last transition carries into the start of the full video, and every
teaser cut gets the same click-free audio fade. Stabilization, face and voice privacy, the stamp and
the GPS mini map apply to the teaser as well. It needs at least two clips, and the summary shows the
plan (e.g. *4 moments × 1.5s = 6.0s teaser, then the full 0:44 video*). The live preview plays the
teaser too.

## Deployment

**Serve it from a secure context.** WebCodecs and the File System Access API are only available on
`https://` or on `http://localhost`. The compose setup expects a TLS-terminating tunnel or reverse
proxy on the external `tunnel_net` network that forwards to `http://auto-video-fusion:80`, for
example a Cloudflare tunnel (`cloudflared`) whose public hostname points at that service. Behind a
Cloudflare tunnel set `TRUST_PROXY=cloudflare` (client address from `CF-Connecting-IP`); behind a
single reverse proxy that appends to `X-Forwarded-For`, keep the compose default `TRUST_PROXY=true`.
Either way the client address is used for rate limiting and `X-Forwarded-Proto` for the `Secure`
cookie flag. Spoofed headers sent by the client itself are ignored.

A plain nginx in front works too (it must be attached to `tunnel_net`):

```nginx
server {
    listen 443 ssl;
    server_name fusion.example.com;
    ssl_certificate     /etc/letsencrypt/live/fusion.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/fusion.example.com/privkey.pem;

    location / {
        proxy_pass http://auto-video-fusion:80;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Other notes:

- **Deploying a new version:** `git pull && docker compose up -d --build`. The build runs the test
  suite first; a failing test leaves the running container untouched.
- **Data.** Accounts, sessions and the landing-page setting live in the `app_data` volume
  (`/data/store.json`). Back it up with
  `docker run --rm -v auto-video-fusion_app_data:/data -v "$PWD":/backup alpine cp /data/store.json /backup/`.
  Older data files load in newer versions; missing fields get their defaults.
- **Without Docker:** `npm ci && npm run build && PORT=8080 npm start` behind any TLS proxy.
- **Subfolders work.** Pages reference their assets relatively and server redirects are relative,
  so the app can live under `https://example.com/tools/fusion/` when the proxy strips the prefix.
- **File permissions.** Everything under `public/` is copied into `dist/` with the permissions it
  had in the checkout, so a clone made with a restrictive umask (common on NAS boxes) can leave the
  manifest and icons unreadable. The `runtime` image normalises the modes itself; when copying
  `dist/` somewhere by hand, do the same: `chmod -R a=rX,u+w dist`.

## What it does

- **Pick a local folder** with the File System Access API. The files are read straight from disk —
  they are never uploaded, copied or duplicated.
- **Merge all videos in that folder** into a single MP4, in the order you choose.
- **Orientation filter** (default *landscape*): clips that don't match are listed but ignored.
- **Per-clip length limit** (default *20 s*): longer clips are trimmed, `0` keeps the full length.
- **Automatic software stabilization** (default *off*): once switched on, every clip is stabilized
  with optical-flow motion tracking — no per-clip setup. See [Stabilization](#stabilization).
- **Automatic face blurring** (default *off*): faces are detected on your own machine and blurred
  or pixelated in the merged video, with no per-clip setup. See [Face privacy](#face-privacy).
- **Voice removal** (default *off*): conversations near the camera are replaced by the clip's own
  background sound, on your own machine; each clip reports whether a voice was removed or none was
  found. See [Voice privacy](#voice-privacy).
- **Running clock** (default *off*): starts at the recording time stored in each video and counts up
  while it plays. See [Clock](#clock).
- **Time, location & weather stamp** (default *off*): recording time, place and weather burned into
  the video, each switchable on its own. See [Time, location & weather stamp](#time-location--weather-stamp).
- **Title text burned into every frame**, with 9 positions (default *bottom right*) and a free
  colour (default *white*), an adjustable size (default *4 %*), an optional shadow for legibility and
  six text styles (default *Classic*), from classic to TikTok-style bold outlines and caption boxes.
- **Highlight reels** for social media: a 9:16 or 16:9 clip with ~2 s of every video, capped at
  30 s, with transitions and blurred-background framing. See [Highlight reels](#highlight-reels).
- **Intro teaser** (full merge, default *off*): the merged video opens with a quick montage of a
  moment from every clip — 1.5 s each, at most 15 s, with transitions — and then plays the full
  clips. See [Highlight reels](#highlight-reels).
- **Live output preview** that plays the result in its real frame shape before anything is
  encoded.
- **Sorting by name, modified date or created date**, ascending or descending, or a **manual order**
  set by drag and drop or ↑ ↓ buttons. The list order is exactly the order in which the clips are
  concatenated.
- **Thumbnail preview per clip**: while a clip's metadata is read, one early frame is decoded in the
  worker and shown next to it in the list (rotation metadata applied, so portrait clips stand
  upright). Clips whose first frames cannot be decoded simply show a placeholder.
- **Progress bar with ETA**, live encode speed, output size, clip counter, and a cancel button.
- **The result is written directly into the selected folder** as `merged-<date>-<time>.mp4` (or
  `highlight-<date>-<time>.mp4`; previous outputs are automatically ignored when the folder is
  scanned again).

## How it stays fast and light on memory

| Concern | Approach |
| --- | --- |
| GPU usage | Decoding and encoding run through **WebCodecs**, which uses the platform's hardware video engine (NVDEC/NVENC, Quick Sync, VCN). Both the decoders and the encoder are asked for `prefer-hardware` when the browser reports that the configuration is supported, and each falls back automatically otherwise — a clip whose hardware decode fails is retried in software rather than dropped. |
| Keeping the hardware busy | Several clips are demuxed, decoded and composited **at the same time**, in concurrent lanes that run ahead of the encoder, so the encoder never waits for the next frame to be decoded and the GPU's decode and encode blocks work in parallel. The lane count and the look-ahead are derived from the detected GPU, core count and memory (see `src/lib/hardware.ts`) and can be overridden with the *Acceleration* setting. Folder metadata is read by a small pool of workers for the same reason. |
| Compositing | Frames are scaled, letterboxed/cropped and stamped with the title on a GPU-backed `OffscreenCanvas` inside a worker, so the UI thread never blocks. The title is rasterised **once** into a bitmap and then blitted per frame. Finished frames never cross a worker boundary — that would force a read-back out of GPU memory, which measured about four times slower than compositing and encoding on the same thread. |
| Memory | The look-ahead is a *memory budget*, not a frame count: each lane may only run a few frames ahead, sized so all lanes together stay inside a fraction of system memory (capped at 768 MB) whatever the resolution. Each frame is closed immediately after use, and every `add()` call is awaited so backpressure from the encoder and from the disk writer propagates all the way back into the read loops. The muxed file is streamed to disk in 8 MiB chunks through a `FileSystemWritableFileStream`, so a 2-hour output uses no more memory than a 2-second one. Browsers without the File System Access API stream into private browser storage instead, so the result never has to be assembled in RAM either. |
| Wasted work | Frames arriving faster than the target frame rate are dropped before they reach the compositor, and frames are never duplicated when a source runs slower. |

Codec selection tries AVC → HEVC → AV1 → VP9 and picks the first one the browser can encode at the
chosen resolution; audio is re-encoded to AAC (or Opus) at 48 kHz stereo. Clips without a usable
audio track — or with an audio track the browser refuses to decode — are padded with silence so the
merged timeline stays in sync.

## Stabilization

Turning the *Stabilizer* setting on makes every clip in the merge get stabilized automatically —
there is nothing to mark up per clip. It is off by default because it is the one setting that costs
real time.

The algorithms come from **OpenCV** via [`@techstark/opencv-js`](https://www.npmjs.com/package/@techstark/opencv-js),
a WebAssembly build of the library. Nothing about that changes the offline promise: the WASM is
bundled with the app and precached by the service worker like every other asset, so stabilization
works with the network unplugged too.

**How a clip is stabilized.** [`src/lib/stabilizer.ts`](src/lib/stabilizer.ts) implements the
standard two-pass approach:

1. **Measure.** The clip is decoded once at a reduced size (long edge 480 px) and, for each pair of
   consecutive frames, `goodFeaturesToTrack` picks trackable corners, `calcOpticalFlowPyrLK`
   follows them into the next frame, and `estimateAffine2D` fits the motion that best explains where
   they went. RANSAC discards the points that disagree, which is what keeps a car driving through
   the shot from being mistaken for the camera moving. Adding those deltas up gives the path the
   camera actually took.
2. **Smooth.** That path is smoothed, and the gap between the smoothed and the measured path is the
   correction each frame needs. Before smoothing, the path's straight-line trend is removed and
   added back afterwards — without that step a steady pan is read as a slowing one, and the result
   is a picture that visibly drags sideways at the start and end of every clip.
3. **Apply.** While the clip is encoded, each frame is drawn shifted and rotated by its correction
   and zoomed just enough to keep the uncovered edges outside the frame. The zoom is computed from
   the corrections the clip actually needed, so steady footage is not cropped at all.

Only translation and rotation are corrected. `estimateAffine2D` also reports scale and shear, but in
handheld footage those are parallax and noise rather than shake, and "correcting" them warps the
picture instead of steadying it.

| Preset | Smoothing window | Maximum crop | Good for |
| --- | --- | --- | --- |
| Light | ±10 frames | 4 % | Deliberate camera work you want to keep — pans and follows stay intact |
| Standard | ±22 frames | 8 % | Handheld footage |
| Strong | ±40 frames | 14 % | Walking, action cams, anything badly shaken |

A stronger preset smooths over a longer stretch of time, which needs a bigger correction and
therefore a bigger crop to hide the edges it uncovers. The crop is a **ceiling**, not a cost: each
clip is only zoomed as far as its own corrections require.

**What it costs.** The measuring pass decodes every clip a second time, and the tracking itself is
CPU work that cannot be handed to the GPU the way encoding can. Expect a stabilized merge to take
roughly two to four times as long, depending on how much of the decoding the hardware takes on.
Clips are analyzed in the same parallel lanes that render them, so the cost is spread across
threads rather than added as a serial step in front of the merge.

**When it cannot help.** A clip with nothing trackable in it (a blank sky, heavy motion blur) is
merged unstabilized and a warning is logged; the same happens if OpenCV fails to load. Stabilization
is never allowed to cost you a clip.

## GPS matching

With a timestamped GPS track loaded, each clip is placed on the route by its recording time
(*CreateDate*, falling back to *Media created*; see [Using the app](#using-the-app)):

1. **Nearest-neighbour lookup.** The clip time is found on the sorted GPS timeline with a binary
   search, so exact matches are not required. Clip times and GPS fixes rarely coincide to the second.
2. **Interpolation.** Between two fixes the latitude, longitude, altitude and speed are linearly
   interpolated for the exact frame time, so the marker moves smoothly and sub-sample precise even
   when the logger records only every few seconds. Clips that fall inside a long gap in the
   recording (signal loss, paused logger) are still interpolated between the surrounding fixes and
   the log mentions the gap.
3. **Tolerance threshold.** A clip recorded shortly before the logger started or after it stopped
   snaps to the nearest end of the route as long as it is within the *Time match tolerance*
   (default ±15 minutes). Several clips may therefore show (almost) the same point, which is
   expected. Clips beyond the tolerance show no mini map.
4. **Clock correction.** When the camera clock or the GPS file is off by a time-zone step (for
   example local time written as UTC), the offset in 15-minute steps up to ±14 hours that best fits
   the clips is detected and applied for matching. Clips with an embedded location (iPhone and most
   Android phones write one) make this reliable: a shift is only applied when it makes clearly more
   clips agree with where the camera said it was. Without locations a shift is only considered when
   no clip matches the track at all.
5. **Location check and rescue.** If a clip's embedded location is more than 300 m from the
   time-matched position, or its time does not fit the track, the clip is placed at the closest
   pass of the route within 500 m of that location instead (on out-and-back routes, the pass closest
   in time wins). Locations less accurate than 200 m are ignored.

The summary line shows how many clips matched (for example *6/7 clips matched, clock +9 h*), and
the merge log lists how each clip was placed.

## Face privacy

*Face privacy* finds human faces in every clip and hides them in the merged video, so footage can
be shared without exposing bystanders. It is **off by default** and costs an analysis pass per clip
when enabled.

Detection uses **RetinaFace with a ResNet-50 backbone**, a neural face detector that also recognises
faces that are turned, tilted, partly hidden, blurred by motion, badly lit or far away. It runs on
this device through [ONNX Runtime Web](https://onnxruntime.ai) — on the GPU via WebGPU, or on the
CPU where that is missing. Frames are never uploaded.

**How a clip is processed** ([`src/lib/face-blur.ts`](src/lib/face-blur.ts)):

1. **Find.** Before a clip is encoded it is decoded once at a small size, and the detector
   ([`src/lib/face-detector.ts`](src/lib/face-detector.ts)) examines two to four frames per second.
   Wherever a face moves, appears or disappears, the frames in between are examined too, down to
   0.1 s apart.
2. **Track.** Detections are linked into one track per face
   ([`src/lib/face-track.ts`](src/lib/face-track.ts)). Positions between examined frames are
   interpolated, dropouts of up to a second are bridged, and a face stays covered for 0.3 s before
   its first and after its last detection. An uncertain detection may continue a face but never
   starts one, which keeps the background sharp.
3. **Obscure.** While the clip is encoded, each face is reduced to a handful of cells — the same
   number however large the face is — which destroys the detail irreversibly. Smooth upscaling reads
   as a blur, unsmoothed upscaling as pixelation. The cover is drawn together with the frame, so it
   follows the stabilizer and every transition exactly.

**Accuracy.** Share of faces found in 300 random images of the
[WIDER FACE](http://shuoyang1213.me/WIDERFACE/) validation set, which is far harder than ordinary
footage, compared with the Haar cascade used by earlier versions:

| Face height | Haar cascade (before) | RetinaFace, CPU (640 px) | RetinaFace, GPU (960 px) | RetinaFace, fast GPU (1280 px) |
| --- | --- | --- | --- | --- |
| 15 % of the picture or more | 48.0 % | 96.9 % | 98.5 % | 99.0 % |
| 5–15 % | 6.4 % | 90.5 % | 93.8 % | 94.5 % |
| 2.5–5 % | 0.0 % | 60.5 % | 82.1 % | 87.3 % |

The size of the examined picture is chosen by measuring the GPU once. MogFace (ResNet-101), which
scores higher on the full benchmark, was tried on 60 of the images as well: it needed over 20 times
the computing time at the same picture size, and RetinaFace on a larger picture found more of the
small faces for a sixth of the cost.

**What it costs.** One examined frame takes about 1 s on an integrated Intel UHD GPU from 2019, so
expect several seconds of analysis per second of footage on such a machine. A dedicated GPU is many
times faster. The log reports the number of faces, the examined frames and the time for every clip.

**Offline use.** The model (55 MB) and its runtime (29 MB) are not downloaded by every visitor. They
are cached the first time *Face privacy* is switched on; from then on it works with the network off,
and new versions of the app keep the cached copy.

Faces are hidden **before** the title and the GPS mini map are drawn, so overlays always stay sharp.

**Limits worth knowing.** No detector is perfect: a face that is tiny, almost completely hidden or
visible for only a fraction of a second can still be missed. It is a strong privacy aid, not a
guarantee — **check the output before publishing**. If the detector fails to load, the clip is
still merged, but an **error** is logged saying faces are not obscured, because silently publishing
unblurred faces would be far worse than a noisy failure.

The bundled weights are those of
[biubug6/Pytorch_Retinaface](https://github.com/biubug6/Pytorch_Retinaface)
([MIT license](src/assets/retinaface-LICENSE.txt)), exported to ONNX without the landmark output and
stored in half precision. The two small `.onnx` graphs share the one weight file: `half` also
computes in half precision, `full` is for GPUs without `shader-f16` and for the CPU.

## Voice privacy

*Voice privacy* keeps a clip's background sound — wind, traffic, water, a crowd — and takes out the
people talking close to the camera, so a private conversation never ends up in the merged video. It
is **off by default**. Like everything else it runs entirely on this device; nothing is uploaded and
no speech is recognised.

**How a clip is processed** ([`src/lib/voice-removal.ts`](src/lib/voice-removal.ts)):

1. **Listen once.** The clip's audio (plus up to 8 s around a short highlight segment) is decoded and
   analysed in 43 ms frames. A low percentile of every frequency bin over time is the background's
   spectrum. A frame counts as speech when the speech band (250 Hz–4 kHz) rises above that
   background *and* the frame has a clear pitch: voiced speech is a comb of harmonics, which shows up
   as one sharp cepstral peak between 70 and 400 Hz. Rumble, wind and traffic do not, so they are
   never mistaken for a voice. Short pauses between words are bridged, and a margin before and after
   each passage also covers unvoiced consonants.
2. **Re-synthesise.** Outside the speech passages the audio passes through bit-exact. Inside them,
   every bin between 60 Hz and 11 kHz that rises above the background is replaced by noise at the
   background's own level — learned from the moments just before — with a random phase, so the words
   become unintelligible instead of merely quieter while the room tone carries on.

| Mode | Behaviour |
| --- | --- |
| *Off* | Audio is kept as recorded (default). |
| *Remove voices, keep background* | Cleans the passages it detects; the background is left untouched elsewhere. |
| *Remove voices (strict)* | Detects quieter and more distant voices, bridges longer pauses, adds wider margins, and replaces the whole speech band inside each passage. |

**Every clip says what happened.** After rendering, the clip list shows a pill per clip:
*Voice removed · 6.2s* (hover for the exact passages), *No voice detected · sound kept*,
*No audio track*, or *Voice removal failed · muted*, each with its own icon. The log ends with a summary naming the
clips that were cleaned and — as a warning — the ones whose sound was **not** changed because no
voice was found, so you can check those or re-run them in strict mode. If the analysis itself
fails, the clip is muted rather than published with the conversation in it.

**Limits worth knowing.** Singing and other pitched sounds (some music, a whistle) can be detected
as speech and replaced too. A voice that is far away and barely above the background may be missed
by the default mode — that is what *strict* and the per-clip report are for. **Listen to the output
before publishing.**

## Clock

*Show a running clock on the video* burns large digits into the picture that start at the moment the
clip was recorded and count up, second by second, while it plays. Every clip starts at its own
time, and a moment taken from the middle of a clip (intro teaser, highlight reel) shows the time of
that moment. It is **off by default**.

The time comes from the video file alone, so nothing is looked up online. It is read from the
recording time tag, then the container's *Media created* time, then a timestamp in the file name.
A clip that stores none of these falls back to the file's modified time; the panel and the log say
so, because that time can be off.

The clock shows the wall time of the place: phones store their offset from UTC with the recording
time (`2026-08-22T08:34:25+0900`), and that offset is used wherever the merge runs. Files without
one use the zone of the place if the stamp below has looked it up, and otherwise the zone of this
device. The stamp and the GPS mini map show the same local time. The clock steps aside for the title and the GPS mini map, stays inside the app safe zones of
a highlight reel, and is shrunk when it would not fit the width of the frame.

## Time, location & weather stamp

An optional box burned into a corner of the video, with three lines that can be switched on
independently (or all at once with *Show all*):

- **Date & time** (clock icon) — the clip's recording time, advancing with every frame, shown in the local
  time zone of the place where it was filmed (from the weather lookup), else this device's zone.
- **Location** (map pin icon) — the place name, e.g. *Sangkat Boeng Keng Kang Ti Muoy, Phnom Penh, Cambodia*,
  or the coordinates when no name can be looked up.
- **Weather** (an icon for the conditions) — temperature, conditions, humidity and wind at that hour, e.g.
  *26°C · Overcast · Humidity 83% · Wind 6 km/h*.

A clip's location comes from the camera's own location tag (iPhone, most Android phones), or — when
a GPS file is loaded — from its matched position on the track (see [GPS matching](#gps-matching)).
The stamp steps aside for the title and the GPS mini map, stays inside the app safe zones of a
highlight reel, and is shown in both previews. The clip list shows each clip's place and weather
under its name, and the panel says how many clips could be placed.

**The only online feature.** Place names come from [OpenStreetMap Nominatim](https://nominatim.org/)
and weather from [Open-Meteo](https://open-meteo.com/) (forecast model for recent days, the ERA5
reanalysis archive for older ones); neither needs an account. Only the coordinates and the hour are
sent — never a video or its sound. Results are cached in local storage, so a folder that was looked
up once renders the same stamp offline; without a network the stamp shows the time and coordinates.

### Mixed audio formats

You do not have to care about the channel layout or sample rate of the source clips. An encoder is
configured once from the first sample it receives and then rejects anything shaped differently
(*"Audio parameters must remain constant. Expected 1 channels at 48000 Hz, got 2 channels at
48000 Hz"*), which otherwise breaks as soon as a mono clip is followed by a stereo one.

[`src/lib/audio.ts`](src/lib/audio.ts) therefore converts **every** sample — decoded audio and
generated silence alike — to one canonical layout (48 kHz stereo) *before* it reaches the encoder:

* mono is duplicated to both channels, multi-channel layouts are folded down to the front pair;
* differing sample rates are resampled with interpolation that carries its phase and a small tail
  across buffer boundaries, so consecutive chunks join without clicks or drift;
* samples that already match are passed straight through, so the common case costs nothing.

Should anything about the audio still fail at runtime, the audio track is dropped and the merge
continues — a bad audio track never costs you the video.

## Offline

`npm run build` runs `scripts/build-sw.mjs`, which hashes every file in `dist/` and writes a
service worker that precaches all of them (the landing page, sign-in and the app), except the large
face detector, which is cached when [face privacy](#face-privacy) is first used. Load the app once
over HTTP(S); afterwards the pages, the worker bundle and the codec logic are served from the cache,
and the account that last signed in on that browser keeps working without the server.

Entries are stored one at a time instead of with `cache.addAll`, which is atomic: a single asset the
server refuses to serve would otherwise abort the whole install and leave the page with no worker at
all. Redirects are never stored. A download that fails is tried again three times, since a server that is
just restarting for an update answers again a moment later.

**Updates need no help from the user.** A new version is cached in the background and then replaces
the old one; build output that did not change is taken over from the previous version instead of
being downloaded again. On every visit the page asks the worker what is cached. The worker compares
its file list with the real cache, removes leftovers of older versions and downloads whatever is
missing, and an incomplete copy is retried automatically while the page is open. The page never
judges this by its own script tags, because a proxy such as Cloudflare adds scripts that are not
part of the app.

The worker reports its progress to the page, so the badge in the
header shows what is going on:

| Badge | Meaning |
| --- | --- |
| `Offline: caching 42%` | precache in progress — the tooltip gives the exact file count |
| `Offline: ready` | every file is cached; the app runs with no network |
| `Offline: incomplete (n)` | `n` files could not be fetched yet; the tooltip and the log name them, and it is retried automatically |
| `Offline: failed` | the worker could not be installed at all |
| `Offline: dev mode` | caching is disabled under `npm run dev` |

An `Offline: incomplete` badge that stays almost always means the server rejects those files — see the file
permissions note under [Deployment](#deployment).

The OpenCV WebAssembly build behind the [stabilizer](#stabilization) is precached along with
everything else, so stabilization works offline too. It is by far the largest asset (~10 MB, which
dominates the precache), and it is split into its own chunk that the app only *executes* when a
merge actually uses the stabilizer — leaving the setting off costs nothing at runtime.

## Browser support

| Feature | Requirement |
| --- | --- |
| Folder picking + writing the result into that folder | File System Access API — Chrome/Edge (Chromium) 86+ |
| Decoding/encoding | WebCodecs — Chrome/Edge 94+ |
| Fallback | Browsers without the File System Access API get a `webkitdirectory` file input; the merged file is streamed into private browser storage and then offered as a download. Browsers without WebCodecs cannot run the merge at all. |

The app must be served from a secure context (`https://` or `http://localhost`).

## Project layout

```
index.html                     landing page (/)
login/index.html               sign-in and first-start administrator setup (/login/)
app/index.html                 the merge tool, account menu and dialogs (/app/)
src/pages/landing.ts           landing page behaviour (theme, version, sign-in or open-app button)
src/pages/login.ts             sign-in and setup forms
src/app/shell.ts               session check, account menu, password and admin dialogs, tour, update banner
src/shared/                    API client, icon set + DOM icons, theme, version, tour, update watcher
src/styles.css                 app theme (light and dark)
src/pages.css                  landing, sign-in, menus, dialogs, switch and tour styles
src/main.ts                    folder scanning, clip list, settings, progress UI
src/preview-player.ts          live output preview (two <video> elements composited on a canvas)
src/worker/pipeline.worker.ts  probing, the render lanes, and the encode → mux stage
src/worker/clip-renderer.ts    per-clip demux → decode → composite work run by each lane
src/lib/highlight.ts           highlight planning: one segment per clip, fitted into the length limit
src/lib/effects.ts             cut transitions, blurred-background framing, title pop-in
src/lib/safe-area.ts           social-app safe zones that highlight overlays stay inside
src/lib/title-overlay.ts       title rasterisation in every text style
src/lib/hardware.ts            GPU/CPU detection and the lane + look-ahead budget it derives
src/lib/stabilizer.ts          optical-flow motion analysis, trajectory smoothing, frame correction
src/lib/face-blur.ts           per-clip face analysis and the blur/pixelate pass
src/lib/face-detector.ts       RetinaFace on ONNX Runtime Web (WebGPU, or WebAssembly on the CPU)
src/lib/face-track.ts          links detections into tracks and interpolates between them
src/lib/voice-removal.ts       speech detection (band level + cepstral pitch) and STFT voice replacement
src/lib/info-stamp.ts          time / location / weather stamp drawing
src/lib/clock-overlay.ts        running clock drawing (time logic in src/lib/clock-time.ts)
src/lib/canvas-icons.ts        draws the shared vector icons onto a canvas (used by the stamp)
src/lib/place-weather.ts       place-name (Nominatim) and weather (Open-Meteo) lookups with a local cache
src/assets/                    the bundled face detection model (RetinaFace ResNet-50) and its license
src/lib/opencv.ts              lazy OpenCV.js loader (isolates its thenable module object)
src/lib/audio.ts               normalizes any channel layout / sample rate to 48 kHz stereo
src/lib/video-date.ts          recording time (CreateDate / Media created) and embedded location
src/lib/gps-match.ts           clip-to-GPS matching: nearest-neighbour, interpolation, clock correction
src/lib/                       formatting helpers and persisted settings
src/dev/test-media.ts          dev-only fixture generator (not part of the bundle)
server/index.mjs               production entry point (static files + API on $PORT)
server/app.mjs                 API routes, page gate, sessions, setup and administration
server/auth.mjs                scrypt hashing, tokens, validation, rate limiter
server/static.mjs              static serving: cache rules, ETag, gzip, security headers, traversal guard
server/store.mjs               JSON data file with atomic writes and forward-compatible loading
server/config.mjs              environment configuration
scripts/build-sw.mjs           generates dist/sw.js with the precache manifest
scripts/dev-api-plugin.mjs     mounts the server into `vite` and `vite preview`
scripts/version-tracker.mjs    version fingerprint (virtual module + dist/version.json)
scripts/run-tests.mjs          runs all checks and writes test-reports/
scripts/build-icons.mjs        regenerates public/favicon.ico and the PNG icons from icon.svg (`npm run icons`)
tests/                         API, security, static serving and project-rule tests (node:test)
test-reports/                  latest test report and run history
Dockerfile                     deps → dev / build → test → runtime (Node, port 80)
docker-compose.yml             `app` and optional `dev` services on the external tunnel_net network
.env.example                   configuration template — copy to .env (git-ignored)
docs/screenshots/              images used by this README
```

`window.autoVideoFusion` exposes `addFiles`, `applySettings`, `start` and `state` so the pipeline
can be driven from the console or from an automated browser test without touching the native
folder picker.
