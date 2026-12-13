// access.js — the MCP key, and the folders programs may reach through Linecue.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative as pathRelative, resolve as pathResolve } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { writeAtomic } from "../files.js";
import { DATA, HERE, JOBS_DIR, conf, readJson, tm } from "./env.js";
import { log } from "./log.js";

// allowedRoots / inboxRoot come from DATA\config.json; the MCP key lives in DATA\secrets.json
// (generated on first start). An old settings.json beside the code is still read once as a fallback.
const SECRETS_FILE = join(DATA, "secrets.json");
// Without allowedRoots in config.json only the jobs folder is reachable (2026-12-10).
const DEFAULT_ROOTS = [JOBS_DIR];
// Defaults that differ between old and new installs are written into config.json once.
//   Old: installs from before 2026-12-10 listened on Tailscale. One that has secrets.json but no
//   "bind" is one of those: it gets "bind": "tailscale" (backup beside it), so updating never cuts
//   off a machine that is reached over Tailscale. No "lang" goes on meaning Chinese there.
//   New (no secrets.json yet, nor the settings.json of before it): only this computer, and pages in
//   the browser's language. Written down at the first start, or the second would take the install
//   for an old one.
(function settleDefaults() {
  if (conf.broken) return;
  const f = conf.file, fresh = !existsSync(SECRETS_FILE) && !existsSync(join(HERE, "settings.json"));
  const add = { ...("bind" in conf.raw ? {} : { bind: fresh ? "local" : "tailscale" }), ...(fresh && !("lang" in conf.raw) ? { lang: "auto" } : {}) };
  if (!Object.keys(add).length) return;
  if (fresh) {
    try { mkdirSync(DATA, { recursive: true }); conf.migrate(add); }
    catch (e) { log.warn("config: could not write " + f + " (" + e.message + "); using the defaults for a new install for this run"); }
    return;
  }
  try {
    if (existsSync(f)) writeFileSync(f + ".pre-bind-2026-12-10.bak", readFileSync(f));
    conf.migrate(add);
    log.info("config: kept the old defaults in " + f + " (" + Object.keys(add).join(", ") + ")");
  } catch (e) {
    log.warn("config: could not write " + f + " (" + e.message + "); using the old defaults for this run");
  }
})();
function loadSettings() {
  const legacy = readJson(join(HERE, "settings.json")) || {};
  const sec = readJson(SECRETS_FILE) || {};
  let token = sec.mcpToken || legacy.mcpToken;
  if (!token || String(token).length < 24) token = randomBytes(24).toString("hex");
  if (sec.mcpToken !== token) try { mkdirSync(DATA, { recursive: true }); writeAtomic(SECRETS_FILE, JSON.stringify({ ...sec, mcpToken: token }, null, 2)); }
  catch (e) { log.warn("could not write " + SECRETS_FILE + " (" + e.message + "): the MCP key will change at the next start"); }
  let roots = conf.get("allowedRoots").length ? conf.get("allowedRoots").slice()
    : Array.isArray(legacy.allowedRoots) && legacy.allowedRoots.length ? legacy.allowedRoots.slice() : DEFAULT_ROOTS.slice();
  roots = roots.map((r) => (isAbsolute(r) ? r : join(DATA, r)));
  // an old jobs path (e.g. Desktop\yt-srt\jobs) is replaced by the current one
  roots = roots.filter((r) => !/[\\/]jobs[\\/]?$/i.test(r) || pathResolve(r).toLowerCase() === pathResolve(JOBS_DIR).toLowerCase());
  if (!roots.some((r) => pathResolve(r).toLowerCase() === pathResolve(JOBS_DIR).toLowerCase())) roots.push(JOBS_DIR);
  return { mcpToken: token, allowedRoots: roots, inboxRoot: conf.path("inboxRoot") || legacy.inboxRoot };
}
export const SETTINGS = loadSettings();

export function authOk(req) {
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m) return false;
  const a = Buffer.from(m[1].trim()), b = Buffer.from(String(SETTINGS.mcpToken));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Every path argument must resolve inside one of the allowed roots. Comparison is
// case-insensitive (Windows) and done on resolved paths, so "..", mixed slashes and
// relative paths cannot escape.
export const ROOTS = SETTINGS.allowedRoots.map((r) => pathResolve(String(r)));
export function inRoots(p) {
  return ROOTS.some((root) => {
    const rel = pathRelative(root, p);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
}
export function guardPath(p, what) {
  if (typeof p !== "string" || !p.trim()) throw new Error(tm`缺少${what}路径`);
  if (/[\u0000]/.test(p)) throw new Error(tm`${what}路径不合法`);
  const r = pathResolve(p.trim());
  if (!isAbsolute(p.trim())) throw new Error(tm`${what}必须是完整路径(从盘符开始):${p}`);
  if (!inRoots(r)) throw new Error(tm`${what}不在允许的文件夹内:${r}。允许的根目录:${ROOTS.join(" ; ")}`);
  // also check the real path (junctions / symlinks)
  try { const real = realpathSync(r); if (!inRoots(real)) throw new Error(tm`${what}实际指向允许范围外:${real}`); } catch (e) { if (!/ENOENT/.test(e.code || e.message)) throw e; }
  return r;
}
