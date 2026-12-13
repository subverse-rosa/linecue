// events.js — GET /api/events: one open connection per page that says when something changes
// (Server-Sent Events), so pages do not have to keep asking.
//
//   status  { running, queued, jobs: [{ id, title, state, report, batch }] } every page (the top bar)
//   jobs    { order: [id], jobs: [only those that changed] }            with ?jobs=1 (the main page)
//   health  { restartPending, restartReason, problems, setup, update }  with ?jobs=1
//   beat    {}                                                          every 15 s
// A new connection first gets everything; after that an event is sent only when its content is
// different from what that page already has. The beat lets a page notice a dead connection, and
// each beat looks again, for changes made outside the server (a file added to bin\, say).
import { basename } from "node:path";
import { active, batchOf, hasReport, jobError, jobSummary, leaving, onChange, queue, recentJobs, restartPending, restartReason } from "./jobs.js";
import { depProblems } from "./engine.js";
import { setupNeeded } from "./setup.js";
import { updateNews } from "./update.js";
import { log } from "./log.js";
import { Problem } from "../errors.js";
import { MAX_PAGES, MAX_PAGES_EACH } from "../limits.js";
import { requestClient } from "../settings.js";
import { web } from "./env.js";

const BEAT = 15000;
const GAP = 1000;        // at most this often while a job reports progress
const SOON = 40;         // for a change someone is waiting to see
const MAX_WAITING = 100; // messages a page may fall behind by before it is cut off (it reconnects)

// ---- what is sent; /api/status, /api/jobs and /healthz give the same
// The jobs a page must see ending, to say so: what runs, what is next, and what ended last.
function watched() {
  const all = recentJobs(), next = new Set(queue.slice(0, 10)), ended = all.filter((j) => j.state !== "queued" && j.state !== "running");
  const last = new Set(ended.sort((a, b) => (b.finished || 0) - (a.finished || 0)).slice(0, 30));
  return all.filter((j) => j.state === "running" || next.has(j) || last.has(j));
}
export const statusView = () => ({ running: active, queued: queue.length,
  jobs: watched().map((j) => ({ id: j.id, title: j.title, state: j.state, report: hasReport(j), batch: batchOf(j) || undefined })) });
export const jobsView = (lang, next = new Set(leaving())) => recentJobs().map((j) => ({
  id: j.id, url: j.url, file: j.upload || (j.file ? basename(j.file) : null), title: j.title, state: j.state, engine: j.engine,
  phase: j.phase, progress: j.progress, started: j.ran || j.started, finished: j.finished,
  error: jobError(j, lang), askLogin: !!j.askLogin && j.state === "error", queuePos: j.state === "queued" ? queue.indexOf(j) + 1 : 0,
  report: hasReport(j), batch: j.batch ? { title: j.batch.title, n: j.batch.n, of: j.batch.of } : undefined, kept: !!j.kept, leaving: next.has(j),      // leaving: the next job deletes it
  lowN: j.lowN ?? null, sum: jobSummary(j),
  log: j.state === "done" ? [] : j.log.slice(-30),       // a finished job's log is not shown
}));
export const healthView = (lang) => ({ restartPending, restartReason, problems: depProblems(lang), setup: setupNeeded(), update: updateNews() });

// ---- the open connections
const pages = new Set();     // { send(name, json), close(), full, lang, status, health, order, jobs: Map(id -> json) }
const utf8 = new TextEncoder();
let timer = null, due = 0, lastLook = 0, beats = null;

// Telling the pages must never stop the server.
function look(list) { try { tellAll(list); } catch (e) { log.error("could not update the open pages", e); } }
function tellAll(list) {
  let status = null;
  const byLang = new Map();
  for (const p of list) {
    status ??= JSON.stringify(statusView());
    if (p.status !== status) { p.status = status; p.send("status", status); }
    if (!p.full) continue;
    let v = byLang.get(p.lang);
    if (!v) {
      const jobs = jobsView(p.lang);
      v = { order: JSON.stringify(jobs.map((j) => j.id)), jobs: new Map(jobs.map((j) => [j.id, JSON.stringify(j)])), health: JSON.stringify(healthView(p.lang)) };
      byLang.set(p.lang, v);
    }
    const diff = [...v.jobs].filter(([id, s]) => p.jobs.get(id) !== s).map(([, s]) => s);
    if (diff.length || p.order !== v.order) { p.jobs = v.jobs; p.order = v.order; p.send("jobs", `{"order":${v.order},"jobs":[${diff.join()}]}`); }
    if (p.health !== v.health) { p.health = v.health; p.send("health", v.health); }
  }
}

function lookSoon(now) {
  if (!pages.size) return;
  const at = now ? Date.now() + SOON : Math.max(Date.now() + SOON, lastLook + GAP);
  if (timer && due <= at) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(() => { timer = null; lastLook = Date.now(); look(pages); }, at - Date.now());
}
onChange(lookSoon);

function beat() {
  look(pages);
  for (const p of pages) p.send("beat", "{}");
}

const HEADERS = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" };
export function events({ req, query, lang }) {
  if (req.method === "HEAD") return new Response(null, { headers: HEADERS });
  const who = requestClient(req, web.server);
  if (pages.size >= MAX_PAGES || [...pages].filter((p) => p.who === who).length >= MAX_PAGES_EACH) throw new Problem("too_many", { wait: 30 });
  let page;
  const stream = new ReadableStream({
    start(c) {
      page = {
        who, full: query.get("jobs") === "1", lang, status: "", health: "", order: "", jobs: new Map(),
        send(name, data) {
          try {
            if (c.desiredSize < -MAX_WAITING) throw new Error("too far behind");
            c.enqueue(utf8.encode(`event: ${name}\ndata: ${data}\n\n`));
          } catch { page.close(); }
        },
        close() {
          if (!pages.delete(page)) return;
          if (!pages.size) { clearInterval(beats); beats = null; clearTimeout(timer); timer = null; }
          try { c.close(); } catch {}
        },
      };
      pages.add(page);
      beats ??= setInterval(beat, BEAT);
      look([page]);
    },
    cancel() { page.close(); },
  });
  req.signal.addEventListener("abort", () => page.close());
  return new Response(stream, { headers: HEADERS });
}

// Who may connect is checked when a page connects. After the list of devices changes, every page
// connects again, so a removed device is cut off at once.
export function reconnectAll() { for (const p of [...pages]) p.close(); }
