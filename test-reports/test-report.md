# Test report

- **Result:** PASS
- **Run at:** 2026-12-29T05:16:51.699Z
- **Node.js:** v26.15.1 (win32-x64)

## Summary

| Check | Passed | Failed | Skipped | Time |
| --- | ---: | ---: | ---: | ---: |
| TypeScript type check | 1 | 0 | 0 | 24.6 s |
| Clock | 5 | 0 | 0 | 0.3 s |
| Face privacy | 8 | 0 | 0 | 0.2 s |
| Project requirements | 88 | 0 | 0 | 2.9 s |
| Security | 33 | 0 | 1 | 11.0 s |
| API and features | 38 | 0 | 0 | 3.6 s |
| Offline use and updates | 5 | 0 | 0 | 0.0 s |
| Static serving and caching | 8 | 0 | 0 | 0.1 s |
| **All automated tests** | **185** | **0** | **1** | **41.9 s** |

## Dependency audit (production dependencies)

| Critical | High | Moderate | Low |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 |

High or critical findings fail the run.

## All tests

### Clock

| Status | Test | Time |
| --- | --- | ---: |
| passed | clock on the video > starts at the wall time the camera showed, whatever zone this device is in | 159 ms |
| passed | clock on the video > counts up with the video | 7 ms |
| passed | clock on the video > moves on to the next day at midnight | 3 ms |
| passed | clock on the video > names an offset the way the time zone label of the stamp needs it | 14 ms |
| passed | clock on the video > uses the zone of the place when the camera stored no offset, and survives an unknown one | 73 ms |

### Face privacy

| Status | Test | Time |
| --- | --- | ---: |
| passed | face tracking > follows a moving face between two examined frames | 22 ms |
| passed | face tracking > keeps a face covered while it is not detected for a moment | 49 ms |
| passed | face tracking > covers a face just before its first and after its last detection, but not for longer | 80 ms |
| passed | face tracking > lets a weak detection continue a face, but never start one | 2 ms |
| passed | face tracking > ignores an unsure detection in one single frame, and keeps a certain one | 11 ms |
| passed | face tracking > keeps neighbouring faces apart | 5 ms |
| passed | face tracking > asks for a closer look when a face appears, disappears or moves, not when it stays | 2 ms |
| passed | face tracking > reports each face once, with its most certain box | 4 ms |

### Project requirements

