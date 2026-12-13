// reviews.js — review sessions (a subtitle, its review list and its media, opened in the editor)
// and the inbox the main page lists.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve as pathResolve } from "node:path";
import { writeAtomic } from "../files.js";
import { RUN_DIR } from "./env.js";
import { log } from "./log.js";
import { ROOTS, SETTINGS, inRoots } from "./access.js";

const MEDIA_EXT = /\.(mp4|mkv|webm|mov|m4v|avi|mp3|m4a|wav|aac|ogg|opus|flac|wma)$/i;
const RV_FILE = join(RUN_DIR, "review-sessions.json");
export let rvSessions = {};
try { rvSessions = JSON.parse(readFileSync(RV_FILE, "utf8")); } catch {}
export function saveRv() { try { mkdirSync(RUN_DIR, { recursive: true }); writeAtomic(RV_FILE, JSON.stringify(rvSessions, null, 1)); } catch (e) { log.warn("could not save the review list: " + e.message); } }
export function stemOf(srtPath) { return basename(srtPath).replace(/\.srt$/i, ""); }
export function outPaths(srtPath) {
  const d = dirname(srtPath), st = stemOf(srtPath);
  return { edited: join(d, st + ".edited.srt"), decisions: join(d, st + ".review.decisions.json") };
}
export function findMedia(srtPath, review) {
  const dirs = [dirname(srtPath), dirname(dirname(srtPath))];
  const hint = review && (review.media_hint || (review.meta && review.meta.media_hint));
  const hints = [].concat(hint || []).flatMap((h) => typeof h === "string" ? [h] : h && h.file ? [h.file] : []);
  for (const h of hints) {
    for (const d of dirs) {
      const p = isAbsolute(h) ? h : join(d, h);
      if (existsSync(p) && inRoots(pathResolve(p))) return pathResolve(p);
    }
  }
  // fallback: a media file in the same folder whose name matches a hint pattern or the srt stem
  for (const d of dirs) {
    let list = [];
    try { list = readdirSync(d).filter((f) => MEDIA_EXT.test(f)); } catch {}
    const st = stemOf(srtPath).toLowerCase();
    const hit = list.find((f) => hints.some((h) => f.toLowerCase().includes(String(h).toLowerCase().replace(/\.[^.]+$/, "")))) ||
      list.find((f) => st.startsWith(f.toLowerCase().replace(/\.[^.]+$/, ""))) || (list.length === 1 ? list[0] : null);
    if (hit && inRoots(pathResolve(join(d, hit)))) return pathResolve(join(d, hit));
  }
  return null;
}
export const MEDIA_TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac" };

// Scans the inbox root for *.review.json and counts pending / decided items.
// inboxRoot in config.json; otherwise a private module may suggest one, else <first root>/inbox
export const inbox = { root: SETTINGS.inboxRoot || join(ROOTS[0], "inbox") };
export function scanInbox() {
  const out = [];
  const walk = (d, depth) => {
    let list = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const f of list) {
      const p = join(d, f.name);
      if (f.isDirectory()) { if (depth < 3 && !/^(_to_delete|_backup|archive|node_modules|\.)/i.test(f.name)) walk(p, depth + 1); continue; }
      if (!/\.review\.json$/i.test(f.name)) continue;
      let rv = null; try { rv = JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { continue; }
      if (!rv || !Array.isArray(rv.items)) continue;
      const srt = join(d, rv.srt || f.name.replace(/\.review\.json$/i, ".srt"));
      const decf = p.replace(/\.review\.json$/i, ".review.decisions.json");
      let dec = null; try { dec = existsSync(decf) ? JSON.parse(readFileSync(decf, "utf8").replace(/^\uFEFF/, "")) : null; } catch {}
      const decided = new Set((dec && Array.isArray(dec.items) ? dec.items : []).filter((x) => x && (x.status === "done" || x.status === "skipped")).map((x) => String(x.id)));
      const need = rv.items.filter((x) => x && x.kind !== "info");
      let mtime = 0; try { mtime = statSync(p).mtimeMs; } catch {}
      out.push({ path: p, folder: basename(d), srt: basename(srt), srtExists: existsSync(srt),
        total: rv.items.length, pending: need.filter((x) => !decided.has(String(x.id))).length,
        decided: rv.items.filter((x) => decided.has(String(x.id))).length, mtime });
    }
  };
  if (existsSync(inbox.root)) walk(inbox.root, 0);
  out.sort((a, b) => (b.pending > 0) - (a.pending > 0) || b.mtime - a.mtime);
  return out;
}

// review.json items: accept the common shapes until the spec is wired in
export function reviewItems(rv) {
  if (!rv) return [];
  return rv.items || rv.reviews || rv.entries || [];
}
