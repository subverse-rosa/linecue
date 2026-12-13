#!/usr/bin/env bun
// Linecue — YouTube link in, source-language .srt out. This file starts the server; the parts are
// in server\:
//   env.js        where things are, and the settings       engine.js    whisper, models, yt-dlp, logins
//   access.js     the MCP key and the allowed folders      jobs.js      the job list, the queue, restarts
//   pipeline.js   one job, from link to subtitles          reviews.js   review sessions and the inbox
//   mcp-tools.js  what MCP can do                          home.js      the main page
//   routes.js     every address, and the checks before it  router.js    finds a route
//   events.js     tells open pages what changed            modules.js   private modules
//   legacy.js     old supervisors                          log.js       the log file
//   uploads.js    files sent from a browser, in parts
//   setup.js      the first-run page: downloads what is missing
//   update.js     new versions from GitHub releases   script.js   runs yt-srt.ps1
//   watchdog.js   replaces a watchdog that runs an older yt-srt.ps1
// Runs on Bun. Listens on 127.0.0.1 unless config.json says otherwise ("bind"; see guard.js).
import { existsSync, mkdirSync, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { bindAddress, isTailscaleIp } from "./guard.js";
import { createSettings, requestClient, requestKind } from "./settings.js";
import { createDevices } from "./devices.js";
import { writeAtomic } from "./files.js";
import { MAX_BODY } from "./limits.js";
import { refreshWatchdog, watchdogIsOld } from "./server/watchdog.js";
import { BOOT, DATA, HERE, JOBS_DIR, PORT, RUN_DIR, baseUrl, conf, serverLang, web } from "./server/env.js";
import { ENGINE, YTDLP, cookieLabel, defaultCookies, depProblems, depsCache, ffmpegDir, hasFf, healthList, jsRuntimeArgs, modelDir, sweepCookies, whisperExe } from "./server/engine.js";
import { SETTINGS } from "./server/access.js";
import { busy, jobs, pumpQueue, requestRestart, restoreJobs, setRunner, stopPrograms } from "./server/jobs.js";
import { runJob } from "./server/pipeline.js";
import { mcpTools } from "./server/mcp-tools.js";
import { MODULES, loadModules, modulesRow } from "./server/modules.js";
import { killLegacySupervisors } from "./server/legacy.js";
import { releaseVersion, watchUpdates } from "./server/update.js";
import { sweepUploads } from "./server/uploads.js";
import { createHandler } from "./server/routes.js";
import { LOG_FILE, log, oneLine } from "./server/log.js";

// An error nobody caught leaves the server in an unknown state: write it down and stop. The
// watchdog starts it again; jobs that were running are listed as interrupted, with Retry.
let stopping = false;
function crash(what, e) {
  if (stopping) return;
  stopping = true;
  log.error(`${what} — stopping`, e);
  try { stopPrograms(); } catch {}
  process.exit(1);
}
process.on("uncaughtException", (e) => crash("unexpected error", e));
process.on("unhandledRejection", (e) => crash("unexpected error in the background", e));

setRunner(runJob);
await loadModules();

const legacy = killLegacySupervisors();
if (legacy.killed.length) {
  log.info(`cleanup: stopped ${legacy.killed.length} legacy supervisor(s) — pid ${legacy.killed.join(", ")}`);
  // If one of them was our own parent we are now unsupervised. Step aside so the
  // current watchdog's server can take the port — but only if one actually exists.
  if (legacy.killed.includes(process.ppid) && legacy.others > 0) {
    log.info("this server was started by one of them; exiting so the current watchdog takes over");
    process.exit(0);
  }
}

// Started by yt-srt.ps1's watchdog (which brings it back after a restart)?
const SUPERVISED = process.env.YTSRT_SUPERVISED === "1" || legacy.others > 0;

const settingsUi = createSettings({
  dataDir: DATA, appDir: HERE, conf, supervised: SUPERVISED, release: releaseVersion,
  cookies: (lang = serverLang()) => ENGINE.cookies.map((c) => ({ id: c.id, label: cookieLabel(c, lang) })),
  health: async (lang) => [...await healthList(lang, SUPERVISED, SUPERVISED && watchdogIsOld()), ...modulesRow(lang)], busy, defaultCookies,
  // "live" settings take effect here; the rest are read where they are used
  applied: (keys) => { log.info("settings changed: " + keys.join(", ")); depsCache.clear(); if (keys.includes("maxConcurrent")) pumpQueue(); },
  requestRestart: (why) => requestRestart(why),
  mcp: () => ({ url: baseUrl() + "/mcp", token: String(SETTINGS.mcpToken || "") }),
  updateYtdlp: () => mcpTools.update_ytdlp(),
});

mkdirSync(JOBS_DIR, { recursive: true });
mkdirSync(RUN_DIR, { recursive: true });
restoreJobs();
setTimeout(pumpQueue, 3000);      // what was waiting goes on, once the server is up

const host = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal && isTailscaleIp(a.address))?.address || null;
const bindHost = bindAddress(conf.get("bind"), host);
const GUARD = { bound: bindHost, tailscaleIp: host, machine: os.hostname(), extra: conf.get("allowedHosts") };

