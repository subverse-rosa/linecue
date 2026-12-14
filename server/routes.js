// routes.js — every address the server answers, and the one way in.
//
// handle() settles the language, refuses foreign hosts, sends unpaired devices to /pair, and only
// then looks for the address: first the app files (webapp.js), the Settings page (settings.js)
// and the Devices page (devices.js), then ROUTES below. Nothing is served before those checks.
//
// A handler gets { req, query, lang, id, body } — body() reads a JSON body, within the route's limit — and returns a Response, or throws a Problem (errors.js).
// Anything else it throws is a fault: logged, and answered with "server_error".
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { T_CONTENT, T_FUNC, buildListen, clampT, getDeck, loadReview, saveInputs, setReview } from "../lowconf.js";
import { parseSrt } from "../subtitles.js";
import { audioFile, serveRange } from "./audio.js";
import { buildPack, markedSrt, packBase } from "./pack.js";
import { reportPage } from "./report-page.js";
import { editorPage, reviewPage } from "../editor.js";
import { checkRequest, secure } from "../guard.js";
import { localize, pickLang } from "../i18n.js";
import { appRoute, pageShell } from "../webapp.js";
import { esc } from "../ui.js";
import { Problem } from "../errors.js";
import { MAX_QUEUE, MCP, SMALL, SUBTITLES, UPLOAD_PART, checkLength, createBuckets, readBytes, readJson, readText } from "../limits.js";
import { isLocalRequest, requestClient } from "../settings.js";
import { stamp, writeAtomic } from "../files.js";
import { BOOT, DATA, RUN_DIR, conf } from "./env.js";
import { ENGINE, bestModel, defaultCookies, models } from "./engine.js";
import { authOk, guardPath } from "./access.js";
import { log, logRefused } from "./log.js";
import {
  active, busy, cancelJob, changed, deleteJob, doNext, enqueue, jobDir, jobs, newJob,
  purge, queue, requestRestart, retryJob, saveMeta,
} from "./jobs.js";
import { events, healthView, jobsView, reconnectAll, statusView } from "./events.js";
import { MEDIA_TYPES, inbox, outPaths, rvSessions, saveRv, scanInbox } from "./reviews.js";
import { mcpHandle, mcpTools } from "./mcp-tools.js";
import { homePage } from "./home.js";
import { addPart, beginUpload, dropUpload, finishedUpload } from "./uploads.js";
import { isPlaylist, readPlaylist } from "./playlist.js";
import { setupNeeded, setupRoute } from "./setup.js";
import { releaseVersion, updateRoute } from "./update.js";
import { createRouter } from "./router.js";

