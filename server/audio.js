// audio.js — a job's sound, sent in the pieces a player asks for.
import { existsSync } from "node:fs";
import { join } from "node:path";

export function audioFile(work) {
  for (const [name, type] of [["audio.mp3", "audio/mpeg"], ["audio.m4a", "audio/mp4"], ["audio.wav", "audio/wav"]]) {
    const path = join(work, name);
    if (existsSync(path)) return { path, type };
  }
  return null;
}

export function serveRange(req, path, type) {
  const file = Bun.file(path);
  const size = file.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  const base = { "content-type": type, "accept-ranges": "bytes" };
  if (!m || (m[1] === "" && m[2] === "")) return new Response(file, { headers: base });
  let start, end;
  if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), { status: 206, headers: { ...base, "content-range": `bytes ${start}-${end}/${size}` } });
}