| Status | Test | Time |
| --- | --- | ---: |
| passed | no emoji anywhere > index.html | 29 ms |
| passed | no emoji anywhere > login/index.html | 46 ms |
| passed | no emoji anywhere > app/index.html | 41 ms |
| passed | no emoji anywhere > README.md | 10 ms |
| passed | no emoji anywhere > src/app/shell.ts | 4 ms |
| passed | no emoji anywhere > src/assets/retinaface-LICENSE.txt | 6 ms |
| passed | no emoji anywhere > src/dev/test-media.ts | 6 ms |
| passed | no emoji anywhere > src/global.d.ts | 3 ms |
| passed | no emoji anywhere > src/lib/audio.ts | 2 ms |
| passed | no emoji anywhere > src/lib/canvas-icons.ts | 4 ms |
| passed | no emoji anywhere > src/lib/clock-overlay.ts | 6 ms |
| passed | no emoji anywhere > src/lib/clock-time.ts | 7 ms |
| passed | no emoji anywhere > src/lib/effects.ts | 9 ms |
| passed | no emoji anywhere > src/lib/face-blur.ts | 3 ms |
| passed | no emoji anywhere > src/lib/face-detector.ts | 5 ms |
| passed | no emoji anywhere > src/lib/face-track.ts | 5 ms |
| passed | no emoji anywhere > src/lib/format.ts | 7 ms |
| passed | no emoji anywhere > src/lib/framerate.ts | 2 ms |
| passed | no emoji anywhere > src/lib/gps-map.ts | 7 ms |
| passed | no emoji anywhere > src/lib/gps-match.ts | 7 ms |
| passed | no emoji anywhere > src/lib/gps.ts | 2 ms |
| passed | no emoji anywhere > src/lib/hardware.ts | 4 ms |
| passed | no emoji anywhere > src/lib/highlight.ts | 12 ms |
| passed | no emoji anywhere > src/lib/info-stamp.ts | 7 ms |
| passed | no emoji anywhere > src/lib/opencv.ts | 4 ms |
| passed | no emoji anywhere > src/lib/place-weather.ts | 3 ms |
| passed | no emoji anywhere > src/lib/resolution.ts | 3 ms |
| passed | no emoji anywhere > src/lib/safe-area.ts | 9 ms |
| passed | no emoji anywhere > src/lib/settings.ts | 81 ms |
| passed | no emoji anywhere > src/lib/stabilizer.ts | 45 ms |
| passed | no emoji anywhere > src/lib/title-overlay.ts | 5 ms |
| passed | no emoji anywhere > src/lib/video-date.ts | 7 ms |
| passed | no emoji anywhere > src/lib/voice-removal.ts | 4 ms |
| passed | no emoji anywhere > src/main.ts | 18 ms |
| passed | no emoji anywhere > src/pages/landing.ts | 6 ms |
| passed | no emoji anywhere > src/pages/login.ts | 4 ms |
| passed | no emoji anywhere > src/pages.css | 3 ms |
| passed | no emoji anywhere > src/preview-player.ts | 6 ms |
| passed | no emoji anywhere > src/shared/api.ts | 2 ms |
| passed | no emoji anywhere > src/shared/icon-set.ts | 3 ms |
| passed | no emoji anywhere > src/shared/icons.ts | 5 ms |
| passed | no emoji anywhere > src/shared/theme.ts | 82 ms |
| passed | no emoji anywhere > src/shared/tour.ts | 97 ms |
| passed | no emoji anywhere > src/shared/update-watcher.ts | 7 ms |
| passed | no emoji anywhere > src/shared/version.ts | 11 ms |
| passed | no emoji anywhere > src/styles.css | 7 ms |
| passed | no emoji anywhere > src/types.ts | 29 ms |
| passed | no emoji anywhere > src/virtual-modules.d.ts | 7 ms |
| passed | no emoji anywhere > src/worker/clip-renderer.ts | 11 ms |
| passed | no emoji anywhere > src/worker/pipeline.worker.ts | 57 ms |
| passed | no emoji anywhere > server/app.mjs | 19 ms |
| passed | no emoji anywhere > server/auth.mjs | 76 ms |
| passed | no emoji anywhere > server/config.mjs | 93 ms |
| passed | no emoji anywhere > server/http-utils.mjs | 97 ms |
| passed | no emoji anywhere > server/index.mjs | 602 ms |
| passed | no emoji anywhere > server/static.mjs | 298 ms |
| passed | no emoji anywhere > server/store.mjs | 68 ms |
| passed | no emoji anywhere > scripts/build-icons.mjs | 66 ms |
| passed | no emoji anywhere > scripts/build-sw.mjs | 45 ms |
| passed | no emoji anywhere > scripts/dev-api-plugin.d.mts | 51 ms |
| passed | no emoji anywhere > scripts/dev-api-plugin.mjs | 54 ms |
| passed | no emoji anywhere > scripts/run-tests.mjs | 259 ms |
| passed | no emoji anywhere > scripts/version-tracker.d.mts | 69 ms |
| passed | no emoji anywhere > scripts/version-tracker.mjs | 8 ms |
| passed | no emoji anywhere > public/icon.svg | 9 ms |
| passed | no emoji anywhere > public/manifest.webmanifest | 10 ms |
| passed | no emoji anywhere > tests/clock.test.mjs | 6 ms |
| passed | no emoji anywhere > tests/face-track.test.mjs | 6 ms |
| passed | no emoji anywhere > tests/helpers.mjs | 6 ms |
| passed | no emoji anywhere > tests/requirements.test.mjs | 8 ms |
| passed | no emoji anywhere > tests/security.test.mjs | 29 ms |
| passed | no emoji anywhere > tests/server-api.test.mjs | 10 ms |
| passed | no emoji anywhere > tests/service-worker.test.mjs | 11 ms |
| passed | no emoji anywhere > tests/static.test.mjs | 11 ms |
| passed | every input field has an icon inside or next to it > index.html | 11 ms |
| passed | every input field has an icon inside or next to it > login/index.html | 7 ms |
| passed | every input field has an icon inside or next to it > app/index.html | 31 ms |
| passed | pages > show the version on the sign-in page and inside the app | 46 ms |
| passed | pages > offer the light / dark theme toggle on every page | 21 ms |
| passed | pages > keep the tour reachable from the app at any time | 20 ms |
| passed | pages > let administrators switch the landing page and the sign-in requirement | 13 ms |
| passed | pages > use only icons that exist in the shared icon set | 31 ms |
| passed | docker deployment > joins the external tunnel_net network | 1 ms |
| passed | docker deployment > publishes no host ports and listens on 80 internally | 11 ms |
| passed | docker deployment > always builds the app image locally instead of pulling it | 1 ms |
| passed | docker deployment > contains no auto-updater | 2 ms |
| passed | docker deployment > runs the test suite before producing the runtime image | 6 ms |
| passed | docker deployment > keeps every file the test stage reads inside the build context | 30 ms |