// Other devices (devices.js): listening only here or on Tailscale trusts the tailnet; listening on
// the whole network means pairing. config.json "devices" ("trust-tailnet" | "pair") overrides.
const DEVICE_MODE = conf.get("devices") ? conf.get("devices")
  : (bindHost === "127.0.0.1" || bindHost === "::1" || (host && bindHost === host)) ? "trust-tailnet" : "pair";
const devicesUi = createDevices({
  dataDir: DATA, conf, supervised: SUPERVISED, mode: () => DEVICE_MODE, port: PORT, bindHost, tailscaleIp: host,
  kind: (req) => requestKind(req, web.server),
  client: (req) => requestClient(req, web.server),
  log: (text) => log.info(oneLine(text)),
  tailscaleExe: () => Bun.which("tailscale") || ["C:\\Program Files\\Tailscale\\tailscale.exe"].find((f) => existsSync(f)) || null,
});

const handle = createHandler({ guard: GUARD, server: () => web.server, settingsUi, devicesUi, supervised: SUPERVISED });

try {
  web.server = Bun.serve({ port: PORT, hostname: bindHost, idleTimeout: 240, maxRequestBodySize: MAX_BODY, fetch: handle });
} catch (e) {
  if (e?.code === "EADDRINUSE") {
    log.error(`port ${PORT} is already in use — another Linecue is still running`);
    console.error("  Fix it with:   yt-srt.bat stop     (then start again)");
    console.error("  Or run on a different port:   set PORT=8757");
    console.error("");
    process.exit(2);
  }
  throw e;
}

try {
  writeAtomic(join(RUN_DIR, "server.json"), JSON.stringify(
    { host: web.server.hostname, port: web.server.port, pid: process.pid, started: BOOT }, null, 2));
} catch {}
refreshWatchdog(SUPERVISED);
watchUpdates(SUPERVISED);
sweepUploads();
sweepCookies();   // only once the port is ours: no other Linecue is using this run folder

// ---------------------------------------------------------- auto-reload
// Restart when the code changes (AUTO_RELOAD=0 turns it off). Watches the folders rather than the
// files: an editor or a file transfer usually replaces a file, which silently breaks a watch
// bound to the old one. Modification times tell a real change from a file that was only touched.
if (process.env.AUTO_RELOAD !== "0") {
  const folders = [HERE, join(HERE, "server")];
  const times = () => folders.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".js")).sort().map((f) => { try { return f + statSync(join(d, f)).mtimeMs; } catch { return f; } })).join();
  let timer = null;
  try {
    let seen = times();
    for (const d of folders) watch(d, (evt, name) => {
      if (!name || !name.toLowerCase().endsWith(".js")) return;
      clearTimeout(timer);
      timer = setTimeout(() => {               // debounce: several files, or one written in parts
        let now;
        try { now = times(); } catch { return; }
        if (now === seen) return;
        seen = now;
        requestRestart(name + " changed on disk");
      }, 800);
    }).on("error", (e) => log.warn("no longer watching the code for changes: " + e.message));
    console.log("  reload:  watching the code for changes");
  } catch {
    console.log("  reload:  unavailable (could not watch the folder)");
  }
}

log.info(`started: ${baseUrl()} · pid ${process.pid} · ${SUPERVISED ? "with" : "no"} watchdog · ${jobs.size} jobs`);
console.log("");
console.log("  Linecue is running");
console.log(`  →  ${baseUrl()}`);
if (bindHost === "127.0.0.1") {
  console.log("");
  console.log("  Only this computer can open it" + (conf.get("bind") === "tailscale" ? " (no Tailscale address found)." : "."));
  console.log('    To reach it from your other devices, set "bind": "tailscale" (or "all" for the LAN) in config.json.');
}
console.log(`  models:  ${modelDir()}`);
const _w = whisperExe();
console.log(`  whisper: ${_w ? _w.exe + (_w.gpu ? "  [GPU]" : "  [CPU]") : "MISSING — see the setup page"}`);
console.log(`  yt-dlp:  ${existsSync(YTDLP) ? YTDLP : "MISSING — see the setup page"}`);
console.log(`  ffmpeg:  ${hasFf(ffmpegDir()) ? ffmpegDir() : "MISSING"}`);
console.log(`  js rt:   ${jsRuntimeArgs()[1] || "NONE"}`);
for (const d of depProblems()) log.warn(d.msg);
console.log(`  jobs:    ${jobs.size} restored · max ${conf.get("maxConcurrent")} concurrent`);
console.log(`  log:     ${LOG_FILE}`);
console.log(`  private: ${MODULES.map((m) => m.file + (m.on ? "" : " (off)")).join(", ") || "none"}`);
console.log("");
