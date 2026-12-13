// update.js — new versions from GitHub releases, and the way back.
//
// Only for a copy that came from a release: RELEASE.json beside the server (written by
// scripts/build-release.mjs) says which repo and version it is. A source folder, or a copy filled by
// a private `deploy`, has no such file and none of this shows.
//
// Looking is done here, at most once a day by itself ("updates": "off" stops that). Everything else
// is yt-srt.ps1's job: `update -Get` downloads and checks, `update-now` swaps the files. The swap
// stops this server, so its result is read from run\update.json by the next one.
//   GET  /api/update           { version, newer, notes, page, checked, previous, phase, got, size, problem, off, last }
//   POST /api/update/check     look now
//   POST /api/update/install   { anyway }   only on this PC; anyway: although add-ons will be switched off
//   POST /api/update/back      only on this PC
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../files.js";
import { Problem } from "../errors.js";
import { DATA, HERE, RUN_DIR, conf, readJson } from "./env.js";
import { busy, changed, restartPending } from "./jobs.js";
import { MODULES, fits } from "./modules.js";
import { lines, powershell } from "./script.js";
import { log } from "./log.js";

const DAY = 86400000, VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/, REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const newerThan = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number), i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] > y[i]; };

const release = (() => {
  const r = existsSync(join(HERE, "DEPLOYED.json")) ? null : readJson(join(HERE, "RELEASE.json"));
  return r && VERSION.test(r.version) && REPO.test(r.repo) ? { version: r.version, repo: r.repo } : null;
})();
export const releaseVersion = release?.version || "";

// What the last look found, kept over restarts: { at, version, notes }
const SEEN = join(RUN_DIR, "update-check.json");
let seen = null;
const found = () => (seen ??= readJson(SEEN) || {});
const newer = () => { const v = found().version; return release && VERSION.test(v || "") && newerThan(v, release.version) ? v : ""; };
const last = () => { const s = readJson(join(RUN_DIR, "update.json")); return s && ["done", "failed"].includes(s.state) ? s : null; };
// For the main page: a newer version, unless it was already tried here and left again.
export function updateNews() {
  const v = newer(), l = v && last();
  return v && !(l && (l.state === "failed" ? l.to : l.from) === v) ? v : "";
}

