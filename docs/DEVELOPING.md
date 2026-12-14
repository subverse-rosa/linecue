# Linecue: for developers

How the code is laid out, tested and released. For using Linecue see [the guide](GUIDE.md).

## Files

| | |
|---|---|
| **`install.bat`** | double-click once: puts Linecue in the Start menu and opens it |
| `launcher\` | the Start menu program: `yt-srt.cs`, compiled on the PC by `yt-srt.bat app`, and its icon |
| **`yt-srt.bat`** | every command — setup, start, stop, restart, status, logs, autostart |
| **`restart.bat`** | stops Linecue and starts it again |
| `yt-srt.ps1` | all the logic, including the watchdog |
| `yt-srt-server.js` | starts the server; its parts are in `server\` |
| `server\routes.js`, `router.js` | every address the server answers, in one table, behind one entrance that checks the host, the device and the language first |
| `server\playlist.js` | reading what is in a playlist or channel |
| `server\jobs.js`, `pipeline.js` | the job list and queue; one job from link to subtitles |
| `server\events.js` | `/api/events`: tells the open pages when something changes, over one connection per page |
| `server\engine.js` | whisper, the models, ffmpeg, yt-dlp, the login sources, and the checks that report what is missing |
| `errors.js`, `server\log.js` | everything that can go wrong in a request, with its code; the log file |
| `limits.js` | how large a request may be, how often one device may ask, how long the queue may get |
| `server\setup.js` | the first-run page that downloads what is missing (it runs `yt-srt.ps1 setup`) |
| `server\update.js`, `script.js` | new versions from GitHub releases; running `yt-srt.ps1` from the server |
| `server\update-page.js` | the page script for updating, used by the main page and Settings |
| `server\hardware.js` | what this PC can do: its graphics card, memory and processor, and which model suits them |
| `server\watchdog.js` | after an update, replaces a watchdog that still runs the older `yt-srt.ps1` |
| `server\env.js`, `access.js` | where things are on this computer; the MCP key and the allowed folders |
| `server\reviews.js`, `mcp-tools.js`, `home.js`, `modules.js` | review sessions and the inbox; what MCP can do; the main page; private modules |
| `subtitles.js` | reading an .srt, and the subtitle rules (also used inside the editor) |
| `lowconf.js` | how sure Whisper was: what is worth listening to in a job |
| `server\report-page.js`, `pack.js`, `audio.js` | the Review page; the download package; a job's sound |
| `editor.js` | the subtitle editor |
| `guard.js` | which requests are accepted and where the server listens (see below) |
| `files.js` | `writeAtomic`: every save goes to a temporary file first and then replaces the old one, so a crash or power cut never leaves half a file |
| `ui.js` | the look every page shares: colours, fonts, buttons, cards (change a colour here and it changes everywhere). The page shell is `pageShell` in `webapp.js` |
| `settings-table.json`, `config.js` | every setting in one table (default, limits, environment variable, who may change it, whether it needs a restart), and the code that reads, checks and saves `config.json`. `yt-srt.ps1` reads the same table; `config.example.json` is made from it by `bun scripts/build-config-example.mjs` |
| `settings.js`, `devices.js` | the Settings page and the Devices page (who can open Linecue, pairing). Their shared fields and save bar are `server/settings-form.js`; the https address is `server/tailscale.js` |
| `webapp.js`, `icons\` | the app manifest and icons, so a browser can install Linecue as an app |
| `i18n.js`, `i18n-en.tsv` | the English interface: the Chinese text stays in the code, `i18n-en.tsv` gives its English. `bun scripts/i18n-check.mjs` lists Chinese with no English |
| `mcp.bundle.js` | the MCP endpoint, official SDK bundled in. Source: `mcp\mcp.js` (`cd mcp && bun install && bun run build`) |
| `mcp.bundle.LICENSES.txt` | licences of the packages bundled into `mcp.bundle.js` (all MIT, ISC or BSD-3-Clause); `bun run build` rewrites it (`mcp\notices.mjs`) |
| `tests\` | `bun tests/run-all.mjs` runs every test (see Tests) |
| **`editor-standalone.html`**, `editor-standalone.en.html` | the subtitle editor as one file, no server needed, in Chinese and in English. Rebuilt by `bun scripts/build-standalone-editor.mjs` |
| `scripts\export-public.mjs` | copy what may be published (not `private\`) to a folder and check it for personal names, paths and addresses |

## Add-ons

**Private modules.** Every `*.js` in `private\` that exports `api` and `register(app)` is loaded at
start. It can add Whisper builds, ffmpeg, a JS runtime, YouTube logins, checks, MCP tools and a few
defaults: an adapter that borrows another app's Whisper engine, say. [MODULES.md](../MODULES.md) is
the reference. A module written for another version of the interface, or one that fails to load, is
switched off and the main page says so; the server still starts. `private\launcher.ps1`, if
present, can add to `yt-srt.ps1` (also in MODULES.md).

## Changing the code

The server watches its `.js` files (beside `yt-srt-server.js` and in `server\`) and restarts when one changes,
after any job that is running. `AUTO_RELOAD=0` turns that off. It exits with code 0 to say that this was
deliberate; the watchdog then starts it at once, and waits longer each time only after a crash.

After changing `editor.js` or `subtitles.js`, rebuild the standalone editor: `bun scripts/build-standalone-editor.mjs`.

To change or add English: edit `i18n-en.tsv` (one line per text, Chinese, a tab, English; write a
space at either end as `␣`), then run `bun scripts/i18n-check.mjs`. It lists Chinese in the code
with no English and English that would break a page (quotes, backticks, `< > { }`).

## Tests

`bun tests/run-all.mjs` runs everything and prints one line per part:

- `tests/guard-test.mjs`, `tests/trust-test.mjs`: the host check and who counts as this PC / your tailnet / other (no server).
- `tests/files-test.mjs`: saving is all or nothing, also when the program is killed in the middle or another program has the file open (no server).
- `tests/config-test.mjs`: the settings table, reading and saving `config.json` (typos, a broken file, environment variables), and the same rules in `yt-srt.ps1` (no server).
- `tests/router-test.mjs`: how an address finds its handler (no server).
- `tests/ui-test.mjs`: no page has its own copy of the shared colours, escaping or page shell, and every CSS variable used exists (no server).
- `scripts/i18n-check.mjs`: every Chinese string in the code has an English entry, and no entry is unused.
- `tests/setup-test.mjs` (Windows): the first-run page and the Start menu program, on a temporary copy that gets stand-in downloads from the test itself. Puts nothing in the Start menu. About a minute.
- `tests/update-test.mjs` (Windows): updating, going back, a release that does not start, wrong checksums and a swap that was cut off, on a temporary install with its own watchdog and stand-in releases. About 4 minutes.
- `tests/smoke-test.mjs [zip]` (Windows): the finished download, as a stranger would use it: unpacks the zip, starts it with nothing installed and again as after setup, and opens every page and link in both languages. Without a zip it makes one from the last commit. `scripts/build-release.mjs` runs it on every release. About half a minute.
- `tests/subtitles-test.mjs`: which subtitle rules hold for which language.
- `tests/server-test.mjs`: starts the real server on an empty temporary data folder with stand-in tools (`tests/fixtures/stub-tool.mjs`, compiled once into `%TEMP%\yt-srt-test-stub\`; no network, no Whisper). It runs a job from link to subtitles, loads every page in Chinese and English, checks Settings and pairing, the host check, `/mcp`'s key, and that secrets and `cookies.txt` are never served. With Edge installed it also opens every page headless and fails on any console error. Private modules are not loaded: it tests the public core. About 30 seconds.

Run it before every commit that touches the server or the pages.

## Where it listens, and which requests it accepts

**Binding.** `bind` in `config.json` chooses where it listens: `"local"` (the default:
127.0.0.1, only this computer), `"tailscale"` (your Tailscale address in `100.64.0.0/10`;
falls back to localhost if Tailscale isn't up), `"all"` (every interface, e.g. the LAN),
or a literal address. `HOST` overrides it.

**Request checks (`guard.js`).** The web pages and `/api/*` have no password, so every
request must name this machine in its `Host` header (localhost, the bound or Tailscale
address, this computer's name, a one-word LAN/MagicDNS name, `*.ts.net`, or a name in
`allowedHosts`) — this stops DNS rebinding. Anything that changes state, and every
`/api/` GET, must come from Linecue's own pages (`Origin` / `Sec-Fetch-Site`), so another
website open in your browser cannot drive it. Programs that send neither header (curl,
the MCP client) pass; `/mcp` still needs its key. Test: `node tests/guard-test.mjs`.
Devices inside your tailnet can still open the pages: limit that with Tailscale ACLs.

With `"bind": "tailscale"` you can also reach it by machine name — `http://<computer>:8756` — if you have MagicDNS on.

### What the API answers when something goes wrong

Every refusal from `/api/...` has the same shape, and an HTTP status of 400 or more:
`{ "ok": false, "error": "text in your language", "code": "no_job" }`. The codes are listed in
`errors.js` and stay the same; the texts may change. (`/mcp` follows the MCP protocol instead.)

## Making a release

Commit, then `bun scripts/build-release.mjs 1.2.3 --repo owner/name <empty folder>`.
It stops at personal traces, makes the zip, and prints the `gh release create` command; it publishes
nothing. The repo must be public: Linecue asks GitHub without signing in.
