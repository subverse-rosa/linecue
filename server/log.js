// log.js — the server's log: <logs folder>\yt-srt.log, one line per event, newest last.
//   2026-12-13 09:15:02 WARN  refused: wrong_code POST /api/pair from 100.64.0.9
// Levels: INFO, WARN, ERROR. At 2 MB it becomes yt-srt.1.log, and so on up to .4; older ones go.
// The same text goes to the console, which the watchdog keeps as server.log / server.err.log —
// but only for the current run and the one before. This file survives restarts and crashes.
// Never put here: keys, cookies, pairing codes, or the part of an address after "?".
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { LOGS_DIR } from "./env.js";

export const LOG_FILE = join(LOGS_DIR, "yt-srt.log");
const MAX = 2 * 1024 * 1024, KEEP = 4;

const two = (n) => String(n).padStart(2, "0");
const now = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
// Text from outside must not be able to add lines of its own, or control a terminal.
export const oneLine = (s, max = 200) => String(s ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max);

let size = -1;
function rotate() {
  const name = (n) => join(LOGS_DIR, `yt-srt.${n}.log`);
  for (let n = KEEP - 1; n >= 1; n--) if (existsSync(name(n))) renameSync(name(n), name(n + 1));
  renameSync(LOG_FILE, name(1));
}
function write(level, text) {
  const body = String(text).split(/\r?\n/).map((l) => oneLine(l, 2000)).filter(Boolean).join("\n    ");
  const line = `${now()} ${level.padEnd(5)} ${body}\n`;
  try {
    if (size < 0) { mkdirSync(LOGS_DIR, { recursive: true }); try { size = statSync(LOG_FILE).size; } catch { size = 0; } }
    if (size > MAX) {
      try { rotate(); size = 0; } catch { size = MAX / 2; }       // open elsewhere: try again later
    }
    appendFileSync(LOG_FILE, line);
    size += Buffer.byteLength(line);
  } catch {}                                                      // a full disk must not stop the server
}

export const log = {
  info(text) { console.log("  " + text); write("INFO", text); },
  warn(text) { console.log("  ! " + text); write("WARN", text); },
  // e: an Error; its stack is logged too
  error(text, e) {
    const all = text + (e ? "\n" + (e.stack || e.message || e) : "");
    console.error("  !! " + all);
    write("ERROR", all);
  },
};

// ---- refused requests
// The first few of a kind from one address are logged; after that they are only counted, so nobody
// can fill the disk by asking again and again.
const FEW = 5, WINDOW = 10 * 60 * 1000, KINDS = 500;
const seen = new Map();          // "code ip" -> { n, until }
export function logRefused({ code, method, path, ip, via, host }) {
  const key = code + " " + ip, t = Date.now();
  for (const [k, s] of seen) if (t > s.until) {
    if (s.n > FEW) write("WARN", `refused: ${oneLine(k)}: ${s.n - FEW} more in 10 minutes`);
    seen.delete(k);
  }
  let s = seen.get(key);
  if (!s) { if (seen.size >= KINDS) return; seen.set(key, s = { n: 0, until: t + WINDOW }); }
  if (++s.n > FEW) return;
  log.warn(`refused: ${code} ${oneLine(method, 10)} ${oneLine(path)} from ${oneLine(ip, 60)}` +
    (via && via !== ip ? ` (says it forwards for ${oneLine(via, 100)})` : "") + (code === "foreign_request" ? ` as ${oneLine(host, 100)}` : "") +
    (s.n === FEW ? " — more like this are only counted" : ""));
}