let looking = null;
function check() {
  return looking ??= (async () => {
    try {
      const r = await fetch(`https://api.github.com/repos/${release.repo}/releases/latest`, { headers: { "user-agent": "yt-srt", accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok && r.status !== 404) throw new Error("GitHub answered " + r.status);
      const j = r.ok ? await r.json() : {}, version = String(j.tag_name || "").replace(/^v/, "");       // 404: no release yet
      seen = { at: Date.now(), version: VERSION.test(version) ? version : "", notes: String(j.body || "").slice(0, 4000) };
      try { writeAtomic(SEEN, JSON.stringify(seen)); } catch {}
      changed();
    } finally { looking = null; }
  })();
}
let supervised = false;                  // without a watchdog nothing would start the new version
export function watchUpdates(withWatchdog) {
  supervised = withWatchdog;
  if (!release) return;
  const look = () => { if (conf.get("updates") !== "off" && !(Date.now() - (found().at || 0) < DAY)) check().catch((e) => log.warn("could not look for a new version: " + e.message)); };
  setTimeout(look, 20000); setInterval(look, 3600000);
}

// The version to go back to: kept by the last update, and older than this one.
function previous() {
  const dir = join(DATA, "versions");
  try {
    return readdirSync(dir).filter((v) => VERSION.test(v) && newerThan(release.version, v) && existsSync(join(dir, v, "kept")))
      .sort((a, b) => (newerThan(a, b) ? -1 : 1))[0] || "";
  } catch { return ""; }
}
// Add-ons that version would switch off.
function misfits(version) {
  const range = readJson(join(DATA, "versions", version, "server", "module-api.json"));
  return range ? MODULES.filter((m) => m.on && fits(m.api, range)).map((m) => m.file) : [];
}

let run = null;        // { phase: "getting" | "ask" | "waiting" | "swapping" | "failed", to, proc, part, size, said, problem, off }
const going = () => !!run && ["getting", "waiting", "swapping"].includes(run.phase);
function state() {
  let got = 0;
  if (run?.phase === "getting" && run.part) try { got = statSync(run.part).size; } catch { got = run.size || 0; }
  const v = newer(), l = last();
  return { version: release.version, newer: v, notes: v ? found().notes || "" : "", page: v ? `https://github.com/${release.repo}/releases/tag/v${v}` : "",
    checked: found().at || 0, previous: previous(), phase: run?.phase || "", to: run?.to || "", got, size: run?.size || 0,
    problem: run?.problem || "", off: run?.off || [], last: l && { state: l.state, from: l.from, to: l.to, why: l.why, at: l.at } };
}

async function get(me) {
  const p = powershell(["update", "-Get", "-Progress"]);
  const hear = (l) => {
    if (!l.startsWith("@@ ")) { if (l.trim()) me.said.push(l.trim()); return; }
    try { const s = JSON.parse(l.slice(3)); if (s.part) { me.part = s.part; me.size = s.size; } if (s.version) me.to = s.version; } catch {}
  };
  const [, , code] = await Promise.all([lines(p.stdout, hear), lines(p.stderr, hear), p.exited]);
  if (code || !VERSION.test(me.to)) throw new Error(me.said.slice(-4).join("\n") || "?");
}
// Once nothing is being transcribed: the swap, which stops this server.
function swap(me) {
  me.phase = "waiting"; changed();
  const tryNow = async () => {
    if (busy() || restartPending) return;
    clearInterval(timer);
    me.phase = "swapping"; changed();
    log.info(`update: changing ${release.version} to ${me.to}`);
    const before = last()?.at;
    try { await powershell(["update-now", me.to, "-Detach"]).exited; } catch (e) { log.error("update", e); }
    setTimeout(() => {                                     // still here: it did not come to it
      me.phase = "failed"; const l = last();
      me.problem = (l && l.at !== before && l.why) || "the files were not changed"; changed();
      log.warn("update: " + me.problem);
    }, 60000);
  };
  const timer = setInterval(tryNow, 1000);
  tryNow();
}
async function install(anyway) {
  if (going()) return;
  if (!supervised) throw new Problem("no_watchdog");
  if (run?.phase === "ask" && anyway) return swap(run);
  const me = run = { phase: "getting", to: "", part: "", size: 0, said: [], problem: "", off: [] };
  changed();
  get(me).then(() => {
    me.off = misfits(me.to);
    if (me.off.length && !anyway) { me.phase = "ask"; changed(); } else swap(me);
  }).catch((e) => { me.phase = "failed"; me.problem = e.message; log.warn("update: " + e.message.replace(/\s+/g, " ")); changed(); });
}
function back() {
  if (going()) return;
  if (!supervised) throw new Problem("no_watchdog");
  const to = previous();
  if (!to) throw new Problem("no_earlier");
  run = { phase: "waiting", to, part: "", size: 0, said: [], problem: "", off: [] };
  swap(run);
}

// -> Response or null
export async function updateRoute(req, p, local, body) {
  if (p !== "/api/update" && !p.startsWith("/api/update/")) return null;
  if (!release) throw new Problem("not_found");
  const answer = () => Response.json({ ok: true, ...state() }, { headers: { "cache-control": "no-store" } });
  if (p === "/api/update" && req.method === "GET") return answer();
  if (req.method !== "POST") return null;
  if (p === "/api/update/check") {
    try { if (!(Date.now() - found().at < 3000)) await check(); } catch (e) { throw new Problem("no_github", {}); }
    return answer();
  }
  if (!local) throw new Problem("this_pc_only");
  if (p === "/api/update/install") { await install((await body()).anyway === true); return answer(); }
  if (p === "/api/update/back") { back(); return answer(); }
  return null;
}
