// jobs.js — the list of jobs and the queue: adding, running in turn, saving, deleting; and
// restarting the server once nothing is running. How one job is done is in pipeline.js.
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { localize } from "../i18n.js";
import { summarize } from "../lowconf.js";
import { writeAtomic } from "../files.js";
import { DATA, JOBS_DIR, RUN_DIR, conf } from "./env.js";
import { bestModel, defaultCookies, models } from "./engine.js";
import { log } from "./log.js";
import { Problem } from "../errors.js";
import { MAX_QUEUE } from "../limits.js";

export const jobs = new Map();
export const queue = [];
export let active = 0;
let seq = 0;

// The function that does one job (pipeline.js), set at start.
let runJob = null;
export const setRunner = (f) => { runJob = f; };

// Call after anything a page shows has changed; events.js then tells the open pages.
// now: someone is waiting for it (not just progress).
let tell = () => {};
export const onChange = (f) => { tell = f; };
export const changed = (now = true) => tell(now);

// keep: a finished job the new one still needs; it stays, even if it is the oldest.
export function newJob(fields, keep = null) {
  if (queue.length >= MAX_QUEUE) throw new Problem("queue_full");
  const id = `${Date.now().toString(36)}${(seq++).toString(36)}`;
  const job = {
    id, state: "queued", log: [], srt: null, title: null, engine: null,
    progress: null, phase: null, proc: null, cancelled: false,
    started: Date.now(), finished: null, error: null, ...fields,
  };
  jobs.set(id, job);
  for (const old of leaving()) {
    if (old === keep) continue;
    log.info(`job ${old.id} deleted, more than ${conf.get("keepJobs")} jobs: ${old.title || old.url || old.file}`);
    jobs.delete(old.id);
    try { rmSync(join(JOBS_DIR, old.id), { recursive: true, force: true }); } catch {}
  }
  return job;
}

// The jobs the next new one will push out. It takes one place; others still waiting take none, or a
// long queue would push out, and delete, all earlier work. Those marked Keep take none either.
export function leaving() {
  return [...jobs.values()].filter((j) => j.state !== "running" && j.state !== "queued" && !j.kept)
    .sort((a, b) => b.started - a.started).slice(conf.get("keepJobs") - 1);
}

// ------------------------------------------------------------- restarting
// Exiting with code 0 is the signal to the watchdog that this was deliberate:
// it brings the server straight back with no crash-loop backoff.
export let restartPending = false;
export let restartReason = "";

export function busy() { return active > 0 || queue.length > 0; }

export function requestRestart(reason, force = false) {
  restartReason = reason;
  if (!restartPending) {
    restartPending = true;
    log.info(`restart requested: ${reason}`);
  }
  changed();
  if (force || !active) {                // those waiting go on after the restart (resumeQueue)
    log.info("exiting for restart — the watchdog will bring it back");
    setTimeout(() => { stopPrograms(); process.exit(0); }, 250);
  } else {
    log.info(`${active} running / ${queue.length} queued — restarting between jobs`);
  }
}

// yt-dlp and whisper would otherwise go on without the server, holding the graphics card.
export function stopPrograms() {
  for (const j of jobs.values()) if (j.proc) try { j.proc.kill(); } catch {}
}

export function enqueue(job) {
  queue.push(job);
  // saved while it waits, so that it goes on after a restart or crash
  try { mkdirSync(join(JOBS_DIR, job.id), { recursive: true }); } catch {}
  saveMeta(job);
  pumpQueue();
}

export function pumpQueue() {
  // one at a time by default: large-v3 wants ~3 GB of VRAM and two copies will fight
  while (!restartPending && active < conf.get("maxConcurrent") && queue.length) {
    const job = queue.shift();
    if (job.cancelled) continue;
    active++;
    runJob(job).catch((e) => {          // runJob reports its own failures; this is a fault in it
      log.error(`job ${job.id} stopped unexpectedly`, e);
      Object.assign(job, { state: "error", error: String(e?.message || e), phase: null, finished: Date.now() });
      saveMeta(job);
    }).finally(() => {
      active--;
      if (job.pendingDelete) purge(job);
      pumpQueue();
      changed();
      if (restartPending && !active) requestRestart(restartReason, true);      // it was waiting for this
    });
  }
}

