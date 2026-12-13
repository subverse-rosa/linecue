// watchdog.js — replaces a watchdog that still runs an older yt-srt.ps1.
//
// An update replaces yt-srt.ps1 on disk, but the watchdog that is already running keeps what it
// read when it started. A watchdog tells the server which version it is (YTSRT_WATCHDOG, the
// script's SHA-256; one from before 2026-12-13 says nothing). When that is not the file beside us, and no job is running, `yt-srt.ps1
// refresh` stops this server and the old watchdog and starts a new one. Tried once per version
// of the script, so a failure cannot become a loop.
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { writeAtomic } from "../files.js";
import { HERE, RUN_DIR, readJson } from "./env.js";
import { busy, restartPending } from "./jobs.js";
import { log } from "./log.js";

const script = join(HERE, "yt-srt.ps1");
const hash = () => createHash("sha256").update(readFileSync(script)).digest("hex").toUpperCase();
// Is the watchdog that started us older than the script on disk? (For when there is one.)
export function watchdogIsOld() {
  try { return process.platform === "win32" && process.env.YTSRT_WATCHDOG !== hash(); } catch { return false; }
}

// supervised: whether there is a watchdog. The oldest ones do not set YTSRT_SUPERVISED, so the
// server also looks for the process (yt-srt-server.js).
export function refreshWatchdog(supervised) {
  const note = join(RUN_DIR, "watchdog-refresh.json");
  if (!supervised || !existsSync(script) || !watchdogIsOld()) return;
  const want = hash();
  if (readJson(note)?.script === want) return log.warn("the watchdog still runs an older yt-srt.ps1; replacing it was tried before. Run: yt-srt.bat restart");
  const timer = setInterval(() => {
    if (busy() || restartPending) return;
    clearInterval(timer);
    try {
      if (hash() !== want) return;                        // updated again: the next start sees to it
      writeAtomic(note, JSON.stringify({ script: want, at: new Date().toISOString() }));
      log.info("replacing the watchdog: yt-srt.ps1 is newer than the one running");
      Bun.spawn(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "refresh"],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    } catch (e) { log.error("could not replace the watchdog", e); }
  }, 5000);
}
