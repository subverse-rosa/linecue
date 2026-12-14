# Linecue: the full guide

Linecue was first called yt-srt. Its commands, program files and data folder still have that name.

For the short version see the [README](../README.md). For the code see [DEVELOPING.md](DEVELOPING.md).

- [Install, update, go back](#install-update-go-back)
- [Your own video and audio files](#your-own-video-and-audio-files)
- [Transcribing and checking](#transcribing-and-checking)
- [When YouTube pushes back](#when-youtube-pushes-back)
- [When downloads stop working](#when-downloads-stop-working)
- [Other devices](#other-devices)
- [Install it as an app](#install-it-as-an-app)
- [The editor on its own](#the-editor-on-its-own)
- [Interface language](#interface-language)
- [Settings in config.json](#settings-in-configjson)
- [Where things live](#where-things-live)
- [Commands](#commands)
- [Restarting](#restarting)
- [Running it in the background](#running-it-in-the-background)
- [Port already in use](#port-already-in-use)
- [Using it from Claude (MCP)](#using-it-from-claude-mcp)

---

## Install, update, go back

**The easy way:** unpack these files where they can stay (`C:\Linecue`, say) and double-click
`install.bat`. It puts **Linecue** in the Start menu and opens it. The first time, a page lists what is
missing, lets you choose between accuracy and speed, and downloads it with a progress bar. You can stop
and go on later. The same page is linked from Settings.

**On a PC that only opens the Linecue of another PC:** unpack the files there too, and run
`yt-srt.bat app -Open <address>` (the address you use in the browser, such as `100.x.y.z:8756`). Its
Start menu icon opens that Linecue, and says so when that PC cannot be reached. It downloads nothing, and
the files can go afterwards.

The icon starts Linecue if it is not running and opens it in a window of its own (Edge, else Chrome, else
the default browser). Closing the window stops nothing: transcribing goes on. `yt-srt.bat app off` removes
the icon. The program behind it is compiled on your PC from `launcher\yt-srt.cs` by the compiler that
comes with Windows.

With commands instead:

```
first time on a PC:   put these files in a folder, e.g. C:\Linecue
                      yt-srt.bat setup -DryRun  (optional: shows what it would download)
                      yt-srt.bat setup     (downloads into the data folder, asks two questions)
                      yt-srt.bat run       (foreground: check the startup lines, then Ctrl+C)
                      yt-srt.bat start
                      yt-srt.bat autostart (keepalive task at logon + every 5 min)
update:               yt-srt.bat update    (-DryRun to only look), or Settings > Updates
roll back:            yt-srt.bat rollback
```

### Updates

For a copy from the `Linecue-<version>.zip` of a GitHub release (not the "Source code" zip GitHub adds by
itself). Once a day Linecue asks GitHub for the newest release, and says so on the main page when there is
one; Settings can turn that off. It never installs by itself.

**Updating:** click *Update to …* on the main page or under *Updates* in Settings, on the PC that runs Linecue.
Then:

1. It downloads the zip and checks it against the SHA-256 GitHub publishes, then every file against the
   list in the release (`RELEASE.json`). Anything wrong: nothing is changed.
2. If an add-on in `private\` would not work with the new version, it asks first.
3. It waits until nothing is being transcribed, keeps the running version's files (with any change of
   yours) in `versions\` in the data folder, replaces the files and starts the new version.
4. If that does not answer within a minute, or the PC goes off half-way, the old version comes back by
   itself and Settings says why.

Only the program changes: jobs, subtitles, settings, models and `private\` stay. One earlier version is
kept; **Go back** in Settings or `yt-srt.bat rollback` returns to it. The checks show that a download is
complete and is what the repo's owner published. They cannot protect you if someone takes over that
GitHub account.

A copy from the source code is not updated this way: copy the new files over the old ones.

### What `setup` downloads

| piece | from | to | when |
|---|---|---|---|
| Bun (runs the server) | oven-sh/bun, latest release | `bin\bun.exe` | only if no `bun.exe` is found (in `bin\` or on PATH) |
| yt-dlp | yt-dlp/yt-dlp, latest release | `bin\yt-dlp.exe` | |
| ffmpeg + ffprobe | BtbN/FFmpeg-Builds, LGPL build | `bin\ffmpeg\` | only if they are not on PATH |
| Whisper, GPU | ggml-org/whisper.cpp, CUDA 12 build | `bin\whisper-gpu\` | only with an NVIDIA graphics card it can use: compute capability 5.0, 2 GB, driver 528 or newer (skip with `-Cpu`) |
| Whisper, CPU | ggml-org/whisper.cpp | `bin\whisper-cpu\` | always (the fallback if the GPU build won't start) |
| a model | huggingface.co/ggerganov/whisper.cpp | `models\ggml-<name>.bin` | if `models\` has none |

`yt-srt.bat setup` asks which model (`large-v3` about 3.1 GB, the default with 6 GB of graphics memory; `large-v3-turbo` 1.6 GB,
the default with 4 GB; `medium` 1.5 GB; `small` 0.5 GB, the default otherwise; `base` 0.15 GB, for old computers) and how to sign in to YouTube
(Firefox, a `cookies.txt` file, or without signing in), and saves that choice in `config.json`.
Answer ahead with `-Model <name>` and `-Login firefox|file|none`.

Every download is checked against the SHA-256 its publisher lists (GitHub for releases, Hugging
Face for models); a mismatch is deleted. Pieces already there are skipped, so running `setup`
again only fetches what is missing and resumes a broken download; `-Force` fetches everything
again. whisper.cpp attaches its Windows builds to its numbered build pre-releases (`b####`), not
to the `v1.x` releases, so `setup` takes the newest one that has them.

These come from their own projects under their own licences, and Linecue does not ship any of
them: `setup` fetches them from their publishers. If you pass on a folder that contains them,
their terms apply:

| piece | licence |
|---|---|
| whisper.cpp | MIT. The CUDA build also contains NVIDIA's cuBLAS, cuBLASLt and NVRTC DLLs, which come under NVIDIA's CUDA Toolkit licence |
| Whisper models | MIT (OpenAI's code and weights; the ggml conversions say the same) |
| Bun | MIT; it statically links JavaScriptCore/WebKit, which is LGPL-2 (see Bun's `LICENSE.md`) |
| yt-dlp.exe | GPLv3+ for the release executable, which bundles GPL code; yt-dlp's own source is Unlicense |
| ffmpeg | the LGPL build (no GPL-only libraries such as x264); see ffmpeg.org/legal.html |

You can also skip `setup` and point `config.json` at files you already have: `whisperDir` (a
folder with `whisper-cli.exe`; add `"whisperGpu": true` for a CUDA build), `modelsDir`, and
`binDir`.

`status` prints the address to open from the other PC:

```
watchdog : running (pid 12345)
server   : running (pid 12346)
address  : http://100.x.y.z:8756
health   : ok, up 41s, 0 running, 0 queued
```

## Your own video and audio files

On the main page choose files, or drop them anywhere on it, and press **Transcribe**. They are sent
to the PC running Linecue, up to 10 GB each, and become jobs like any link. A lost connection or a
restart only pauses the sending: it goes on by itself for about two minutes, after that when you
press the button again (within a day). Keep the page open and the phone awake meanwhile.

Only the sound Whisper hears (16 kHz mono, without loss) is kept, for transcribing again; the
uploaded file is deleted once that copy is made. An upload must leave 3 GB of the disk free.

On an Android phone with Linecue installed as an app (above, so from an https address), **Share →
Linecue** works for links and for files: the form is filled in, and you press Transcribe. iPhones
do not offer this to web apps; choose the file on the page instead.

## Transcribing and checking

**Language.** Auto-detect uses the first 30 seconds, which can go wrong when a
video opens with music or a different language. If you know the language, pick it
from the dropdown. Whisper's `--translate` flag is deliberately not used, so you always
get the source language.

**Subtitle rules.** The editor and the review check the subtitles as they are written: overlaps, gaps
that are too short or suspiciously long, more than two lines, repeated text, entries that are gone
too soon. What else counts depends on the language of the subtitles, which is worked out from the text:
Chinese has a width of 26 characters a line, at least 1.2 seconds, and its own punctuation rules; other
languages are told only when an entry is too long for two lines (84 letters; 36 characters in Japanese
and Korean) or shorter than 0.8 seconds.

**Models.** Any `ggml-*.bin` in `models\` shows up in the form. With none named (the form's
preselection, or an MCP call without `model`) Linecue uses the most accurate one installed that fits this PC:
`large-v3`, then `large-v3-turbo`, `large-v2`, `medium`, `small`… `distil-*` models are faster
at a small quality cost but have no DTW word timing. `*.en` models are English-only. To add one,
open the setup page from Settings and press **Get another model**, run `yt-srt.bat setup -Model <name>`, or download it from Hugging Face into `models\`.

**Graphics card.** The CUDA build of whisper-cli needs the CUDA 12 runtime DLLs (`cudart64_12.dll`,
`cublas64_12.dll`, `cublasLt64_12.dll`) beside it or on PATH; `setup` warns if the download did
not include them, and an NVIDIA driver recent enough for CUDA 12. The main page shows "Using the graphics card"
when it is in use.

If that build won't start, or finds no card it can use, Linecue uses the processor instead and says so. `large-v3` then needs several GB
of free memory and fails when there is too little, so fix the cause or pick a smaller model.

On the processor Whisper gets about one thread for each core (half the threads Windows shows, 4 to 16).
Only NVIDIA cards are used: whisper.cpp publishes no Windows build for AMD or Intel graphics. With one you
built yourself, set `whisperDir` and `"whisperGpu": true`.

**The captions checkbox.** Off by default. When on, it first checks whether the video
already has published or auto-generated captions and uses those, which takes about two
seconds instead of several minutes. Quality is uploader-dependent and generally below
large-v3, so leave it off when accuracy matters.

YouTube also publishes machine-translated caption tracks, which would defeat the point
of a source-language file. The picker prefers a track matching the video's own language
(from its metadata), or the language you selected. If only a translated track exists it
still uses it but says so in the log — then untick the box and let Whisper
do it.

**One job at a time.** large-v3 wants about 3 GB of VRAM, so extra submissions queue
rather than running in parallel; the UI shows queue position. Raise it with
*Transcribe at the same time* in Settings if your card can take it.

**A whole playlist, or several links.** Paste a playlist or channel link and press *Transcribe*: Linecue
lists its videos, you tick the ones you want, and they are done one after another. Videos you already
transcribed are marked and not ticked. Over 50 videos, nothing is ticked at first. Several separate links can
be pasted together too. At most 200 jobs can wait, and 500 videos of a playlist are listed. A private
playlist needs a *YouTube sign-in*. While a long list runs, *Do next* moves a waiting job to the front and
*Cancel waiting* stops the rest; with notifications on, there is one at the end instead of one per video.
Waiting jobs go on after a restart.

**Buttons on a job.** **Review** and **Edit** open the subtitles; **↓ .srt** and **↓ Package** save them. Under
**More** are the version with marks, the original video, transcribing again and deleting. A failed job has
**Retry**, with the same settings, also after a restart. **Cancel** stops a waiting or running job.

Deleting a job and *Clear finished* remove its files for good, after asking. Copy what you want to keep first.

**How long jobs are kept.** The newest 40; older ones are removed with their files when a
new job starts. A finished job that is next says so on its card. **More → Keep this job** (or *Keep* on
that line) protects it: it is then only removed by its own *Delete*, and does not count toward the 40.
Change *Jobs to keep* in Settings.

**Two devices, one set of subtitles.** If another page or device saved after you opened the editor,
saving stops and asks: open that version (your changes stay in this browser), or save yours (that
version is backed up). Earlier versions are in the job's `edits\` folder, or `run\rv-backups\` for
a review.

## When YouTube pushes back

**"Sign in to confirm you're not a bot"** — YouTube wants a signed-in session. Sign in to
YouTube in Firefox on the PC running Linecue, then choose Firefox on the failed job and try again. *YouTube sign-in*
on the main page sets it for new jobs.

**"Couldn't read that browser's cookies"** — Chrome and Edge encrypt their cookie store
with Windows **app-bound encryption**, which deliberately stops any other process
decrypting it. yt-dlp can't get past it and no flag fixes it. Your options, best first:

1. **Firefox** — doesn't use app-bound encryption, so `--cookies-from-browser firefox`
   works. Sign in to YouTube there; close Firefox if yt-dlp says the database is locked.
2. **cookie file** — export your youtube.com cookies in Netscape `cookies.txt` format with a
   browser extension you trust, and save the file as `cookies.txt` in the data folder. Linecue
   hands yt-dlp a copy (yt-dlp rewrites the file it is given) and deletes the copy once the
   download is done. Re-export when YouTube signs you out.
3. **Edge / Chrome** — left in the dropdown, but expect them to fail.

A private module can add other sources (an app that keeps its own signed-in session, say).
Cookie files are live YouTube sessions in plain text: keep the data folder private.

**HTTP 429 / Too Many Requests** — the IP is rate-limited. Nothing in the config fixes
this; the only cure is time. Wait 30–60 minutes and retry, and don't keep resubmitting
in the meantime, because each attempt extends the window. Cookies make it far less
likely to happen again, since signed-in requests get a much longer leash.

A 429 usually causes the bot-check message too, so if you see both, treat the 429 as
the real problem.

**"No supported JavaScript runtime could be found"** — this server passes
`--ignore-config`, so it supplies the runtime itself: `bin\deno.exe` if you've put one
there, then `bin\bun.exe`, then the Bun that is running the server. Seeing this warning means
none of them was found.

The job log shows the cookie and runtime choice on its first line, so you can confirm
what was actually used.

## When downloads stop working

YouTube changes its player every few weeks, and an old yt-dlp then fails with *"Signature
solving failed"* or *"n challenge"*. Update it with **Update yt-dlp** in
Settings (or `bin\yt-dlp.exe -U` on the PC). If updating alone doesn't help, put `deno.exe` (from denoland/deno releases,
`deno-x86_64-pc-windows-msvc.zip`) in `bin\` too: yt-dlp's preferred JS runtime is Deno.

The captions checkbox is also a useful escape hatch: fetching published captions doesn't
touch the signature or `n` challenges at all, so it keeps working even when format
extraction is broken.

## Other devices

At first only the PC it runs on can open Linecue. On the Devices page, *Who can open Linecue* changes that (after a
restart), and *Ask for a 6-digit code* below it says which devices must be paired first:

- **Tailscale devices need no pairing** (what *Recommended* means unless Linecue is open to your home network): they can use it directly at the Tailscale address, or through `tailscale serve` when signed in to your tailnet. Anything else — the home network, a tunnel, Tailscale Funnel — must be paired.
- **Every device must be paired** (what *Recommended* means when it is open to your home network): any device other than this PC must be paired first. On a device that already works (normally this PC), open Devices → *Get a code* for a 6-digit code (5 minutes, once). On the new device open an address shown there and enter it. The page says when the device is paired; rename or remove it there.

Requests through `tailscale serve` or a tunnel never count as this PC (they connect from this PC, but carry proxy headers). If you run another proxy or tunnel on this PC (for example cloudflared), choose pairing: such a proxy could pass on forged headers. A code dies after 5 wrong tries; one address gets 10 wrong tries per 10 minutes. Paired devices are kept in `<data>\devices.json` (only a hash of each device's key).

In `config.json` these are `"bind": "local"`, `"tailscale"` or `"all"` (or one address of this PC), and
`"devices": "trust-tailnet"` or `"pair"`. With Tailscale and MagicDNS you can also open Linecue by the PC's
name, `http://<computer>:8756`. If Tailscale is not running, only this PC can open it.

## Install it as an app

In Edge or Chrome, the Linecue page can be installed as an app: its own window, its own icon in
the Start menu and taskbar, and the subtitle editor as a shortcut on the icon. Open the page and choose
**Install** in the address bar (Edge: **⋯ → Apps → Install this site as an app**). It is the same
page, so it needs the server running, and updates with it.

Browsers install only from a secure address:

- **On the PC running Linecue:** `http://localhost:8756` (or `127.0.0.1`) works as it is.
- **From another device over Tailscale:** plain `http://100.x.y.z:8756` opens fine but cannot be
  installed. On the Linecue PC press *Turn on* under *Install on phones and get notifications* on the Devices
  page, then open the `https://<pc-name>.<tailnet>.ts.net` address it shows. The same by hand is `tailscale serve`. The target must be where Linecue listens:
  with `"bind": "tailscale"` it listens only on the Tailscale address, so run
  `tailscale serve --bg http://100.x.y.z:8756`; with `"local"` or `"all"`, `tailscale serve --bg 8756`.
  `tailscale serve --https=443 off` undoes it. On a phone, the browser's **Add to Home screen** does
  the same.

## The editor on its own

`editor-standalone.html` is the same subtitle editor as the server's, in one file. Open it in
Chrome, Edge or Firefox and drop in (or **Open files…**) an `.srt`, optionally the video or audio,
and optionally a `review.json`. Everything stays in that browser: nothing is uploaded, and it
works offline (`editor-standalone.en.html` is the English one; each links to the other). **↓ Save .srt as** saves `<name>.edited.srt`, plus `<name>.review.decisions.json` when
a review list is loaded. Unsaved work is kept as a draft in the browser and offered back when the
same file is opened again. It can be given to someone who only checks subtitles: they need no
install.

## Interface language

The pages, the review package, the MCP answers and the console come in Chinese or English.
`"lang"` in config.json picks it:

| `lang` | pages | MCP answers and console |
|---|---|---|
| not set | Chinese (installs from before there was a choice) | Chinese |
| `"auto"` (written at the first start of a new install) | the browser's language: Chinese if it prefers Chinese, else English | the system locale, the same way |
| `"zh"` / `"en"` | that language | that language |

The **EN** / **中文** link at the top of each page switches that browser and remembers it (a
cookie), whatever `lang` says. The field names in MCP answers (`说明`, `状态`, …) stay Chinese, so
programs reading them work in both languages.

## Settings in config.json

`settings-table.json` lists every setting `config.json` may hold. Language, YouTube sign-in, jobs to keep,
jobs at the same time and looking for updates take effect as soon as they are saved on the Settings page; the rest
(folders there; network on the Devices page) at the next start, and the page says when a restart is waiting. Editing `config.json` by hand also needs a restart.

A value that cannot be used is ignored and reported on the main page and in Settings. For `keepJobs`
that means no job is deleted. If `config.json` cannot be read at all, the defaults apply (so only
this PC can open Linecue) and nothing is saved over the file until it is repaired.

Environment variables, if you ever need them (they win over `config.json`):

| var | default |
|---|---|
| `PORT` | `8756` |
| `HOST` | from `bind` in config.json (default 127.0.0.1) |
| `YTSRT_DATA` | the data folder (see Where things live) |
| `YTSRT_MODELS` | `models\` in the data folder, or `modelsDir` in config.json |
| `KEEP_JOBS` | `40` |
| `MAX_CONCURRENT` | `1` |
| `COOKIE_BROWSER` | `cookieBrowser` in config.json, else `none` (the default selection in the form) |
| `AUTO_RELOAD` | `1` — set to `0` to stop reloading on file change |

## Where things live

| what | where |
|---|---|
| **the app** | the folder you extracted; Linecue runs from there |
| **data** | `bin\`, `models\`, `jobs\`, `run\`, `logs\`, `versions\` (the version before the last update), `config.json`, `secrets.json`, optional `cookies.txt` (see below) |
| **add-ons** | `private\` beside the app (or `modulesDir` in `config.json`): optional, see [MODULES.md](../MODULES.md) |

The data folder is found as: `YTSRT_DATA` environment variable → `C:\yt-srt-data` if it exists →
the app's own folder if it has a `jobs\` folder → `%LOCALAPPDATA%\yt-srt`
(`~/.local/share/yt-srt` elsewhere). `config.json` there overrides paths, the port and `bind`
(see `config.example.json`); `secrets.json` holds the MCP key (`mcpToken`, generated on first start).

## Commands

```
yt-srt.bat setup           one-time: download what it needs (-DryRun to preview)
yt-srt.bat start           start hidden, supervised
yt-srt.bat stop            stop everything
yt-srt.bat restart         stop, start, wait until it answers
yt-srt.bat status          running? address? recent log
yt-srt.bat logs            tail all three logs
yt-srt.bat run             foreground, no watchdog (debugging)
yt-srt.bat app             put Linecue in the Start menu ("app off" to undo; "app -Open <address>" for another PC's)
yt-srt.bat autostart       keep it up always ("autostart off" to undo)
yt-srt.bat update          get the newest release (-DryRun to only look)
yt-srt.bat rollback        back to the version before
yt-srt.bat keepalive       (used by the scheduled task; you won't call this)
```

Running `yt-srt.bat` with no argument shows status.

## Restarting

**Restart Linecue** is in Settings under *Advanced*, and works from any device that can open it. If a job is
running it asks whether to interrupt it or to wait. On the PC, `restart.bat` restarts at once,
also in the middle of a job, and shows the last lines of the error log if Linecue does not come back.

## Running it in the background

`yt-srt.bat start` launches the watchdog with no visible window and detaches it, so the
console you started it from can close while the server keeps running.

### Two layers

**The watchdog** keeps the *server* up. It's the process `start` launches, and it lives
as long as your login session does.

**Keepalive** keeps the *watchdog* up. It's a Windows scheduled task that runs at logon
and every 5 minutes, and starts Linecue if nothing is answering. Install it once:

```
yt-srt.bat autostart          (yt-srt.bat autostart off to remove)
```

With it, Linecue is there again after a reboot or a logout.

The task is registered with an S4U principal, so it runs without a visible window and
without storing your password. If your machine refuses S4U it falls back to an
interactive task and warns you that a window may flash every 5 minutes.

**A deliberate stop stays stopped.** `yt-srt.bat stop` writes `run\down.flag`, and
keepalive checks it before doing anything — so stopping doesn't turn into a fight with
the scheduler. `start` and `restart` clear the flag. `status` tells you when the flag is
set, so a "why won't it start" moment is one command away from an answer.

### What the watchdog does

- Restarts the server if the process dies.
- Also restarts it if it stops answering `/healthz` — three consecutive failed probes,
  checked every 20s after a 45s grace period. That catches a hung process, which a
  plain "is it running" check would miss.
- Backs off on crash loops: 5s, then doubling to a 2-minute ceiling, so a broken
  config doesn't spin the CPU. Resets once the server has stayed up two minutes.
- Refuses to start a second copy of itself.
- Logs to `logs\watchdog.log` (rotates at 2 MB). The server's console output goes to
  `logs\server.log` and `logs\server.err.log`; the run before is kept as `.1`.

### The server's log

`logs\yt-srt.log` is written by the server itself and survives restarts and crashes: starts,
every job's steps, changed settings (names only), paired and removed devices, refused requests,
and errors with their cause. At 2 MB it becomes `yt-srt.1.log`, up to `.4`. It contains video
links and titles, but no keys, cookies or pairing codes. Refused requests are logged five times
per address and kind in ten minutes, then only counted.

After an error nobody caught, the server writes it there, stops yt-dlp and whisper, and exits with
code 1; the watchdog starts it again and the interrupted job shows with Retry.

`stop` sets a flag the watchdog checks before restarting anything, so stopping actually
stops — it won't fight you. It also cleans up any `whisper-cli.exe` or `yt-dlp.exe`
left running from this folder.

### A restart interrupts a running transcription

Finished jobs survive: each writes a `meta.json` next to its `.srt`, and the server
reloads them on boot, so your download links still work after a restart. Waiting jobs go on by themselves. A job that was
*mid-transcription* when the server died can't be resumed — it comes back marked
`error: interrupted by a server restart`. Click *Retry*.

## Port already in use

Another program, or a second copy of Linecue, is using port 8756 when the log says `EADDRINUSE`. `yt-srt.bat stop`
stops every copy started from this folder and names the program that still holds the port. You can also choose another
port on the Devices page, under *Advanced*.

## Using it from Claude (MCP)

Linecue also serves an MCP endpoint at **`http://<address>:8756/mcp`** (Streamable HTTP,
stateless, JSON responses). It listens wherever the web UI does (`bind`).

**Key.** Every MCP request needs `Authorization: Bearer <key>`. The key is generated on first
start and stored in **`<data folder>\secrets.json`** as `mcpToken` (never in the repo). To change
it, edit the value (24+ characters) and restart Linecue. Requests without the right key get HTTP 401.

**Allowed folders.** Every path argument must resolve inside `allowedRoots` in `<data folder>\config.json`
(default: only this app's `jobs` folder). Paths are resolved first, so `..` tricks fail. No tool runs arbitrary commands.

**Tools** (JSON in, JSON out, Chinese `说明` in every result):

| tool | what it does |
|---|---|
| `transcribe_url(url, model?, language="zh", dtw=true)` | queue a YouTube URL → `job_id` (no `model` = the best one installed) |
| `transcribe_file(path, model, language, dtw, max_seconds?)` | queue a local video/audio file in an allowed folder → `job_id` |
| `read_playlist(url)` | the videos in a playlist or channel: link, title, length, whether already transcribed |
| `job_status(job_id)` / `list_jobs(limit)` | state, progress, error, review summary, links |
| `export_job(job_id, dest_dir)` | write the output pack into `dest_dir`; never overwrites (adds ` (2)`) |
| `open_review(srt_path, review_path?, media_path?)` | start a review session → editor link |
| `get_decisions(session_id \| srt_path)` | `<name>.edited.srt` + `<name>.review.decisions.json` written by the editor |
| `update_ytdlp()` | `bin\yt-dlp.exe -U`, returns old/new version |
| others | tools added by private modules (see MODULES.md) |

### Setting up another PC (Claude desktop app)

The server must listen where that PC can reach it (`"bind": "tailscale"`). That PC needs **Tailscale** (signed in to the same tailnet) and **Node.js** (for `npx`;
install the LTS from nodejs.org). Then add this to `claude_desktop_config.json`
(Claude → Settings → Developer → Edit Config), inside `"mcpServers"`:

```json
"yt-srt": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "http://<address>:8756/mcp", "--allow-http",
           "--header", "Authorization:${YTSRT_AUTH}"],
  "env": { "YTSRT_AUTH": "Bearer <key from secrets.json in the data folder>" }
}
```

Notes:
- `--allow-http` is required: mcp-remote refuses plain http to non-localhost addresses. Traffic
  still travels inside Tailscale's encrypted tunnel.
- The header is passed through an env variable because Windows splits arguments that contain
  spaces (`Authorization: Bearer …` would break).
- If `npx` isn't found on Windows, use `"command": "cmd"` and put `"/c", "npx"` first in `args`.
- Restart the Claude desktop app after editing; Linecue's tools then appear in the tools menu.