// Persist enough per job that a watchdog restart doesn't lose finished work.
export function saveMeta(job) {
  changed();
  try {
    writeAtomic(join(JOBS_DIR, job.id, "meta.json"), JSON.stringify({
      id: job.id, url: job.url, file: job.file, upload: job.upload, maxSeconds: job.maxSeconds, title: job.title, state: job.state,
      engine: job.engine, model: job.model, lang: job.lang,
      cookies: job.cookies, captions: job.captions,
      kept: job.kept || undefined, batch: job.batch, first: job.first, ran: job.ran,
      started: job.started, finished: job.finished, error: job.error, errorEn: job.errorEn, askLogin: job.askLogin,
      srt: job.srt, lowN: job.lowN, whisperExe: job.whisperExe, gpu: job.gpu,
      gpuName: job.gpuName, whisperSec: job.whisperSec, tc: job.tc, tf: job.tf,
      dtw: job.dtw, dtwPreset: job.dtwPreset, dtwTokens: job.dtwTokens, log: job.log.slice(-60),
    }));
  } catch (e) { log.warn(`could not save job ${job.id}: ${e.message}`); }
}

export function restoreJobs() {
  if (!existsSync(JOBS_DIR)) return;
  const found = [];
  for (const id of readdirSync(JOBS_DIR)) {
    const mf = join(JOBS_DIR, id, "meta.json");
    if (!existsSync(mf)) continue;
    try {
      const m = JSON.parse(readFileSync(mf, "utf8"));
      // paths stored by an older location (e.g. Desktop\yt-srt\jobs\<id>\out.srt) → this jobs folder
      if (m.srt && !existsSync(m.srt)) {
        const moved = join(JOBS_DIR, id, String(m.srt).split(/[\\/]/).pop());
        m.srt = existsSync(moved) ? moved : null;
      }
      if (m.file && /[\\/]jobs[\\/]/i.test(m.file) && !existsSync(m.file)) {
        const rel = String(m.file).split(/[\\/]jobs[\\/]/i).pop();
        if (existsSync(join(JOBS_DIR, rel))) m.file = join(JOBS_DIR, rel);
      }
      if (m.state === "running") {
        m.state = "error";
        m.error = m.error || "服务重启时被中断,点重试即可。";
      }
      found.push({ log: [], progress: null, phase: null, ...m });
    } catch {}
  }
  found.sort((a, b) => b.started - a.started);
  for (const m of found) jobs.set(m.id, m);      // too many: the next new job deletes them, and the page says so first
  // those marked "do next" first, then in the order they were added
  queue.push(...found.filter((m) => m.state === "queued").sort((a, b) => (b.first || 0) - (a.first || 0) || a.started - b.started || (a.id < b.id ? -1 : 1)));
  if (queue.length) log.info(`${queue.length} waiting job(s) go on`);
}

// A waiting job before all the others.
export function doNext(job) {
  const i = queue.indexOf(job);
  if (i < 0) return false;
  queue.splice(i, 1); queue.unshift(job);
  job.first = Date.now();
  saveMeta(job);
  return true;
}

// Jobs added together (a playlist): how far they are. Retried ones are on their own again.
export function batchOf(job) {
  if (!job.batch?.id) return null;
  const all = [...jobs.values()].filter((j) => j.batch?.id === job.batch.id), n = (...s) => all.filter((j) => s.includes(j.state)).length;
  return { id: job.batch.id, title: job.batch.title, left: n("queued", "running"), done: n("done"), failed: n("error") };
}

