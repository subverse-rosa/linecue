// uploads.js — a video or audio file sent from a browser, in parts, to become a job.
//
//   POST /api/uploads        { name, size, type, key }  -> { id, at, part }   begin, or go on with one
//   POST /api/upload/:id?at= the bytes from there on     -> { at }             at most UPLOAD_PART each
//   POST /api/jobs           { upload: id, ... }                               the file becomes a job
//   POST /api/upload-drop/:id                                                  never mind
// In parts, because a phone loses its connection now and then: the next part goes where the last one
// ended. A part sent for another place is refused with the right one ("upload_at"). key names the
// file (name, size, date): beginning again with the same one goes on where it stopped.
//
// An unfinished file is <id>.part beside <id>.json, in jobs\_uploads, and belongs to no job. It is
// removed when it has not grown for a day. The sender's file name is never used as a path.
import { appendFile, rename } from "node:fs/promises";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Problem } from "../errors.js";
import { writeAtomic } from "../files.js";
import { MAX_UPLOAD, MAX_UPLOADS, SPARE_DISK, UPLOAD_PART } from "../limits.js";
import { JOBS_DIR, readJson } from "./env.js";
import { log } from "./log.js";

const DIR = join(JOBS_DIR, "_uploads");        // on the same disk as the jobs: becoming one is only a rename
const DAY = 24 * 3600 * 1000;
export const MEDIA_EXT = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp", "3g2",
  "mp3", "m4a", "m4b", "aac", "wav", "flac", "ogg", "oga", "opus", "wma", "amr", "aif", "aiff", "caf", "mka"];
// What ffmpeg may take an uploaded file for, whatever its name: real media only. Playlists and
// the like could point it at other files on this computer.
export const UPLOAD_ARGS = ["-protocol_whitelist", "file", "-format_whitelist",
  "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,flv,asf,mp3,aac,wav,w64,flac,ogg,amr,aiff,caf"];

const part = (id) => join(DIR, id + ".part"), about = (id) => join(DIR, id + ".json");
const sizeOf = (id) => { try { return statSync(part(id)).size; } catch { return 0; } };
const known = (id) => (/^[\w-]{16}$/.test(id) && existsSync(part(id)) && readJson(about(id))) || null;
const drop = (id) => { for (const f of [part(id), about(id)]) try { rmSync(f, { force: true }); } catch {} };
const writing = new Set();                     // ids a part is being written for

// Every unfinished upload; those nobody has touched for a day are removed.
function list() {
  let names = [];
  try { names = readdirSync(DIR); } catch { return []; }
  const out = [];
  for (const id of new Set(names.map((f) => f.split(".")[0]))) {
    const u = known(id);
    let at = 0;
    try { at = statSync(part(id)).mtimeMs; } catch {}
    if (!u || Date.now() - at > DAY) { if (!writing.has(id)) drop(id); continue; }
    out.push({ ...u, id, at: sizeOf(id) });
  }
  return out;
}
export function sweepUploads() { const n = list().length; if (n) log.info(`${n} unfinished upload(s) can still be continued`); }

const freeDisk = () => { try { const s = statfsSync(JOBS_DIR); return s.bavail * s.bsize; } catch { return Infinity; } };

export function beginUpload(b) {
  const name = String(b.name || "").replace(/[\u0000-\u001f\\/]/g, "_").trim().slice(0, 200), size = b.size;
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || "").toLowerCase();
  if (!name || !Number.isSafeInteger(size)) throw new Problem("bad_request");
  if (!MEDIA_EXT.includes(ext) && !/^(audio|video)\//.test(String(b.type || ""))) throw new Problem("not_media");
  if (size <= 0) throw new Problem("not_media");
  if (size > MAX_UPLOAD) throw new Problem("too_large", { limit: MAX_UPLOAD });
  const open = list(), key = String(b.key || "").slice(0, 400);
  const same = key && open.find((u) => u.key === key && u.size === size);
  if (same) return { id: same.id, at: same.at, part: UPLOAD_PART };
  if (open.length >= MAX_UPLOADS) throw new Problem("uploads_full");
  if (freeDisk() - open.reduce((n, u) => n + u.size - u.at, 0) - size < SPARE_DISK) throw new Problem("no_space");
  const id = randomBytes(12).toString("base64url");
  mkdirSync(DIR, { recursive: true });
  writeFileSync(part(id), "");
  writeAtomic(about(id), JSON.stringify({ name, size, key, ext: MEDIA_EXT.includes(ext) ? ext : "media" }));
  return { id, at: 0, part: UPLOAD_PART };
}

export async function addPart(id, at, readBytes) {
  const u = known(id);
  if (!u) throw new Problem("no_upload");
  const here = () => new Problem("upload_at", { at: sizeOf(id) });
  if (writing.has(id) || at !== sizeOf(id)) throw here();
  writing.add(id);
  try {
    const bytes = await readBytes();
    if (at + bytes.length > u.size) throw here();
    try { await appendFile(part(id), bytes); }
    catch (e) { if (e.code === "ENOSPC") throw new Problem("no_space"); throw e; }
    return { at: sizeOf(id) };
  } finally { writing.delete(id); }
}

export function dropUpload(id) {
  if (!known(id)) throw new Problem("no_upload");
  drop(id);
}

// The whole file, ready to become a job -> { name, title, moveTo(folder) -> its path there }
export function finishedUpload(id) {
  const u = known(String(id));
  if (!u) throw new Problem("no_upload");
  if (writing.has(id) || sizeOf(id) !== u.size) throw new Problem("upload_at", { at: sizeOf(id) });
  return {
    name: u.name, title: u.name.replace(/\.[a-z0-9]{1,5}$/i, "") || u.name,
    async moveTo(dir) {
      const to = join(dir, "source." + u.ext);
      for (let wait = 50; ; wait *= 2) {
        try { await rename(part(id), to); break; }
        catch (e) { if (wait > 3000 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; await Bun.sleep(wait); }   // antivirus looking at it
      }
      drop(id);
      return to;
    },
  };
}
