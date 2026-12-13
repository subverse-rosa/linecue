# Private modules (add-ons)

Code for one install that does not belong in Linecue itself: borrowing another app's Whisper, a
login source, an MCP tool. Interface version: **1**.

Put a `.js` file in `private\` beside `yt-srt-server.js` (or the folder `modulesDir` in
`config.json` names). It is loaded when the server starts. A module runs with the server's full
rights, so use only code you trust.

```js
export const api = 1;                       // the interface version it was written for
export function register(app) {             // may be async; has 15 seconds
  app.addTool({
    name: "disk_free",
    title: "Free space",
    description: { zh: "数据夹所在硬盘的剩余空间", en: "Free space on the data folder's disk" },
    input: { unit: { type: "string", default: "GB", description: "GB or MB" } },
    run: async ({ unit }) => ({ ok: true, unit }),
  });
  return "free space";                      // optional: a word or two for Settings
}
```

A `.js` file without `register` is taken for a helper and left alone.

## What to count on

- **Version.** `api` must lie in the range in `server/module-api.json`; otherwise the module is
  switched off.
- **All or nothing.** If `register` throws or does not finish, nothing it added is used.
- **You can see it.** Modules that are on are listed in Settings. One that is off shows as a
  warning on the main page, in Settings and in `/healthz`; the log (`logs\yt-srt.log`) says why.
- **Faults stay inside.** An error in a label, a check or a login is logged, and Linecue goes on.
  An error in a tool is that tool's answer. An error in a timer or background task of your own
  still stops the server, as any unexpected error does.

Use only what is listed here. Anything else in Linecue may change without a new version.

## `app`

The `add...` functions and `setDefault` work only while `register` runs.

| | |
|---|---|
| `api` | the newest interface version this Linecue has |
| `paths` | `app` (the code), `data`, `bin`, `run` — full paths |
| `config` | `config.json` as it was at start, read-only; a module may have keys of its own there |
| `log(text)`, `warn(text)` | a line in the log |
| `busy()` | is a job running or waiting? |
| `requestRestart(why)` | restart when no job is running (needs the watchdog) |
| `loginFile(job, text)` | write a cookie file for yt-dlp; returns its path. Deleted after the download |
| `addWhisper({ dir, gpu, label }, { first })` | a folder with `whisper-cli.exe`. The first that exists is used; `gpu: false` ones also step in when the GPU one fails |
| `addFfmpeg(dir, { first })` | a folder with `ffmpeg.exe` and `ffprobe.exe` |
| `addJsRuntime(kind, exe)` | `"deno"` or `"bun"`, for yt-dlp; placed after the others of its kind |
| `addLogin({ id, label, args }, { first })` | a YouTube login source. `id`: small letters. `args(job)` returns yt-dlp options; `job` has `id`, `url` and `note(text)` |
| `addCheck(f)` | `f({ lang, login })` returns `null` or `{ sev: "warn" or "bad", text }`, shown on the main page. Called often, so keep it quick |
| `addTool({ name, title, description, input, run })` | an MCP tool. `input`: name → `{ type: "string", "number" or "boolean", description, default, optional }`. `run(args)` returns an object |
| `setDefault(key, text)` | a value for `inboxRoot`, `modelsDir` or `cookies` (a login id) when `config.json` has none; returns whether it is used now. The first module to offer one wins |

`{ first: true }` puts an entry before Linecue's own instead of after them. Text for people
(`label`, `title`, `description`, `text`) is a string, `{ zh, en }`, or a function of the language.

## `private\launcher.ps1`

Not a module and without a version: `yt-srt.ps1` runs it at every start if it is there. It may
define `Find-PrivateBun` (returns the path of a `bun.exe`, or `$null`; used when `bin\` has none)
and `Do-PrivateSetup` (then `setup` runs it; `setup -Public` runs the normal one). If it fails it is
skipped.

## Changing the interface

Raise `newest` in `server/module-api.json` for every addition, and `oldest` as well when something
in the table is removed or works differently. Add a line here:

| version | what changed |
|---|---|
| 1 | first version (2026-12-13) |