// Windows keeps file handles open for a moment after a kill, so retry the rmdir.
export function purge(job, tries = 6) {
  jobs.delete(job.id);
  changed();
  const dir = join(JOBS_DIR, job.id);
  const attempt = (n) => {
    try { rmSync(dir, { recursive: true, force: true }); }
    catch { if (n > 0) setTimeout(() => attempt(n - 1), 500); }
  };
  attempt(tries);
}

export function deleteJob(job) {
  if (!job) return false;
  if (job.state === "running") {
    // let it unwind first — its files are still locked
    job.pendingDelete = true;
    cancelJob(job);
    return true;
  }
  if (job.state === "queued") cancelJob(job);
  purge(job);
  return true;
}

// Re-run with exactly the same settings (login: but with this YouTube login), as a fresh job.
export function retryJob(old, login) {
  if (!old) return null;
  const job = newJob({
    url: old.url,
    model: models().includes(old.model) ? old.model : bestModel(),
    lang: old.lang || "auto",
    cookies: login || old.cookies || defaultCookies(),
    captions: !!old.captions,
    batch: old.batch && { ...old.batch, id: null },
    kept: old.state !== "done" && !!old.kept,        // it stands in for the one that did not work
    tc: old.tc, tf: old.tf, dtw: !!old.dtw, file: old.file, upload: old.upload, title: old.upload || old.batch ? old.title : null, maxSeconds: old.maxSeconds,
  }, old);
  // carry the submit-time inputs (current srt / ledger) over to the new job
  try {
    const from = join(JOBS_DIR, old.id), to = join(JOBS_DIR, job.id);
    mkdirSync(to, { recursive: true });
    if (old.upload && old.file && dirname(old.file) === from) {     // the two jobs share one copy where the disk can do that
      const file = join(to, basename(old.file));
      try { linkSync(old.file, file); } catch { copyFileSync(old.file, file); }
      job.file = file;
    }
    for (const f of ["cur.srt", "cur.meta.json", "ledger.txt"])
      if (existsSync(join(from, f))) writeFileSync(join(to, f), readFileSync(join(from, f)));
  } catch {}
  enqueue(job);
  return job;
}

export function cancelJob(job) {
  if (!job || job.state === "done" || job.state === "cancelled") return false;
  job.cancelled = true;
  const i = queue.indexOf(job);
  if (i >= 0) queue.splice(i, 1);
  if (job.proc) { try { job.proc.kill(); } catch {} }
  if (job.state === "queued") {
    job.state = "cancelled";
    job.finished = Date.now();
    saveMeta(job);
  }
  return true;
}

// newest first
export const recentJobs = () => [...jobs.values()].sort((a, b) => b.started - a.started);
export const jobDir = (job) => join(JOBS_DIR, job.id);
export const hasReport = (job) => job.state === "done" && existsSync(join(jobDir(job), "lowconf.json"));
// A job's error in a language: errors written when a job fails are kept in both.
export const jobError = (j, lang) => (lang === "en" && j.error ? (j.errorEn || localize(j.error, "en", true)) : j.error) || null;

// A finished job's review counts, worked out again only when one of its files has changed.
const sumCache = new Map();
export function jobSummary(j) {
  if (j.state !== "done") return null;
  const work = join(JOBS_DIR, j.id);
  const mt = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
  const sig = [join(work, "lowconf.json"), join(work, "out.json"), join(work, "cur.srt"), join(work, "ledger.txt"),
    join(work, "review.json"), join(RUN_DIR, "ledger.default.txt"), join(DATA, "ASR_Error_Ledger.txt")].map(mt).join("|") + "|" + j.tc + "|" + j.tf;
  const c = sumCache.get(j.id);
  if (c && c.sig === sig) return c.val;
  let val = null;
  try { val = summarize(j, work, { runDir: RUN_DIR, appDir: DATA }); } catch {}
  sumCache.set(j.id, { sig, val });
  return val;
}