### Security

| Status | Test | Time |
| --- | --- | ---: |
| passed | security headers > are sent on API responses | 7 ms |
| passed | security headers > are sent on static files, with a strict CSP on HTML (clickjacking, XSS) | 42 ms |
| passed | security headers > only send HSTS over HTTPS | 5 ms |
| passed | session cookie > is HttpOnly, SameSite=Strict and scoped to the site | 344 ms |
| passed | session cookie > is Secure behind an HTTPS proxy, and HSTS is sent | 811 ms |
| passed | session cookie > can be forced Secure with COOKIE_SECURE=true | 452 ms |
| passed | credential storage > stores passwords only as salted scrypt hashes | 5 ms |
| passed | credential storage > stores only a hash of the session token (a leaked file cannot be replayed) | 7 ms |
| skipped | credential storage > keeps the data file private to the server user | 1 ms |
| passed | cross-site request forgery > refuses state changes from a foreign Origin | 9 ms |
| passed | cross-site request forgery > refuses an opaque "null" Origin | 4 ms |
| passed | cross-site request forgery > refuses cross-site requests that omit Origin | 4 ms |
| passed | cross-site request forgery > only accepts JSON bodies (no simple form posts) | 3 ms |
| passed | cross-site request forgery > does not answer CORS preflights | 5 ms |
| passed | brute-force protection > locks an account after repeated failures, even for the right password | 864 ms |
| passed | brute-force protection > limits guesses per address across usernames (password spraying) | 1967 ms |
| passed | brute-force protection > cannot be bypassed with parallel guesses | 501 ms |
| passed | brute-force protection > behind a proxy uses only the address the proxy appended, not client-sent entries | 2364 ms |
| passed | brute-force protection > ignores spoofed X-Forwarded-For unless TRUST_PROXY is on | 2384 ms |
| passed | brute-force protection > throttles setup-code guessing | 126 ms |
| passed | authentication and authorization > requires a session for account and admin endpoints | 13 ms |
| passed | authentication and authorization > keeps regular users out of administration (privilege escalation) | 21 ms |
| passed | authentication and authorization > rejects a forged session cookie and clears it | 5 ms |
| passed | authentication and authorization > does not reveal whether an account exists (user enumeration) | 880 ms |
| passed | authentication and authorization > rejects usernames with control characters (header and log injection) | 8 ms |
| passed | authentication and authorization > never returns password hashes | 28 ms |
| passed | authentication and authorization > uses fixed, relative redirects only (no open redirect) | 6 ms |
| passed | request hardening > rejects oversized bodies | 23 ms |
| passed | request hardening > rejects malformed JSON | 15 ms |
| passed | request hardening > answers unknown API routes and methods with JSON errors | 7 ms |
| passed | request hardening > blocks path traversal out of the web root | 33 ms |
| passed | request hardening > never serves dotfiles | 3 ms |
| passed | request hardening > rejects malformed URLs without crashing | 7 ms |
| passed | request hardening > only allows GET and HEAD on static files | 2 ms |

### API and features

