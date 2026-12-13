// limits.js — how much one request may carry, and how often one device may ask.
//
// Size: every route that takes a body has a limit (SMALL unless the table in server/routes.js says
// otherwise). It is checked against Content-Length before anything is read, and again while
// reading, for a body sent without one.
// Rate: each device has a bucket of BURST requests that refills at PER_SECOND. Nobody using the
// pages comes near it; it stops a program that asks in an endless loop.
import { Problem } from "./errors.js";

export const SMALL = 64 * 1024;                // ids, names, settings, one mark
export const SUBTITLES = 10 * 1024 * 1024;     // subtitles, word lists, decisions (10 hours of speech is about 1 MB)
export const MCP = 1024 * 1024;
export const MAX_BODY = 64 * 1024 * 1024;      // Bun refuses more without asking us
export const BURST = 300, PER_SECOND = 20;
export const MAX_QUEUE = 200;                  // jobs waiting
export const MAX_LIST = 500;                  // videos read from one playlist
export const UPLOAD_PART = 8 * 1024 * 1024;    // an uploaded video comes in parts of this size (server/uploads.js)
export const MAX_UPLOAD = 10 * 1024 ** 3, MAX_UPLOADS = 20;   // one file; files under way at once
export const SPARE_DISK = 3 * 1024 ** 3;       // what an upload must leave free: transcribing needs room too
export const MAX_PAGES = 100, MAX_PAGES_EACH = 30;   // open live connections: in all, and for one device

const tooLarge = (max) => new Problem("too_large", { limit: max });

export function checkLength(req, max) {
  if (Number(req.headers.get("content-length")) > max) throw tooLarge(max);
}
export async function readBytes(req, max = SMALL) {
  checkLength(req, max);
  if (!req.body) return Buffer.alloc(0);
  const parts = [];
  let size = 0;
  for await (const part of req.body) {
    size += part.byteLength;
    if (size > max) throw tooLarge(max);
    parts.push(part);
  }
  return Buffer.concat(parts);
}
export const readText = async (req, max = SMALL) => (await readBytes(req, max)).toString("utf8").replace(/^\uFEFF/, "");
// A JSON object, or a Problem.
export async function readJson(req, max = SMALL) {
  const s = await readText(req, max);
  let b = null;
  try { b = JSON.parse(s); } catch {}
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Problem("bad_request");
  return b;
}

// take(key) -> 0 when allowed, otherwise how many seconds to wait.
export function createBuckets({ burst = BURST, perSecond = PER_SECOND, maxKeys = 5000 } = {}) {
  const all = new Map();                       // key -> { left, at }
  const filled = (b, now) => Math.min(burst, b.left + (now - b.at) / 1000 * perSecond);
  function tidy(now) {
    for (const [k, b] of all) if (filled(b, now) >= burst) all.delete(k);    // the same as never seen
    for (const k of all.keys()) { if (all.size < maxKeys) break; all.delete(k); }
  }
  return function take(key, now = Date.now()) {
    let b = all.get(key);
    if (!b) { if (all.size >= maxKeys) tidy(now); all.set(key, b = { left: burst, at: now }); }
    b.left = filled(b, now); b.at = now;
    if (b.left < 1) return Math.ceil((1 - b.left) / perSecond);
    b.left--;
    return 0;
  };
}
