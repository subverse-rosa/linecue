// files.js — saving a file so that a crash or power cut never leaves half of it.
//
// writeAtomic writes a temporary file beside the target, flushes it to disk, then renames it over
// the target: a reader sees the whole old file or the whole new one. Use it for anything that is
// saved over an earlier version. The folder must exist. Throws if the data could not be saved.
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function writeAtomic(file, data) {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "wx");
    try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    for (let wait = 10; ; wait *= 2) {
      try { renameSync(tmp, file); return; }
      catch (e) {
        if (!BUSY.has(e.code)) throw e;
        if (wait <= 160) { pause(wait); continue; }          // OneDrive or antivirus: usually gone in a moment
        // Another program keeps the file open (a player showing the subtitles, say). Windows then
        // refuses to replace it but often allows writing into it: saving the edit matters more.
        writeFileSync(file, data);
        return;
      }
    }
  } finally { try { rmSync(tmp, { force: true }); } catch {} }
}

// For the name of a kept earlier version: 2026-12-14T03-20-11
export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