| Status | Test | Time |
| --- | --- | ---: |
| passed | first start and setup > reports that setup is required and the landing page is on by default | 53 ms |
| passed | first start and setup > prints the one-time setup code to the log | 1 ms |
| passed | first start and setup > creates the administrator with the setup code and signs them in | 280 ms |
| passed | first start and setup > refuses a second setup once an account exists | 8 ms |
| passed | bootstrap administrator from the environment > creates the account at startup, so no setup is needed | 147 ms |
| passed | sign-in, session and sign-out > signs in case-insensitively and returns the public user only | 158 ms |
| passed | sign-in, session and sign-out > rejects a wrong password with a generic message | 146 ms |
| passed | sign-in, session and sign-out > ends the session on sign-out | 159 ms |
| passed | sign-in, session and sign-out > reports the deployed version without caching | 6 ms |
| passed | onboarding tour flag > starts unseen for a new user and is stored once completed | 311 ms |
| passed | onboarding tour flag > can be reset so the tour shows again | 169 ms |
| passed | landing page switch and page gate > serves the landing page at the root while it is enabled | 12 ms |
| passed | landing page switch and page gate > lets an administrator disable it, sending visitors to sign-in or the app | 18 ms |
| passed | landing page switch and page gate > can turn it back on | 19 ms |
| passed | landing page switch and page gate > validates the setting | 3 ms |
| passed | landing page switch and page gate > sends signed-out visitors of the app to sign-in | 5 ms |
| passed | landing page switch and page gate > normalizes /app and /login to their directory URLs | 3 ms |
| passed | landing page switch and page gate > opens the app for signed-in users and skips the sign-in page | 11 ms |
| passed | landing page switch and page gate > does not gate non-navigation requests (service worker precache) | 9 ms |
| passed | free-to-use mode (sign-in not required) > requires sign-in by default | 9 ms |
| passed | free-to-use mode (sign-in not required) > lets an administrator open the app to everyone | 27 ms |
| passed | free-to-use mode (sign-in not required) > sends guests from the root to the app when the landing page is off too | 33 ms |
| passed | free-to-use mode (sign-in not required) > keeps accounts, sign-in and administration protected | 168 ms |
| passed | free-to-use mode (sign-in not required) > can require sign-in again | 16 ms |
| passed | free-to-use mode (sign-in not required) > validates the value | 6 ms |
| passed | user administration > creates users and lists them without secrets | 170 ms |
| passed | user administration > creates an account only once when the form is submitted twice at the same time | 158 ms |
| passed | user administration > rejects duplicates and invalid input | 6 ms |
| passed | user administration > promotes and demotes users | 43 ms |
| passed | user administration > protects the last administrator | 4 ms |
| passed | user administration > resets a password and signs that user out everywhere | 446 ms |
| passed | user administration > deletes users and their sessions | 160 ms |
| passed | changing your own password > requires the current password | 119 ms |
| passed | changing your own password > keeps the current session and ends the others | 497 ms |
| passed | data file compatibility > keeps accounts across restarts | 4 ms |
| passed | data file compatibility > loads an older data file that has no settings or tour fields | 10 ms |
| passed | data file compatibility > refuses to start over a corrupted data file instead of wiping it | 7 ms |
| passed | session lifetime > expires sessions and clears the stale cookie | 162 ms |

### Offline use and updates

| Status | Test | Time |
| --- | --- | ---: |
| passed | offline copy > is complete after an update, without fetching unchanged build output again | 10 ms |
| passed | offline copy > is reported as ready by a worker that was stopped and started again | 7 ms |
| passed | offline copy > survives a server that is briefly away while it restarts | 6 ms |
| passed | offline copy > repairs a file that could not be fetched during the update as soon as a page asks | 7 ms |
| passed | offline copy > is not touched by an outgoing version, whose leftovers are removed | 5 ms |

### Static serving and caching

| Status | Test | Time |
| --- | --- | ---: |
| passed | cache rules > caches content-hashed assets forever and revalidates everything else | 2 ms |
| passed | static file server > serves pages with the right type and an ETag | 35 ms |
| passed | static file server > answers a matching If-None-Match with 304 | 16 ms |
| passed | static file server > serves the service worker uncached with root scope allowed | 7 ms |
| passed | static file server > gzips text assets for clients that accept it | 17 ms |
| passed | static file server > supports HEAD without a body | 8 ms |
| passed | static file server > redirects directories to their trailing-slash URL | 4 ms |
| passed | static file server > returns a 404 page for missing files | 3 ms |