const NO_STORE = { headers: { "cache-control": "no-store" } };
const json = (o, status = 200) => Response.json(o, { status });
const fresh = (o) => Response.json(o, NO_STORE);                    // never from the browser's cache
const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
const text = (s, status = 200) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
const theJob = (id) => { const j = jobs.get(id); if (!j) throw new Problem("no_job"); return j; };
const theReview = (id) => { const s = rvSessions[id]; if (!s) throw new Problem("no_review"); return s; };
const readJsonFile = (f) => { try { return JSON.parse(readFileSync(f, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } };
const hasText = (v) => typeof v === "string" && !!v.trim();
const isSrt = (v) => typeof v === "string" && parseSrt(v).entries.length > 0;
const deckOf = (job) => getDeck(job, jobDir(job), { runDir: RUN_DIR, appDir: DATA });
const contentT = (job) => job.tc ?? T_CONTENT, functionT = (job) => job.tf ?? T_FUNC;

// RFC 5987 — plain filename= is latin-1 only, which mangles Chinese titles.
function contentDisposition(title, ext = ".srt") {
  const name = `${String(title || "transcript").replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 120) || "transcript"}${ext}`;
  const ascii = name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
const download = (data, type, title, ext) => new Response(data, { headers: { "content-type": type, "content-disposition": contentDisposition(title, ext) } });
const SRT_TYPE = "application/x-subrip; charset=utf-8";

// ---------------------------------------------------------------- state
const status = () => fresh(statusView());

// The watchdog's probe: cheap, changes nothing.
const healthz = ({ lang }) => json({
  ok: true,
  pid: process.pid,
  version: releaseVersion || undefined,       // yt-srt.ps1 looks at it after an update
  uptimeSec: Math.round((Date.now() - BOOT) / 1000),
  jobs: { total: jobs.size, running: active, queued: queue.length },
  ...healthView(lang),
});

// ---------------------------------------------------------------- jobs
const listJobs = ({ lang }) => json(jobsView(lang));

// how to transcribe, from the form
const choices = (b) => ({
  model: b.model || bestModel(),
  lang: b.lang || "auto",
  cookies: b.cookies || defaultCookies(),
  captions: !!b.captions,
  dtw: !!b.dtw,
  tc: b.tc != null && b.tc !== "" ? clampT(b.tc, T_CONTENT) : undefined,
  tf: b.tf != null && b.tf !== "" ? clampT(b.tf, T_FUNC) : undefined,
});

// Several videos at once, from a playlist or several links: all of them or none.
// { videos: [{ url, title }], batch: title, keep, ...choices }
function addMany(b) {
  const list = Array.isArray(b.videos) ? b.videos : [];
  if (!list.length || !list.every((v) => v && typeof v.url === "string" && /^https?:\/\//i.test(v.url))) throw new Problem("not_a_link");
  if (list.some((v) => isPlaylist(v.url))) throw new Problem("is_playlist");
  if (!models().length) throw new Problem("no_models");
  if (queue.length + list.length > MAX_QUEUE) throw new Problem("queue_full", { room: MAX_QUEUE - queue.length });
  const batch = { id: Date.now().toString(36), title: hasText(b.batch) ? b.batch.slice(0, 300) : "", of: list.length };
  const ids = list.map((v, i) => {
    const job = newJob({ ...choices(b), url: v.url.slice(0, 2000), title: hasText(v.title) ? v.title.slice(0, 300) : null, batch: { ...batch, n: i + 1 }, kept: !!b.keep });
    if (hasText(b.ledger)) try { mkdirSync(jobDir(job), { recursive: true }); saveInputs(jobDir(job), { ledger: b.ledger }); } catch {}
    enqueue(job);
    return job.id;
  });
  return json({ ok: true, ids });
}

async function playlist({ body, lang }) {
  const b = await body();
  if (!/^https?:\/\//i.test(b.url || "")) throw new Problem("not_a_link");
  return json({ ok: true, ...await readPlaylist(String(b.url).slice(0, 2000), b.cookies || defaultCookies(), lang) });
}

const next = ({ id }) => { if (!doNext(theJob(id))) throw new Problem("job_ended"); return json({ ok: true }); };
function cancelWaiting() {
  const n = queue.length;
  for (const j of [...queue]) cancelJob(j);
  return json({ ok: true, cancelled: n });
}

async function addJob({ body }) {
  const b = await body();
  if (b.videos) return addMany(b);
  const file = b.upload ? finishedUpload(b.upload) : null;
  if (!file && (!b.url || !/^https?:\/\//i.test(b.url))) throw new Problem("not_a_link");
  if (!file && isPlaylist(b.url)) throw new Problem("is_playlist");
  if (!models().length) throw new Problem("no_models");
  if (hasText(b.cur) && !isSrt(b.cur)) throw new Problem("not_srt");
  const job = newJob({
    ...(file ? { url: null, upload: file.name, title: file.title } : { url: String(b.url).slice(0, 2000) }),
    ...choices(b),
    ...(file ? { cookies: "none", captions: false } : {}),
  });
  if (file) {
    try { mkdirSync(jobDir(job), { recursive: true }); job.file = await file.moveTo(jobDir(job)); }
    catch (e) { purge(job); throw e; }
  }
  if (hasText(b.cur) || hasText(b.ledger)) {
    try {
      mkdirSync(jobDir(job), { recursive: true });
      saveInputs(jobDir(job), { cur: hasText(b.cur) ? b.cur : undefined, curName: b.curName, ledger: hasText(b.ledger) ? b.ledger : undefined });
    } catch {}
  }
  enqueue(job);
  return json({ ok: true, id: job.id });
}

const startUpload = async ({ body }) => json(beginUpload(await body()));
const uploadPart = async ({ req, id, query }) => json(await addPart(id, Number(query.get("at")), () => readBytes(req, UPLOAD_PART)));
const endUpload = ({ id }) => { dropUpload(id); return json({ ok: true }); };
// A phone's Share arrives here only when the service worker (webapp.js), which keeps what was
// shared for the main page, is not running yet.
const missedShare = () => new Response(null, { status: 303, headers: { location: "/?share=again" } });

const cancel = ({ id }) => { if (!cancelJob(theJob(id))) throw new Problem("job_ended"); return json({ ok: true }); };
const remove = ({ id }) => json({ ok: deleteJob(theJob(id)) });
const retry = ({ id, query }) => {
  const login = query.get("login");
  if (login && !ENGINE.cookies.some((c) => c.id === login)) throw new Problem("bad_request");
  return json({ ok: true, id: retryJob(theJob(id), login).id });
};

// A kept job is deleted only by its own Delete: not for being the oldest, nor by "clear".
async function keep({ body, id }) {
  const job = theJob(id);
  job.kept = !!(await body()).on;
  saveMeta(job);
  return json({ ok: true, kept: job.kept });
}

function clearFinished() {
  let n = 0;
  for (const j of [...jobs.values()])
    if (j.state !== "running" && j.state !== "queued" && !j.kept) { purge(j); n++; }
  return json({ ok: true, cleared: n });
}

// ---------------------------------------------------------------- one job's results
function subtitles({ id, query }) {
  const job = theJob(id);
  if (query.get("mark")) {                                // marked .srt:  /dl/<id>?mark=1&tc=0.5&tf=0.2
    const g = deckOf(job);
    if (!g) throw new Problem("no_report");
    return download(markedSrt(g.rep, clampT(query.get("tc"), contentT(job)), clampT(query.get("tf"), functionT(job)), g.inputs.funcWords),
      SRT_TYPE, `${packBase(job)}.marked`);
  }
  if (!job.srt || !existsSync(job.srt)) throw new Problem("not_found");
  return download(Bun.file(job.srt), SRT_TYPE, packBase(job));
}

function viewSubtitles({ id }) {
  const job = theJob(id);
  if (!job.srt || !existsSync(job.srt)) throw new Problem("not_found");
  return new Response(Bun.file(job.srt), { headers: { "content-type": "text/plain; charset=utf-8" } });
}

function audio({ req, id }) {
  const a = audioFile(jobDir(theJob(id)));
  if (!a) throw new Problem("not_found");
  return serveRange(req, a.path, a.type);
}

const hasConfidence = (job) => existsSync(join(jobDir(job), "out.json")) || existsSync(join(jobDir(job), "lowconf.json"));

function report({ id, lang }) {
  const job = theJob(id);
  if (!hasConfidence(job)) throw new Problem("no_report");
  return html(reportPage(job, !!audioFile(jobDir(job)), lang));
}

function pack({ id, query, lang }) {
  const job = theJob(id);
  const p = hasConfidence(job) && buildPack(job, jobDir(job), {
    tc: clampT(query.get("tc"), contentT(job)), tf: clampT(query.get("tf"), functionT(job)), runDir: RUN_DIR, appDir: DATA, lang });
  if (!p) throw new Problem("no_report");
  return download(p.zip, "application/zip", p.base, ".zip");
}

// ---------------------------------------------------------------- the report page's data
function deck({ id }) {
  const job = theJob(id), g = deckOf(job);
  if (!g) throw new Problem("no_report");
  return json({
    deck: g.deck,
    inputs: { ledger: g.inputs.ledger, ledgerFrom: g.inputs.ledgerFrom, curName: g.inputs.curName, curSavedAt: g.inputs.curSavedAt, curRev: savedRev([join(jobDir(job), "cur.srt")]) },
    review: loadReview(jobDir(job)),
    defaults: { tc: contentT(job), tf: functionT(job) },
  });
}

async function saveJobInputs({ body, id }) {
  const job = theJob(id);
  const b = await body();
  if (hasText(b.cur) && !isSrt(b.cur)) throw new Problem("not_srt");
  if (b.cur !== undefined) newerThan(b.base, [join(jobDir(job), "cur.srt")], (now) => now[0] === b.cur);
  saveInputs(jobDir(job), { cur: b.cur, ledger: b.ledger, curName: b.curName });
  if (b.tc != null) job.tc = clampT(b.tc, T_CONTENT);
  if (b.tf != null) job.tf = clampT(b.tf, T_FUNC);
  if (b.tc != null || b.tf != null) saveMeta(job);
  if (b.makeDefault && typeof b.ledger === "string") {
    try { writeAtomic(join(RUN_DIR, "ledger.default.txt"), b.ledger); } catch {}
  }
  return json({ ok: true });
}

const marks = ({ id }) => fresh(loadReview(jobDir(theJob(id))));

async function saveMark({ body, id }) {
  const job = theJob(id);
  const b = await body();
  if (typeof b.key !== "string" || !b.key || b.key.length > 600) throw new Problem("bad_request");
  return json(setReview(jobDir(job), b.key, b.state));
}

// ---------------------------------------------------------------- two devices, one subtitle
// A page gets the rev of the saved version it loads and sends it back as `base` when it saves. If
// another page or device has saved since, nothing is written: the answer (saved_elsewhere) has that
// version's rev and time, and the page asks. No base (an older page): saved as before.
const savedText = (files) => files.map((f) => { try { return readFileSync(f, "utf8"); } catch { return null; } });
const revOf = (texts) => (texts.every((t) => t === null) ? "" : createHash("sha256").update(JSON.stringify(texts)).digest("hex").slice(0, 16));
const savedRev = (files) => revOf(savedText(files));
// same(texts): what is saved is already what this page wants to save
function newerThan(base, files, same) {
  if (typeof base !== "string") return;
  const now = savedText(files), rev = revOf(now);
  if (!rev || rev === base || same(now)) return;
  const at = Math.max(...files.map((f) => { try { return statSync(f).mtimeMs; } catch { return 0; } }));
  throw new Problem("saved_elsewhere", { rev, at });
}

// ---------------------------------------------------------------- the subtitle editor
const jobEditor = ({ id, lang }) => html(editorPage(theJob(id), { lang }));

function editorData({ id }) {
  const job = theJob(id);
  const work = jobDir(job), g = deckOf(job), curFile = join(work, "cur.srt");
  const cur = g ? g.inputs.cur : (existsSync(curFile) ? readFileSync(curFile, "utf8") : "");
  const raw = job.srt && existsSync(job.srt) ? readFileSync(job.srt, "utf8") : "";
  const low = !g ? [] : buildListen(g.deck, contentT(job), functionT(job)).filter((r) => r.type.indexOf("低把握") === 0 && r.ctx)
    .map((r) => ({ ms: r.ms, x: r.ctx.x, p: r.p }));
  const base = packBase(job) + ".srt";
  return fresh({
    title: job.title, srt: cur || raw, srtFrom: cur ? "cur" : "raw",
    srtName: (cur && readJsonFile(join(work, "cur.meta.json"))?.name) || base,
    hasAudio: !!audioFile(work), low, rev: savedRev([curFile]),
  });
}

async function saveEditor({ body, id }) {
  const job = theJob(id);
  const b = await body();
  if (!isSrt(b.srt)) throw new Problem("empty_srt");
  const work = jobDir(job), curFile = join(work, "cur.srt");
  newerThan(b.base, [curFile], (now) => now[0] === b.srt);
  const had = saveInputs(work, { cur: b.srt, curName: typeof b.name === "string" ? b.name : "edited.srt" });
  return json({ ok: true, backup: had, rev: savedRev([curFile]) });
}

// ---------------------------------------------------------------- review inbox and sessions
const listInbox = () => fresh({ root: inbox.root, exists: existsSync(inbox.root), items: scanInbox() });

async function openFromInbox({ body }) {
  const b = await body();
  try {
    const rvPath = guardPath(b.path, "review.json"), rv = readJsonFile(rvPath);
    const srt = join(dirname(rvPath), (rv && rv.srt) || basename(rvPath).replace(/\.review\.json$/i, ".srt"));
    const r = await mcpTools.open_review({ srt_path: srt, review_path: rvPath });
    return json({ ok: true, url: "/review/" + r.session_id });
  } catch (e) { throw new Problem("bad_review", { text: String(e.message || e) }); }
}

const reviewSession = ({ id, lang }) => html(reviewPage(id, theReview(id), lang));

function reviewMedia({ req, id }) {
  const s = theReview(id);
  if (!s.media || !existsSync(s.media)) throw new Problem("not_found");
  return serveRange(req, s.media, MEDIA_TYPES[extname(s.media).toLowerCase()] || "application/octet-stream");
}

function reviewData({ id }) {
  const s = theReview(id);
  const o = outPaths(s.srt), decisions = readJsonFile(o.decisions);
  return fresh({
    srt: readFileSync(s.srt, "utf8"), srtName: basename(s.srt),
    review: s.review ? readJsonFile(s.review) : null, reviewName: s.review ? basename(s.review) : null,
    hasMedia: !!(s.media && existsSync(s.media)), mediaName: s.media ? basename(s.media) : null,
    isVideo: !!(s.media && /\.(mp4|mkv|webm|mov|m4v|avi)$/i.test(s.media)),
    edited: existsSync(o.edited) ? readFileSync(o.edited, "utf8") : null,
    // restore ✓/✕ only from a save this editor made (it names the edited srt it wrote)
    prior: decisions && decisions.srt_out && existsSync(o.edited) && Array.isArray(decisions.items) ? decisions.items : null,
    outputs: { edited: basename(o.edited), decisions: basename(o.decisions) },
    rev: savedRev([o.edited, o.decisions]),
  });
}

async function saveReview({ body, id }) {
  const s = theReview(id);
  const o = outPaths(s.srt), b = await body();
  if (!isSrt(b.srt)) throw new Problem("empty_srt");
  if (o.edited.toLowerCase() === s.srt.toLowerCase()) throw new Problem("would_overwrite");
  const dec = b.decisions && typeof b.decisions === "object" ? b.decisions : {};
  const out = { spec: "review-decisions/1", review: s.review ? basename(s.review) : (dec.review || null), srt_out: basename(o.edited),
    decided: dec.decided || new Date().toISOString(), items: Array.isArray(dec.items) ? dec.items : [] };
  newerThan(b.base, [o.edited, o.decisions], ([srt, was]) => {
    try { return srt === b.srt && JSON.stringify(JSON.parse(was).items) === JSON.stringify(out.items); } catch { return false; }
  });
  // keep whatever was there before (e.g. decisions another program wrote) — copies go to run\rv-backups
  const bdir = join(RUN_DIR, "rv-backups"), at = stamp();
  for (const f of [o.edited, o.decisions]) if (existsSync(f)) {
    try { mkdirSync(bdir, { recursive: true }); writeFileSync(join(bdir, at + "_" + basename(f)), readFileSync(f)); } catch {}
  }
  writeAtomic(o.edited, b.srt);
  writeAtomic(o.decisions, JSON.stringify(out, null, 2));
  s.saved = Date.now(); saveRv();
  return json({ ok: true, edited: o.edited, decisions: o.decisions, rev: savedRev([o.edited, o.decisions]) });
}

// ---------------------------------------------------------------- MCP (Streamable HTTP)
// Its answers follow the MCP protocol, not errors.js.
async function mcp({ req, lang, refuse }) {
  if (!authOk(req)) {
    refuse("wrong_mcp_key");
    return json({ jsonrpc: "2.0", error: { code: -32001, message: localize("需要正确的 Authorization: Bearer 密钥", lang, true) }, id: null }, 401);
  }
  if (req.method !== "POST") return mcpHandle(req);
  return mcpHandle(new Request(req.url, { method: "POST", headers: req.headers, body: await readText(req, MCP) }));
}

// ---------------------------------------------------------------- the table
// ctx: { guard, server(), settingsUi, devicesUi, supervised }
export function createHandler(ctx) {
  function restart({ query }) {
    // Without a watchdog nothing would start the server again.
    if (!ctx.supervised) throw new Problem("no_watchdog");
    const force = query.get("force") === "1", wasBusy = busy();
    requestRestart("requested from the web UI", force);
    return json({ ok: true, deferred: wasBusy && !force });
  }

  const find = createRouter([
    ["GET",  "/",                ({ req, query, lang }) => {
      // nothing to transcribe with yet: on this PC, start at the setup page
      if (!query.has("later") && setupNeeded() && isLocalRequest(req, ctx.server())) return new Response(null, { status: 302, headers: { location: "/setup", ...NO_STORE.headers } });
      return html(homePage(lang, isLocalRequest(req, ctx.server())));
    }],
    ["GET",  "/healthz",         healthz],
    ["GET",  "/api/status",      status],
    ["GET",  "/api/events",      events],
    ["POST", "/api/restart",     restart],
    ["*",    "/mcp",             mcp, MCP],

    ["GET",  "/api/jobs",        listJobs],
    ["POST", "/api/jobs",        addJob, SUBTITLES],
    ["POST", "/api/playlist",    playlist],
    ["POST", "/api/next/:id",    next],
    ["POST", "/api/cancel-waiting", cancelWaiting],
    ["POST", "/api/uploads",     startUpload],
    ["POST", "/api/upload/:id",  uploadPart, UPLOAD_PART],
    ["POST", "/api/upload-drop/:id", endUpload],
    ["POST", "/share",           missedShare, Infinity],
    ["POST", "/api/cancel/:id",  cancel],
    ["POST", "/api/delete/:id",  remove],
    ["POST", "/api/retry/:id",   retry],
    ["POST", "/api/keep/:id",    keep],
    ["POST", "/api/clear",       clearFinished],

    ["GET",  "/dl/:id",          subtitles],
    ["GET",  "/view/:id",        viewSubtitles],
    ["GET",  "/audio/:id",       audio],
    ["GET",  "/report/:id",      report],
    ["GET",  "/pack/:id",        pack],
    ["GET",  "/api/deck/:id",    deck],
    ["POST", "/api/inputs/:id",  saveJobInputs, SUBTITLES],
    ["GET",  "/api/review/:id",  marks],
    ["POST", "/api/review/:id",  saveMark],

    ["GET",  "/editor",          ({ lang }) => html(editorPage(null, { lang }))],
    ["GET",  "/editor/:id",      jobEditor],
    ["GET",  "/api/editor/:id",  editorData],
    ["POST", "/api/editor/:id",  saveEditor, SUBTITLES],

    ["GET",  "/api/inbox",       listInbox],
    ["POST", "/api/inbox/open",  openFromInbox],
    ["GET",  "/review/:id",      reviewSession],
    ["GET",  "/rv-media/:id",    reviewMedia],
    ["GET",  "/api/rv/:id",      reviewData],
    ["POST", "/api/rv/:id",      saveReview, SUBTITLES],
  ]);

  // Logged with who asked (log.js); everything else a page can do wrong is not worth a line.
  const REFUSED = new Set(["foreign_request", "not_paired", "this_pc_only", "pairing_blocked", "no_pairing_code", "wrong_code", "wrong_code_ended", "too_many", "too_large"]);
  const take = createBuckets();
  const refuser = (req, path) => (code) => {
    logRefused({ code, method: req.method, path, ip: requestClient(req, ctx.server()), via: req.headers.get("x-forwarded-for"), host: req.headers.get("host") });
  };

  // a Problem as an answer (errors.js says which form)
  function explain(p, req, path, lang) {
    const said = p.say(lang);
    if (path.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD"))
      return Response.json({ ok: false, error: said, code: p.code, ...p.extra }, { status: p.status, headers: { ...NO_STORE.headers, ...(p.extra.wait ? { "retry-after": String(p.extra.wait) } : {}) } });
    if (p.code === "foreign_request" || !(req.headers.get("accept") || "").includes("text/html")) return text(said, p.status);
    const page = html(pageShell({ lang, title: "Linecue", css: ".oops{max-width:560px;margin:18vh auto 0;padding:0 20px;text-align:center}.oops p{font-size:17px;margin-bottom:18px}",
      body: `<div class="oops"><p>${esc(said)}</p><a class="btn" href="/">${localize("回到任务列表", lang, true)}</a></div>` }));
    return new Response(page.body, { status: p.status, headers: page.headers });
  }

  return async function handle(req) {
    const url = new URL(req.url), path = url.pathname, refuse = refuser(req, path);
    let lang = "zh", res;
    try {
      lang = pickLang(req, conf.get("lang"));
      const foreign = checkRequest({ method: req.method, path, headers: req.headers }, { ...ctx.guard, lang });
      if (foreign) throw new Problem("foreign_request", { text: foreign });
      if (path !== "/healthz" && !path.startsWith("/icons/")) {      // the watchdog must always get its answer
        const wait = take(requestClient(req, ctx.server()));
        if (wait) throw new Problem("too_many", { wait });
      }
      res = ctx.devicesUi.gate(req, path, lang) || await answer(req, url, path, lang, refuse);
    } catch (e) {
      let p = e;
      if (!(e instanceof Problem)) { log.error(`${req.method} ${path} failed`, e); p = new Problem("server_error"); }
      if (REFUSED.has(p.code)) refuse(p.code);
      res = explain(p, req, path, lang);
    }
    if (req.method !== "GET" && req.method !== "HEAD" && res.status < 400) {
      if (path.startsWith("/api/devices/")) reconnectAll();
      changed();                                          // whatever it did, the open pages look again
    }
    return secure(res);
  };

  async function answer(req, url, path, lang, refuse) {
    const changes = req.method !== "GET" && req.method !== "HEAD", hit = find(req.method, path);
    if (changes) checkLength(req, hit?.max ?? SMALL);
    const own = (req.method === "GET" ? appRoute(path, url.searchParams) : null)
      || await setupRoute(req, path, lang, isLocalRequest(req, ctx.server()), () => readJson(req))
      || await updateRoute(req, path, isLocalRequest(req, ctx.server()), () => readJson(req))
      || await ctx.settingsUi.route(req, path, lang, isLocalRequest(req, ctx.server()))
      || await ctx.devicesUi.route(req, path, lang);
    if (own) return own;
    if (!hit) throw new Problem("not_found");
    return hit.handler({ req, query: url.searchParams, lang, id: hit.id, refuse, body: () => readJson(req, hit.max) });
  }
}
