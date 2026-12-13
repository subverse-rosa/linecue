// bun tests/server-test.mjs — starts the real server on an empty temporary data folder with
// stand-in tools (tests/fixtures/stub-tool.mjs: no network, no Whisper), then checks:
//   • a job runs from link to subtitles and its review data;
//   • the login copy made for yt-dlp is gone after each job, and leftovers after a start;
//   • a file sent in parts: limits, going on after a break, and what is left of it afterwards;
//   • saving leaves no temporary files behind;
//   • every page loads in Chinese and in English (English pages: no Chinese left outside scripts);
//   • with Edge installed: no console errors or failed loads on any page (headless, via CDP);
//   • Settings: validation, "this PC only", backups, restart refusal without a watchdog;
//   • live updates (/api/events): what is sent, only when it changes, and cut off with the device;
//   • refusals: one shape with a fixed code, a page in a browser, and what the log says of them;
//   • devices: who must pair, pairing codes, cookies, rename/remove, rate limit;
//   • the host check, /mcp's key, and that secrets and cookies are never served.
// Private modules are not loaded (modulesDir points at an empty folder): this tests the public core.
// Needs Bun (the server is a Bun program). Leaves nothing behind but a cached stub in %TEMP%.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, linkSync, copyFileSync, rmSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { hostname, tmpdir } from "node:os";
import { ERRORS } from "../errors.js";
import { BURST, MAX_PAGES_EACH, MAX_QUEUE, MAX_UPLOAD, SMALL, SUBTITLES, UPLOAD_PART } from "../limits.js";
import { stubTool } from "./fixtures/stub.mjs";

const APP = join(import.meta.dir, "..");
const FIX = join(import.meta.dir, "fixtures");
const BUN = process.execPath;
let fail = 0, pass = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await f(); if (v) return v; } return null; };
// one page's connection to /api/events: { status, type, got: [{ name, d }], ended, stop() }
async function listen(query = "", headers = {}) {
  const ac = new AbortController(), r = await fetch(U + "/api/events" + query, { headers, signal: ac.signal });
  const s = { status: r.status, type: r.headers.get("content-type") || "", got: [], ended: false, stop: () => ac.abort() };
  if (r.status !== 200) return s;
  (async () => {
    const dec = new TextDecoder(); let buf = "";
    try {
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
          const m = /^event: (\w+)\ndata: (.*)$/.exec(buf.slice(0, i));
          s.got.push(m ? { name: m[1], d: JSON.parse(m[2]) } : { name: "unreadable", d: buf.slice(0, i) });
        }
      }
    } catch {}
    s.ended = true;
  })();
  return s;
}

const stub = stubTool();
const DATA = mkdtempSync(join(tmpdir(), "yt-srt-test-"));
const put = (rel) => { const f = join(DATA, rel); mkdirSync(dirname(f), { recursive: true }); try { linkSync(stub, f); } catch { copyFileSync(stub, f); } };
put("bin/yt-dlp.exe"); put("bin/ffmpeg/ffmpeg.exe"); put("bin/ffmpeg/ffprobe.exe"); put("bin/whisper-cpu/whisper-cli.exe");
mkdirSync(join(DATA, "models")); writeFileSync(join(DATA, "models", "ggml-small.bin"), "stub");
mkdirSync(join(DATA, "no-modules"));
const PORT = 20000 + Math.floor(Math.random() * 9000);
writeFileSync(join(DATA, "config.json"), JSON.stringify({ port: PORT, bind: "local", lang: "", modulesDir: join(DATA, "no-modules"), cookieBrowser: "none" }, null, 2));
writeFileSync(join(DATA, "cookies.txt"), "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tCANARY_COOKIE\tcanary-cookie-value\n");
mkdirSync(join(DATA, "run"));                             // what a crash, or an older version, left behind
for (const f of ["cookies-file.txt", "cookies-job-old.txt", "cookies-job-old.txt.0a1b2c3d.tmp"]) writeFileSync(join(DATA, "run", f), "canary-cookie-value");
writeFileSync(join(DATA, "run", "cookies-of-mine.txt"), "not ours");

const U = `http://127.0.0.1:${PORT}`;
const server = spawn(BUN, ["yt-srt-server.js"], { cwd: APP, env: { ...process.env, YTSRT_DATA: DATA, YTSRT_STUB_FIXTURES: FIX, YTSRT_SUPERVISED: "" }, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (d) => (log += d)); server.stderr.on("data", (d) => (log += d));

// ---- files sent in parts
async function uploads(post) {
  const jobMeta = (id) => { try { return JSON.parse(readFileSync(join(DATA, "jobs", id, "meta.json"), "utf8")); } catch { return null; } };
  const ended = (id) => until(() => { const m = jobMeta(id); return m && ["done", "error", "cancelled"].includes(m.state) && m; });
  const bytes = (id, at, body, headers = {}) => fetch(`${U}/api/upload/${id}?at=${at}`, { method: "POST", headers: { origin: U, ...headers }, body });
  const parts = () => existsSync(join(DATA, "jobs", "_uploads")) ? readdirSync(join(DATA, "jobs", "_uploads")) : [];
  const media = Buffer.alloc(UPLOAD_PART + 5000, 7), about = { name: "..\\\\..\\\\课程 01: <b>.mp4", size: media.length, type: "video/mp4", key: "k1" };
  const no = async (what, r, code) => { const x = await r, j = await x.json().catch(() => ({})); ok("upload refused: " + what, j.ok === false && j.code === code, x.status + " " + JSON.stringify(j)); return j; };
  await no("not media", post("/api/uploads", { name: "notes.txt", size: 5, type: "text/plain" }), "not_media");
  await no("empty", post("/api/uploads", { name: "a.mp4", size: 0 }), "not_media");
  await no("too big", post("/api/uploads", { name: "a.mp4", size: MAX_UPLOAD + 1 }), "too_large");
  await no("no size", post("/api/uploads", { name: "a.mp4", size: "5" }), "bad_request");
  await no("from another site", post("/api/uploads", about, { origin: "http://evil.example" }), "foreign_request");
  const up = await (await post("/api/uploads", about)).json();
  ok("upload: begins", /^[\w-]{16}$/.test(up.id) && up.at === 0 && up.part === UPLOAD_PART, JSON.stringify(up));
  ok("upload: first part", (await (await bytes(up.id, 0, media.subarray(0, UPLOAD_PART))).json()).at === UPLOAD_PART);
  ok("upload: the same part again is told where to go on", (await no("twice", bytes(up.id, 0, media.subarray(0, UPLOAD_PART)), "upload_at")).at === UPLOAD_PART);
  await no("more than the file", bytes(up.id, UPLOAD_PART, Buffer.alloc(6000)), "upload_at");
  await no("a part too large", bytes(up.id, UPLOAD_PART, Buffer.alloc(UPLOAD_PART + 1)), "too_large");
  await no("unfinished as a job", post("/api/jobs", { upload: up.id }), "upload_at");
  const goOn = await (await post("/api/uploads", about)).json();
  ok("upload: the same file goes on where it stopped", goOn.id === up.id && goOn.at === UPLOAD_PART, JSON.stringify(goOn));
  const two = await Promise.all([1, 2].map(() => bytes(up.id, UPLOAD_PART, media.subarray(UPLOAD_PART)).then((r) => r.status)));
  ok("upload: two at once, one is written", two.sort().join() === "200,409", two.join());
  for (const bad of ["../../config", "..%2F..%2Fconfig", "nothing", "A".repeat(16)]) await no("id " + bad, bytes(bad, 0, "x"), bad.includes("../") ? "not_found" : "no_upload");
  const uj = (await (await post("/api/jobs", { upload: up.id, lang: "en", dtw: true })).json()).id;
  const um = await ended(uj);
  ok("upload: transcribed", um?.state === "done" && um.upload.includes("课程 01") && um.title.endsWith("课程 01: <b>") && !um.url, JSON.stringify(um && { s: um.state, e: um.error, t: um.title, l: um.log }));
  ok("upload: nothing left over, only the small copy kept", parts().length === 0 && readdirSync(join(DATA, "jobs", uj)).filter((f) => f.startsWith("source")).join() === "source.flac", parts() + " | " + readdirSync(join(DATA, "jobs", uj)));
  await no("used twice", post("/api/jobs", { upload: up.id }), "no_upload");
  const shown = (await (await fetch(U + "/api/jobs")).json()).find((j) => j.id === uj);
  ok("upload: the page gets the file's name, not where it is", shown.file === um.upload && !JSON.stringify(shown).includes("_uploads") && !JSON.stringify({ ...shown, log: [] }).includes("source."), JSON.stringify(shown));
  const ur = (await (await post("/api/retry/" + uj)).json()).id;
  await post("/api/delete/" + uj);
  const rm = await ended(ur);
  ok("upload: transcribed again, after the first job is gone", rm?.state === "done" && rm.title === um.title && existsSync(join(DATA, "jobs", ur, "source.flac")) && !existsSync(join(DATA, "jobs", uj, "meta.json")), JSON.stringify(rm && { s: rm.state, e: rm.error }));
  const list = Buffer.from("#EXTM3U\nC:/secret.mp3\n"), fake = await (await post("/api/uploads", { name: "fake.mp4", size: list.length })).json();
  await bytes(fake.id, 0, list);
  const fm = await ended((await (await post("/api/jobs", { upload: fake.id })).json()).id);
  ok("upload: not really media, said plainly", fm?.state === "error" && fm.error.includes("读不出这个文件里的声音") && /Could not read any sound/.test(fm.errorEn), JSON.stringify(fm && { e: fm.error, en: fm.errorEn }));
  await post("/api/delete/" + fm.id); await post("/api/delete/" + ur);
  const gone = await (await post("/api/uploads", { name: "b.mp3", size: 9 })).json();
  ok("upload: taken back", (await post("/api/upload-drop/" + gone.id)).status === 200 && parts().length === 0, parts().join());
  const share = await fetch(U + "/share", { method: "POST", body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" }, redirect: "manual" });
  ok("share: before the worker runs, the page asks again", share.status === 303 && share.headers.get("location") === "/?share=again");
}

async function main() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(U + "/healthz")).ok) break; } catch {} await sleep(250); }
  const hz = await (await fetch(U + "/healthz")).json();
  ok("server up", hz.ok === true);
  ok("setup not asked for", hz.setup === false);
  ok("no environment problems", !(hz.problems || []).some((x) => x.sev === "bad"), JSON.stringify(hz.problems));

  // ---- a job, link to subtitles
  const post = (path, body, headers = {}) => fetch(U + path, { method: "POST", headers: { "content-type": "application/json", origin: U, ...headers }, body: JSON.stringify(body ?? {}), redirect: "manual" });
  const jobsNow = async () => (await fetch(U + "/api/jobs")).json();
  const refusal0 = async (what, body, code) => { const r = await post("/api/jobs", body), j = await r.json(); ok("refused: " + what, r.status === 400 && j.code === code, JSON.stringify(j)); };
  const created = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=test", lang: "en" })).json();
  ok("job created", !!created.id, JSON.stringify(created));
  let job = null;
  for (let i = 0; i < 120; i++) {
    const list = await (await fetch(U + "/api/jobs", { headers: { origin: U } })).json();
    job = (list.jobs || list).find?.((j) => j.id === created.id);
    if (job && ["done", "error", "cancelled"].includes(job.state)) break;
    await sleep(250);
  }
  ok("job done", job && job.state === "done", JSON.stringify(job && { state: job.state, error: job.error }));
  const srt = await (await fetch(U + "/dl/" + created.id)).text();
  ok("subtitles downloadable", srt.includes("quick brown fox"));
  const st = await (await fetch(U + "/api/status")).json();
  ok("status lists the job with review data", st.jobs.some((j) => j.id === created.id && j.report === true));
  ok("subtitles: no spaces around the lines", !/^[ \t]|[ \t]\r?$/m.test(srt), JSON.stringify(srt.slice(0, 120)));
  ok("review data written", existsSync(join(DATA, "jobs", created.id, "lowconf.json")));

  // ---- login copies
  const runFiles = () => readdirSync(join(DATA, "run"));
  ok("cookies: leftovers removed at start", !runFiles().some((f) => /^cookies-(file|job)/.test(f)), runFiles().join());
  ok("cookies: other files in run untouched", runFiles().includes("cookies-of-mine.txt"));
  const own = readFileSync(join(DATA, "cookies.txt"), "utf8");
  for (const [what, url, state] of [["done", "https://www.youtube.com/watch?v=login", "done"], ["failed", "https://www.youtube.com/watch?v=fail", "error"]]) {
    const c = await (await post("/api/jobs", { url, lang: "en", cookies: "file" })).json();
    const metaFile = join(DATA, "jobs", c.id, "meta.json");
    let m = null;
    for (let i = 0; i < 120 && !["done", "error"].includes(m?.state); i++) { await sleep(100); try { m = JSON.parse(readFileSync(metaFile, "utf8")); } catch {} }
    ok(`cookies, ${what} job: ends as expected`, m?.state === state, JSON.stringify(m && { s: m.state, e: m.error }));
    ok(`cookies, ${what} job: yt-dlp got the login`, (m?.log || []).some((l) => String(l.t ?? l).includes("login received")));
    await sleep(100);
    ok(`cookies, ${what} job: copy removed`, !runFiles().some((f) => f.startsWith("cookies-job")), runFiles().join());
  }
  // YouTube asks who is there: the job says a login is wanted, and trying again with one works
  const jobOf = async (id) => (await (await fetch(U + "/api/jobs")).json()).find((j) => j.id === id);
  const over = (id) => until(async () => { const j = await jobOf(id); return ["done", "error"].includes(j?.state) && j; });
  const robot = await over((await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=robot", lang: "en", cookies: "none" })).json()).id);
  ok("login wanted: said", robot?.state === "error" && robot.askLogin === true, JSON.stringify(robot));
  ok("login wanted: not for other failures", (await (await fetch(U + "/api/jobs")).json()).some((j) => j.state === "error" && j.askLogin === false));
  ok("login wanted: unknown one refused", (await (await post(`/api/retry/${robot.id}?login=x`)).json()).code === "bad_request");
  const again = await over((await (await post(`/api/retry/${robot.id}?login=file`)).json()).id);
  ok("login wanted: again with one", again?.state === "done" && again.askLogin === false, JSON.stringify(again));
  await post("/api/delete/" + again.id); await post("/api/delete/" + robot.id);
  ok("cookies: the user's own file unchanged", readFileSync(join(DATA, "cookies.txt"), "utf8") === own);

  await uploads(post);

  // ---- live updates
  const bar = await listen(), home = await listen("?jobs=1", { cookie: "ytsrt_lang=en" }), kinds = (s) => s.got.map((e) => e.name);
  ok("live: event stream", bar.status === 200 && bar.type.startsWith("text/event-stream"), bar.type);
  await until(() => home.got.length >= 3 && bar.got.length >= 1);
  ok("live: a page gets the status first", kinds(bar).join() === "status", kinds(bar).join());
  ok("live: the main page gets everything first", kinds(home).join() === "status,jobs,health", kinds(home).join());
  const all = home.got.find((e) => e.name === "jobs")?.d;
  const same = await (await fetch(U + "/api/jobs", { headers: { cookie: "ytsrt_lang=en" } })).json();
  ok("live: same list as /api/jobs", JSON.stringify(all?.jobs) === JSON.stringify(same) && all.order.join() === same.map((j) => j.id).join());
  ok("live: errors in the page's language", all.jobs.some((j) => j.state === "error" && j.error) && !/[\u4e00-\u9fff]/.test(all.jobs.find((j) => j.state === "error").error));
  await sleep(1500);
  ok("live: nothing sent while nothing changes", bar.got.length === 1 && home.got.length === 3, kinds(home).join());
  const at = Date.now(), lj = (await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=live", lang: "en" })).json()).id;
  await until(() => home.got.length > 4);
  ok("live: a new job shows at once", home.got.some((e) => e.name === "jobs" && e.d.order[0] === lj) && Date.now() - at < 1000, String(Date.now() - at));
  const stateOf = (s) => s.got.filter((e) => e.name === "status").at(-1)?.d;
  await until(() => stateOf(bar).jobs.find((j) => j.id === lj)?.state === "done" && stateOf(bar).running === 0);
  await sleep(1200);
  const news = home.got.slice(3).filter((e) => e.name === "jobs");
  ok("live: only the job that changed is sent", news.length > 0 && news.every((e) => e.d.jobs.every((j) => j.id === lj)));
  ok("live: the job ends as done, with its counts", news.flatMap((e) => e.d.jobs).at(-1)?.state === "done" && !!news.flatMap((e) => e.d.jobs).at(-1)?.sum);
  ok("live: the top bar's counts return to zero", stateOf(bar).running === 0 && stateOf(bar).queued === 0);
  const sent = home.got.length;
  await post("/api/delete/" + lj);
  await until(() => home.got.length > sent);
  ok("live: a deleted job leaves the list", !home.got.filter((e) => e.name === "jobs").at(-1).d.order.includes(lj));
  ok("live: the beat", !!(await until(() => kinds(bar).includes("beat"), 17000)));
  ok("live: refused to another site", (await listen("", { "sec-fetch-site": "cross-site" })).status === 403);
  ok("live: HEAD ends", (await fetch(U + "/api/events", { method: "HEAD", signal: AbortSignal.timeout(3000) }).catch(() => ({}))).status === 200);
  bar.stop(); home.stop();

  // ---- playlists, and several videos at once
  {
    const list = async (url) => { const r = await post("/api/playlist", { url, cookies: "none" }); return { s: r.status, ...(await r.json()) }; };
    const pl = await list("https://www.youtube.com/playlist?list=PLtest");
    ok("playlist: read", pl.ok && pl.title === "讲座 <b>系列</b>" && pl.items.map((v) => v.id + v.off).join() === "listvideo01,listvideo02,listvideo03private,listvideo04live" && pl.items[0].sec === 61, JSON.stringify(pl));
    ok("playlist: a channel without its Shorts", (await list("https://www.youtube.com/@someone")).items?.map((v) => v.id).join() === "aaaaaaaaaa1");
    const cut = await list("https://www.youtube.com/playlist?list=many501");
    ok("playlist: a very long one is cut, and says so", cut.items.length === 500 && cut.more === true);
    const gone = await list("https://www.youtube.com/playlist?list=gone"), robot2 = await list("https://www.youtube.com/playlist?list=robot");
    ok("playlist: why it cannot be read", gone.code === "bad_playlist" && robot2.code === "bad_playlist" && /私人/.test(gone.error) && /机器人/.test(robot2.error), gone.error + " | " + robot2.error);
    ok("playlist: no login copy left", !readdirSync(join(DATA, "run")).some((f) => f.startsWith("cookies-job-")));
    await refusal0("a playlist is not one video", { url: "https://www.youtube.com/playlist?list=PLtest" }, "is_playlist");
    await refusal0("nor one of several", { videos: [{ url: "https://www.youtube.com/@someone/videos" }] }, "is_playlist");
    await refusal0("several: nothing chosen", { videos: [] }, "not_a_link");
    await refusal0("several: not links", { videos: [{ url: "https://youtu.be/x" }, { url: "file:///c:/x" }] }, "not_a_link");
    const full = await (await post("/api/jobs", { videos: Array.from({ length: MAX_QUEUE + 1 }, (_, i) => ({ url: "https://youtu.be/" + i })) })).json();
    ok("several: too many, none added", full.code === "queue_full" && full.room === MAX_QUEUE && !(await jobsNow()).some((j) => j.batch));
    const r = await (await post("/api/jobs", { batch: pl.title, keep: true, lang: "en", videos: ["slowone0001", "listvideo02", "listvideo01", "listvideo05"].map((id) => ({ url: "https://www.youtube.com/watch?v=" + id, title: "T " + id })) })).json();
    const mine = async () => { const l = await jobsNow(); return r.ids.map((id) => l.find((j) => j.id === id)); };
    await until(async () => (await mine())[0].state === "running");
    const m = await mine();
    ok("several: in order, with their titles", m.map((j) => j.state + j.queuePos).join() === "running0,queued1,queued2,queued3" && m[1].title === "T listvideo02" && m[1].batch.n === 2 && m[1].batch.of === 4 && m.every((j) => j.kept), JSON.stringify(m.map((j) => [j.state, j.queuePos, j.title, j.batch])));
    ok("queue: do next", (await post("/api/next/" + r.ids[3])).status === 200 && (await mine()).map((j) => j.queuePos).join() === "0,2,3,1" && (await post("/api/next/" + r.ids[0])).status === 409);
    const st = (await (await fetch(U + "/api/status")).json()).jobs.find((j) => j.id === r.ids[0]);
    ok("several: the pages know how many are left", st.batch?.left === 4 && st.batch.done === 0, JSON.stringify(st));
    ok("queue: cancel the waiting ones", (await (await post("/api/cancel-waiting")).json()).cancelled === 3 && (await mine()).map((j) => j.state).join() === "running,cancelled,cancelled,cancelled");
    ok("several: the first one ends as usual", !!(await until(async () => (await mine())[0].state === "done")));
    const again = (await (await post("/api/retry/" + r.ids[1])).json()).id;
    ok("several: one tried again keeps its name, and is on its own", !!(await until(async () => { const j = (await jobsNow()).find((x) => x.id === again); return j.state === "done" && j.title === "T listvideo02" && j.batch.n === 2 && j.kept; })) && !(await (await fetch(U + "/api/status")).json()).jobs.find((j) => j.id === again).batch);
    for (const id of [...r.ids, again]) await post("/api/delete/" + id);
  }

  // ---- saving from the editor
  const edited = srt.replace("quick brown fox", "quick red fox");
  ok("editor: saved", (await post("/api/editor/" + created.id, { srt: edited, name: "x.srt" })).status === 200);
  ok("editor: saved again, earlier version kept", (await (await post("/api/editor/" + created.id, { srt: edited + "\n", name: "x.srt" })).json()).backup === true);
  // two devices: the second to save is asked
  {
    const load = async () => (await fetch(U + "/api/editor/" + created.id)).json(), save = (body) => post("/api/editor/" + created.id, { name: "x.srt", ...body });
    const edits = () => readdirSync(join(DATA, "jobs", created.id, "edits")).length;
    const phone = await load(), pc = await load(), fox = (w) => srt.replace("quick brown fox", "quick red " + w);
    const first = await (await save({ srt: fox("fox one"), base: phone.rev })).json();
    ok("two devices: the first saves", first.ok && first.rev && first.rev !== phone.rev);
    const n0 = edits(), late = await save({ srt: fox("fox two"), base: pc.rev }), said = await late.json();
    ok("two devices: the second is asked", late.status === 409 && said.code === "saved_elsewhere" && said.rev === first.rev && Math.abs(said.at - Date.now()) < 60000, JSON.stringify(said));
    ok("two devices: nothing was written", (await load()).srt === fox("fox one") && edits() === n0);
    ok("two devices: the same text again is fine", (await save({ srt: fox("fox one"), base: pc.rev })).status === 200);
    ok("two devices: mine, after being asked", (await save({ srt: fox("fox two"), base: said.rev })).status === 200 && (await load()).srt === fox("fox two")
      && readdirSync(join(DATA, "jobs", created.id, "edits")).some((f) => readFileSync(join(DATA, "jobs", created.id, "edits", f), "utf8") === fox("fox one")));
    const d0 = await (await fetch(U + "/api/deck/" + created.id)).json();
    ok("two devices: the report page too", (await post("/api/inputs/" + created.id, { cur: srt, base: pc.rev })).status === 409 && d0.inputs.curRev === (await load()).rev);
    const n1 = edits();
    ok("report page: replaced subtitles are kept", (await post("/api/inputs/" + created.id, { cur: edited, base: d0.inputs.curRev })).status === 200 && edits() === n1 + 1);
  }
  ok("editor: text on disk", readFileSync(join(DATA, "jobs", created.id, "cur.srt"), "utf8").includes("quick red fox"));
  const left = readdirSync(DATA, { recursive: true }).filter((f) => String(f).endsWith(".tmp"));
  ok("no temporary files left", left.length === 0, left.join());

  // ---- pages in both languages
  const PAGES = ["/", "/editor", "/settings", "/devices", "/pair", "/offline", "/report/" + created.id, "/editor/" + created.id];
  const CJK = /[\u3400-\u9fff\u3000-\u303f\uff01-\uff5e]/;
  for (const lang of ["zh", "en"]) for (const p of PAGES) {
    const r = await fetch(U + p, { headers: { cookie: "ytsrt_lang=" + lang, accept: "text/html" } });
    const html = await r.text();
    ok(`${lang} ${p} loads`, r.status === 200, String(r.status));
    const inPage = html.match(/<script(?![^>]*\ssrc=)[^>]*>|<[^>]*\son[a-z]+\s*=[^>]*>/);
    ok(`${lang} ${p} has no script inside it`, !inPage, inPage?.[0].slice(0, 200));
    ok(`${lang} ${p} security header`, /script-src 'self';/.test(r.headers.get("content-security-policy")));
    if (p === "/offline") continue;                       // both languages by design
    const files = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
    for (const f of files) {
      const s = await fetch(U + f);
      ok(`${lang} ${p} script ${f}`, s.status === 200 && f.includes(`.${lang}.js?v=`) && /^text\/javascript/.test(s.headers.get("content-type")) && /immutable/.test(s.headers.get("cache-control")), s.status + " " + s.headers.get("cache-control"));
    }
    ok(`${lang} ${p} has its scripts`, files.length >= (p === "/pair" ? 1 : 2), files.join());
    ok(`${lang} ${p} lang tag`, html.includes(`<html lang="${lang}"`));
    if (lang === "en") {
      const visible = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "")
        .replace(/切换到中文/g, "").replace(/中文/g, "");
      const m = visible.match(new RegExp(".{0,30}" + CJK.source + ".{0,30}"));
      ok(`en ${p} has no Chinese left`, !m, m && JSON.stringify(m[0]));
    }
  }

  // ---- page scripts and the headers every answer has
  const stale = await fetch(U + "/static/home.en.js?v=0123456789ab");
  ok("scripts: a page from before an update gets today's, and does not keep it", stale.status === 200 && stale.headers.get("cache-control") === "no-store");
  ok("scripts: others do not exist", (await Promise.all(["nothing.en.js", "home.js", "..%2Fsecrets.json", "__proto__"].map((x) => fetch(U + "/static/" + x)))).every((r) => r.status === 404));
  for (const p of ["/api/jobs", "/healthz", "/api/nothing", "/dl/" + created.id, "/audio/" + created.id, "/icons/icon-192.png", "/static/home.en.js", "/report/gone"]) {
    const h = (await fetch(U + p)).headers;
    ok("headers: " + p, /default-src 'self'/.test(h.get("content-security-policy")) && !/script-src[^;]*unsafe/.test(h.get("content-security-policy")) && h.get("x-content-type-options") === "nosniff"
      && h.get("x-frame-options") === "DENY" && h.get("cross-origin-resource-policy") === "same-origin" && h.get("referrer-policy") === "same-origin", JSON.stringify([...h]));
  }

  // ---- the host check, /mcp, secrets
  ok("foreign Host refused", (await fetch(U + "/", { headers: { host: "evil.example.com" } })).status === 403);
  ok("/mcp needs its key", (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status === 401);
  const token = JSON.parse(readFileSync(join(DATA, "secrets.json"), "utf8")).mcpToken;
  for (const p of ["/secrets.json", "/config.json", "/cookies.txt", "/dl/..%2Fsecrets.json", "/view/..%2F..%2Fsecrets.json",
                   "/rv-media/?path=" + encodeURIComponent(join(DATA, "secrets.json")), "/rv-media/?path=" + encodeURIComponent(join(DATA, "cookies.txt")),
                   "/audio/..%2F..%2Fcookies.txt", "/pack/..%2Fsecrets.json"]) {
    const body = await (await fetch(U + p)).text();
    ok("not served: " + p, !body.includes(token) && !body.includes("canary-cookie-value"));
  }

  // ---- refusals: one shape, fixed codes
  const refusal = async (what, res, code) => {
    const r = await res, j = await r.json().catch(() => null);
    ok(`refusal: ${what} = ${code}`, r.status === ERRORS[code][0] && j?.ok === false && j.code === code && typeof j.error === "string" && j.error.length > 3, r.status + " " + JSON.stringify(j));
    return j;
  };
  const raw = (path, body) => fetch(U + path, { method: "POST", headers: { "content-type": "application/json", origin: U }, body });
  for (const p of ["/api/cancel/x", "/api/delete/x", "/api/retry/x", "/api/inputs/x", "/api/review/x", "/api/editor/x", "/api/keep/x"]) await refusal("POST " + p, post(p), "no_job");
  for (const p of ["/api/deck/x", "/api/review/x", "/api/editor/x"]) await refusal("GET " + p, fetch(U + p), "no_job");
  await refusal("unknown API address", fetch(U + "/api/nothing"), "not_found");
  await refusal("unknown POST", post("/nothing"), "not_found");
  await refusal("cancel a finished job", post("/api/cancel/" + created.id), "job_ended");
  await refusal("not a link", post("/api/jobs", { url: "hello" }), "not_a_link");
  await refusal("broken JSON", raw("/api/jobs", "{"), "bad_request");
  await refusal("JSON null", raw("/api/jobs", "null"), "bad_request");
  await refusal("settings, broken JSON", raw("/api/settings", "{"), "bad_request");
  await refusal("not an .srt", post("/api/jobs", { url: "https://www.youtube.com/watch?v=x", cur: "hello" }), "not_srt");
  await refusal("empty subtitles", post("/api/editor/" + created.id, { srt: "" }), "empty_srt");
  await refusal("no review session", fetch(U + "/api/rv/x"), "no_review");
  await refusal("a file outside the folders", post("/api/inbox/open", { path: "C:\\Windows\\win.ini" }), "bad_review");
  await refusal("another site", fetch(U + "/api/jobs", { headers: { "sec-fetch-site": "cross-site" } }), "foreign_request");
  await refusal("restart without a watchdog", post("/api/restart"), "no_watchdog");
  const inEnglish = await refusal("in English", fetch(U + "/api/deck/x", { headers: { cookie: "ytsrt_lang=en" } }), "no_job");
  ok("refusal: text in the page's language", !CJK.test(inEnglish.error), inEnglish.error);
  for (const lang of ["zh", "en"]) {
    const r = await fetch(U + "/report/gone", { headers: { accept: "text/html", cookie: "ytsrt_lang=" + lang } }), h = await r.text();
    ok(`refusal: a page in a browser (${lang})`, r.status === 404 && h.includes('<html lang="' + lang + '"') && h.includes('class="oops"') && h.includes('href="/"'));
  }
  ok("refusal: plain text for a program", (await (await fetch(U + "/dl/gone")).text()).length < 60);
  ok("a damaged cookie does no harm", (await fetch(U + "/", { headers: { cookie: "ytsrt_dev=%E0%A4%A" } })).status === 200);

  // ---- too much
  await refusal("a mark that is too large", post("/api/review/" + created.id, { key: "k", state: "x".repeat(SMALL) }), "too_large");
  await refusal("settings that are too large", post("/api/settings", { changes: {}, x: "x".repeat(SMALL) }), "too_large");
  await refusal("subtitles that are too large", post("/api/editor/" + created.id, { srt: srt + "x".repeat(SUBTITLES) }), "too_large");
  await refusal("too large, to no address", post("/api/nothing", { x: "x".repeat(SMALL) }), "too_large");
  const big = Array.from({ length: 12000 }, (_, i) => `${i + 1}\r\n${new Date(i * 3000).toISOString().slice(11, 23).replace(".", ",")} --> ${new Date(i * 3000 + 2900).toISOString().slice(11, 23).replace(".", ",")}\r\n${"字幕".repeat(20)}\r\n`).join("\r\n");
  ok("limits: ten hours of subtitles are saved whole", (await post("/api/editor/" + created.id, { srt: big, name: "big.srt" })).status === 200
    && readFileSync(join(DATA, "jobs", created.id, "cur.srt"), "utf8").length >= big.length, (big.length / 1e6).toFixed(1) + " MB");
  await post("/api/editor/" + created.id, { srt: edited, name: "x.srt" });

  // ---- a fault in the server: the answer says little, the log says what
  const logText = () => readFileSync(join(DATA, "logs", "yt-srt.log"), "utf8");
  const gone = join(DATA, "jobs", "gone.srt");
  writeFileSync(gone, srt);
  const session = (await (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open_review", arguments: { srt_path: gone } } },
    { authorization: "Bearer " + token, accept: "application/json, text/event-stream" })).json()).result.structuredContent.session_id;
  rmSync(gone);
  const fault = await refusal("a fault in the server", fetch(U + "/api/rv/" + session), "server_error");
  ok("fault: nothing of the inside in the answer", !/gone\.srt|ENOENT|at /.test(fault.error));
  ok("fault: cause in the log", /ERROR GET \/api\/rv\/\S+ failed\n.*ENOENT[\s\S]*routes\.js/.test(logText()));
  ok("log: starts and jobs", /INFO  started: http:/.test(logText()) && logText().includes(`[${created.id}] Done.`) && /WARN  \[\w+\] ERROR:/.test(logText()));

  // ---- Settings
  const bad = await post("/api/settings", { changes: { keepJobs: "0" } });
  ok("settings: out-of-range refused", bad.status === 400);
  ok("settings: unknown key refused", (await post("/api/settings", { changes: { mcpToken: "x" } })).status === 400);
  const saved = await (await post("/api/settings", { changes: { keepJobs: "30" } })).json();
  ok("settings: saved", saved.ok && saved.changed.includes("keepJobs"), JSON.stringify(saved));
  ok("settings: config written", JSON.parse(readFileSync(join(DATA, "config.json"), "utf8")).keepJobs === 30);
  ok("settings: backup kept", existsSync(join(DATA, "backups")) && readdirSync(join(DATA, "backups")).length >= 1);
  await post("/api/settings", { changes: { keepJobs: "" } });
  // common settings apply at once; the others say a restart is needed until they are changed back
  ok("settings: common ones need no restart", saved.restart === false, JSON.stringify(saved));
  const change = async (changes) => (await post("/api/settings", { changes })).json();
  ok("settings: port needs a restart", (await change({ port: "9001" })).restart === true);
  ok("settings: page says a restart is waiting", (await (await fetch(U + "/settings")).text()).includes('id="msg" class="wait">有改动'));
  ok("settings: changed back, nothing waiting", (await change({ port: String(PORT) })).restart === false);
  ok("live: login source", (await change({ cookieBrowser: "firefox" })).ok && /<option value="firefox" selected>/.test(await (await fetch(U + "/")).text()));
  await change({ cookieBrowser: "none" });
  const htmlLang = async () => (/<html lang="(\w+)"/.exec(await (await fetch(U + "/")).text()) || [])[1];
  const toolText = async () => (await (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { authorization: "Bearer " + token, accept: "application/json, text/event-stream" })).json()).result.tools.find((x) => x.name === "job_status").title;
  const before = [await htmlLang(), await toolText()];
  await change({ lang: "en" });
  const after = [await htmlLang(), await toolText()];
  ok("live: language of pages and MCP", before[0] === "zh" && /[\u4e00-\u9fff]/.test(before[1]) && after[0] === "en" && !/[\u4e00-\u9fff]/.test(after[1]), JSON.stringify([before, after]));
  await change({ lang: "" });
  const slow = [];
  for (const n of [1, 2]) slow.push((await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=slow" + n, lang: "en" })).json()).id);
  const states = async () => { const j = (await (await fetch(U + "/api/status")).json()).jobs; return slow.map((i) => j.find((x) => x.id === i)?.state); };
  await sleep(300);
  const one = await states();
  ok("queue: a waiting job is saved", JSON.parse(readFileSync(join(DATA, "jobs", slow[1], "meta.json"), "utf8")).state === "queued");
  await change({ maxConcurrent: "2" });
  await sleep(200);
  const two = await states();
  ok("live: concurrent jobs", one.join() === "running,queued" && two.join() === "running,running", one + " -> " + two);
  for (let i = 0; i < 60 && (await states()).some((s) => s !== "done"); i++) await sleep(250);
  const count = async () => (await (await fetch(U + "/api/status")).json()).jobs.length;
  const had = await count();
  await change({ maxConcurrent: "", keepJobs: "2" });
  const listed = async () => (await fetch(U + "/api/jobs")).json();
  const olds = await listed(), keepIt = olds.at(-1).id;
  ok("keep: the list says which go next", olds.filter((j) => j.leaving).length === olds.length - 1 && !olds[0].leaving, JSON.stringify(olds.map((j) => j.leaving)));
  ok("keep: marked", (await (await post("/api/keep/" + keepIt, { on: true })).json()).kept === true
    && (await listed()).some((j) => j.id === keepIt && j.kept && !j.leaving) && JSON.parse(readFileSync(join(DATA, "jobs", keepIt, "meta.json"), "utf8")).kept === true);
  ok("live: jobs kept, nothing deleted by saving", had > 2 && (await count()) === had);
  const last = (await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=last", lang: "en" })).json()).id;
  ok("live: jobs kept, applies at the next job", (await count()) === 3 && existsSync(join(DATA, "jobs", slow[1])) && existsSync(join(DATA, "jobs", keepIt)) && olds.slice(1, -1).every((j) => !existsSync(join(DATA, "jobs", j.id))), String(await count()));
  for (let i = 0; i < 60; i++) { if ((await (await fetch(U + "/api/status")).json()).jobs.find((x) => x.id === last)?.state === "done") break; await sleep(250); }
  await change({ keepJobs: "" });
  const good0 = readFileSync(join(DATA, "config.json"), "utf8");
  writeFileSync(join(DATA, "config.json"), good0.slice(0, 40));
  ok("broken config.json: refuses to save over it", (await post("/api/settings", { changes: { keepJobs: "30" } })).status === 400
    && readFileSync(join(DATA, "config.json"), "utf8") === good0.slice(0, 40));
  writeFileSync(join(DATA, "config.json"), good0);
  ok("settings: health has no setting problems", !(await (await fetch(U + "/settings")).text()).includes("config.json 读不了"));
  const TAILNET = { host: "pc.tail1234.ts.net", origin: "http://pc.tail1234.ts.net", "tailscale-user-login": "me@example.com" };
  const remote = await post("/api/settings", { changes: { port: "9000" } }, TAILNET);
  ok("settings: network only on this PC", remote.status === 400 && (await remote.text()).includes("port"));
  const shown = await (await fetch(U + "/settings", { headers: TAILNET })).text();
  ok("settings: key hidden from other devices", !shown.includes(token) && shown.includes("🔒"));
  const dev = async (h = {}) => (await fetch(U + "/devices", { headers: { cookie: "ytsrt_lang=en", ...h } })).text(), devHere = await dev(), devThere = await dev(TAILNET);
  ok("devices page: who can open it is here, not in Settings", /name="bind" value="local" checked>/.test(devHere) && devHere.includes('name="port"') && !/name="(bind|devices|port|allowedHosts)"/.test(shown));
  ok("devices page: only this PC may change it", devThere.includes("🔒") && (devThere.match(/name="(bind|devices|port|allowedHosts)"[^>]*/g) || []).every((x) => x.includes(" disabled")) && !/id="ts(on|off)"/.test(devThere));
  ok("devices page: no code offered while nothing else can open it", devHere.includes("Only this PC can open Linecue now") && !devHere.includes('id="mk"'));
  ok("https address: only this PC may switch it", (await (await post("/api/devices/tailscale/off", {}, TAILNET)).json()).code === "this_pc_only");
  ok("settings: shows what applies, not \"not set\"", /name="keepJobs"[^>]*value="40"/.test(shown) && /name="maxConcurrent"[^>]*value="1"/.test(shown));
  ok("settings: key shown on this PC", (await (await fetch(U + "/settings")).text()).includes(token));
  ok("restart refused without a watchdog", (await post("/api/restart", {})).status === 409);

  // ---- devices: in trust-tailnet mode, anything not this PC and not the tailnet must pair
  const OTHER = { host: "pc.tail1234.ts.net", origin: "http://pc.tail1234.ts.net", "x-forwarded-for": "203.0.113.7" };
  const get = (p, h = {}) => fetch(U + p, { headers: { accept: "text/html", ...h }, redirect: "manual" });
  const r1 = await get("/", OTHER);
  ok("other: page goes to /pair", r1.status === 302 && (r1.headers.get("location") || "").startsWith("/pair"));
  ok("other: API refused", (await fetch(U + "/api/status", { headers: OTHER })).status === 401);
  for (const p of ["/manifest.webmanifest", "/icons/icon-192.png", "/sw.js", "/healthz", "/pair"])
    ok("other: open " + p, (await get(p, OTHER)).status === 200);
  {
    const pc = `<b>${hostname()}</b>`, home = async (lang, h = {}) => (await (await get("/", { ...h, cookie: "ytsrt_lang=" + lang })).text());
    const [here, hereEn, away, awayEn] = [await home("zh"), await home("en"), await home("zh", TAILNET), await home("en", TAILNET)];
    ok("main page here: this PC does the work", /用这台电脑/.test(here) && /on this PC\./.test(hereEn) && !here.includes(pc) && !hereEn.includes(pc));
    ok("main page elsewhere: names the PC", away.includes("运行在 " + pc + " · ") && away.includes("传到 " + pc + " 上转写") && awayEn.includes("Running on " + pc + " · ") && awayEn.includes("sent to " + pc + " and transcribed there"), awayEn.match(/Running on[^\n]{0,80}/)?.[0]);
  }
  ok("tailnet via serve: allowed", (await get("/", TAILNET)).status === 200);
  ok("funnel: must pair", (await get("/", { ...TAILNET, "tailscale-funnel-request": "?1" })).status === 302);
  ok("forwarded claim of localhost: must pair", (await get("/", { "x-forwarded-for": "203.0.113.7" })).status === 302);

  const pair = (code, name) => post("/api/pair", { code, name }, OTHER);
  ok("pair: no code yet", (await pair("123456")).status === 400);
  const mk = async () => (await (await post("/api/devices/code", {})).json()).code;
  const c1 = await mk();
  ok("pair: code is 6 digits", /^\d{6}$/.test(c1));
  for (let i = 0; i < 5; i++) await pair(c1 === "000000" ? "111111" : "000000");
  ok("pair: code dies after 5 wrong tries", (await pair(c1)).status === 400);
  const made = await (await post("/api/devices/code", {})).json(), c2 = made.code;
  const became = async (id = made.id) => { const j = await (await fetch(U + "/api/devices/code?id=" + id)).json(); return j.state + " " + j.name; };
  ok("pair: the page can ask what became of a code", (await became()) === "waiting " && (await became("0")) === "ended ");
  ok("pair: but an unpaired device may not", (await fetch(U + "/api/devices/code?id=" + made.id, { headers: OTHER })).status === 401);
  const good = await pair(c2, "test phone");
  const cookie = (good.headers.get("set-cookie") || "");
  ok("pair: right code pairs", good.status === 200);
  ok("pair: the page hears which device it was", (await became()) === "used test phone", await became());
  ok("pair: cookie is HttpOnly", /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie));
  const tok = (cookie.match(/ytsrt_dev=([^;]+)/) || [])[1] || "";
  const stored = readFileSync(join(DATA, "devices.json"), "utf8");
  ok("pair: only a hash is stored", tok.length > 20 && !stored.includes(tok) && stored.includes("test phone"));
  ok("pair: code works once", (await pair(c2)).status === 400);
  const ME = { ...OTHER, cookie: "ytsrt_dev=" + tok };
  ok("paired: page allowed", (await get("/", ME)).status === 200);
  ok("paired: API allowed", (await fetch(U + "/api/status", { headers: ME })).status === 200);
  ok("forged cookie: must pair", (await get("/", { ...OTHER, cookie: "ytsrt_dev=" + "A".repeat(43) })).status === 302);
  const id = JSON.parse(stored).devices[0].id;
  ok("paired: rename", (await (await post(`/api/devices/${id}/rename`, { name: "Pixel" }, ME)).json()).ok);
  ok("paired: shown as this device", (await (await get("/devices", ME)).text()).includes("Pixel"));
  ok("live: refused when not paired", (await listen("", OTHER)).status === 401);
  const theirs = await listen("", ME);
  ok("live: paired device connects", theirs.status === 200);
  const rm = await post(`/api/devices/${id}/remove`, {}, ME);
  ok("live: a removed device is cut off", !!(await until(() => theirs.ended, 3000)));
  ok("remove self: cookie cleared", /Max-Age=0/i.test(rm.headers.get("set-cookie") || ""));
  ok("removed: must pair again", (await get("/", ME)).status === 302);
  let limited = false;
  for (let i = 0; i < 6 && !limited; i++) limited = (await pair("999999")).status === 429;
  ok("pair: wrong tries rate-limited per address", limited);

  // ---- too often: someone else is held up, not us; and never the watchdog
  const THEM = { ...TAILNET, "x-forwarded-for": "203.0.113.77" }, many = [];
  for (let i = 0; i < BURST + 150; i++) many.push(fetch(U + "/api/status", { headers: THEM }).then(async (r) => ({ s: r.status, w: r.headers.get("retry-after"), b: await r.json() })));
  const got = await Promise.all(many), held = got.filter((x) => x.s === 429);
  ok("limits: too many requests", held.length > 20 && got.filter((x) => x.s === 200).length >= BURST && held.every((x) => x.b.code === "too_many" && +x.w >= 1), held.length + " held");
  ok("limits: others go on", (await fetch(U + "/api/status")).status === 200 && (await fetch(U + "/healthz", { headers: THEM })).status === 200);
  await sleep(1500);
  ok("limits: and so does that one, soon after", (await fetch(U + "/api/status", { headers: THEM })).status === 200);
  const open = [];
  const P = { ...TAILNET, "x-forwarded-for": "203.0.113.78" };
  for (let i = 0; i < MAX_PAGES_EACH + 2; i++) open.push(await listen("", P));
  ok("limits: live connections of one device", open.filter((s) => s.status === 200).length === MAX_PAGES_EACH && open.at(-1).status === 429, open.map((s) => s.status).join());
  open.forEach((s) => s.stop());
  ok("limits: freed when they close", !!(await until(async () => { const s = await listen("", P); s.stop(); return s.status === 200; }, 4000)));
  const ids = [], ended = async () => (await (await fetch(U + "/api/jobs")).json()).filter((j) => j.state === "done" || j.state === "error").map((j) => j.id);
  const finished = await ended();
  let full = null;
  for (let i = 0; i < MAX_QUEUE + 5 && !full; i++) {
    const r = await post("/api/jobs", { url: "https://www.youtube.com/watch?v=slow", lang: "en" }, { ...TAILNET, "x-forwarded-for": "198.51.100." + (i % 200) });
    const j = await r.json();
    if (r.ok) ids.push(j.id); else full = j;
  }
  ok("limits: the queue", full?.code === "queue_full" && ids.length >= MAX_QUEUE, ids.length + " " + JSON.stringify(full));
  const still = await ended();
  ok("limits: a long queue pushes out no finished job", finished.length > 0 && finished.every((x) => still.includes(x)), finished.length + " before, " + still.length + " after");
  const viaMcp = (await (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transcribe_url", arguments: { url: "https://www.youtube.com/watch?v=slow" } } },
    { authorization: "Bearer " + token, accept: "application/json, text/event-stream" })).json()).result;
  ok("limits: the queue, over MCP, in words", viaMcp.isError === true && /排队/.test(viaMcp.structuredContent.说明), JSON.stringify(viaMcp.structuredContent));
  for (const [i, x] of ids.entries()) await post("/api/delete/" + x, {}, { ...TAILNET, "x-forwarded-for": "192.0.2." + (i % 200) });

  // ---- what the log says of all that
  for (let i = 0; i < 8; i++) await fetch(U + "/", { headers: { host: "evil.example.com" } });
  const said = logText(), lines = (re) => said.split("\n").filter((l) => re.test(l)).length;
  ok("log: refused host", /WARN  refused: foreign_request GET \/ from 127\.0\.0\.1 as evil\.example\.com/.test(said));
  ok("log: refused pairing, with who asked", /refused: wrong_code POST \/api\/pair from 203\.0\.113\.7\n/.test(said));
  ok("log: wrong MCP key", /refused: wrong_mcp_key POST \/mcp/.test(said));
  ok("log: repeats are only counted", lines(/refused: foreign_request /) === 5 && /more like this are only counted/.test(said), String(lines(/refused: foreign_request /)));
  ok("log: devices and settings", /paired a device: test phone/.test(said) && /removed a device: Pixel/.test(said) && /settings changed: keepJobs/.test(said));
  ok("log: no keys, cookies or codes", ![token, tok, c1, c2, "canary-cookie-value"].some((x) => said.includes(x) || log.includes(x)));
}

// ---- a restart with jobs waiting: on the same data folder, a second server
async function restarts() {
  const add = (body) => fetch(U + "/api/jobs", { method: "POST", headers: { "content-type": "application/json", origin: U }, body: JSON.stringify(body) }).then((r) => r.json());
  const { ids } = await add({ lang: "en", videos: ["slowstart01", "aftercrash1", "aftercrash2"].map((v) => ({ url: "https://www.youtube.com/watch?v=" + v, title: v })) });
  await fetch(U + "/api/next/" + ids[2], { method: "POST", headers: { origin: U } });
  const gone = new Promise((r) => server.once("exit", r)); server.kill(); await gone;
  const env = { ...process.env, YTSRT_DATA: DATA, YTSRT_STUB_FIXTURES: FIX, YTSRT_SUPERVISED: "" };
  const second = spawn(BUN, ["yt-srt-server.js"], { cwd: APP, env, stdio: "ignore" });
  try {
    const mine = async () => { const l = await (await fetch(U + "/api/jobs")).json(); return ids.map((id) => l.find((j) => j.id === id)); };
    await until(() => fetch(U + "/healthz").then((r) => r.ok).catch(() => false));
    ok("restart: what was waiting still waits, in its order; what ran says so", (await mine()).map((j) => j.state + j.queuePos).join() === "error0,queued2,queued1", JSON.stringify((await mine()).map((j) => [j.state, j.queuePos])));
    ok("restart: and goes on by itself", !!(await until(async () => (await mine()).slice(1).every((j) => j.state === "done"))), JSON.stringify((await mine()).map((j) => [j.state, j.error])));
  } finally { const end = new Promise((r) => second.once("exit", r)); second.kill(); await end; }
  // asked to restart while one runs and one waits: after the one, not after both
  const code = `const J = await import(${JSON.stringify("file:///" + join(APP, "server", "jobs.js").replace(/\\/g, "/"))}); let ran = 0;
    J.setRunner(async (j) => { ran++; j.state = "running"; await new Promise((r) => setTimeout(r, 300)); j.state = "done"; });
    process.on("exit", (c) => console.log("RESULT", c, ran, J.queue.length));
    J.enqueue(J.newJob({ url: "a" })); J.enqueue(J.newJob({ url: "b" })); J.requestRestart("test"); setTimeout(() => process.exit(9), 4000);`;
  const tmp = mkdtempSync(join(tmpdir(), "yt-srt-test-q-"));
  const r = Bun.spawnSync([BUN, "-e", code], { env: { ...env, YTSRT_DATA: tmp } });
  ok("restart: between two jobs", /RESULT 0 1 1/.test(String(r.stdout)), String(r.stdout).slice(-300) + String(r.stderr).slice(-300));
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}

try { await main(); }
catch (e) { fail++; console.log("FAIL test crashed:", e.stack || e); }
finally {
  await consoleCheck().catch((e) => { fail++; console.log("FAIL console check crashed:", e.message); });
  await restarts().catch((e) => { fail++; console.log("FAIL restarts crashed:", e.message); });
  server.kill();
  await sleep(500);
  try { rmSync(DATA, { recursive: true, force: true }); } catch {}
}
if (fail) console.log("\n--- server output ---\n" + log.split("\n").slice(-30).join("\n"));
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// ---- console errors and failed loads in a real browser (headless Edge over CDP), if Edge is here
async function consoleCheck() {
  const edge = [process.env.EDGE, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"]
    .find((f) => f && existsSync(f));
  if (!edge) { console.log("(console check skipped: Edge not found; set EDGE to a Chromium browser)"); return; }
  const prof = mkdtempSync(join(tmpdir(), "yt-srt-test-edge-")), dport = 9400 + Math.floor(Math.random() * 400);
  let v = null, closed = false;
  const ed = spawn(edge, ["--headless=new", `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, "--no-first-run",
    "--disable-features=CalculateNativeWinOcclusion", "--disable-backgrounding-occluded-windows", "about:blank"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40 && !v; i++) { try { v = await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json(); } catch { await sleep(250); } }
    const t = await (await fetch(`http://127.0.0.1:${dport}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    let n = 0; const pend = new Map(), errs = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
      if (d.method === "Runtime.exceptionThrown") errs.push("exception: " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
      if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errs.push("console.error: " + d.params.args.map((a) => a.value ?? a.description).join(" "));
      if (d.method === "Log.entryAdded" && d.params.entry.level === "error") errs.push("log: " + d.params.entry.text + " " + (d.params.entry.url || ""));
    };
    const call = (method, params = {}) => new Promise((r, no) => { const i = ++n; pend.set(i, r); setTimeout(() => no(new Error("Edge did not answer " + method)), 45000).unref(); ws.send(JSON.stringify({ id: i, method, params })); });
    await call("Runtime.enable"); await call("Log.enable"); await call("Network.enable");
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });      // or an idle headless page turns "hidden" and lets go
    const jobs = await (await fetch(U + "/api/status")).json();
    const id = jobs.jobs.find((j) => j.report)?.id;
    ok("browser: there is a job to open", !!id);
    for (const lang of ["zh", "en"]) {
      await call("Network.setCookie", { name: "ytsrt_lang", value: lang, url: U });
      for (const p of ["/", "/editor", "/settings", "/devices", "/pair", ...(id ? ["/report/" + id, "/editor/" + id] : [])]) {
        errs.length = 0;
        await call("Page.navigate", { url: U + p });
        await sleep(1500);
        ok(`browser ${lang} ${p}: no console errors`, errs.length === 0, JSON.stringify(errs.slice(0, 3)));
        if (p.startsWith("/editor/")) {
          const d = await call("Runtime.evaluate", { expression: "typeof dirty === 'undefined' ? 'none' : String(dirty) + document.getElementById('savestate').textContent", returnByValue: true });
          ok(`browser ${lang} ${p}: not "unsaved" right after opening`, d.result?.result?.value === "false", d.result?.result?.value);
        }
      }
    }
    // ---- the main page follows a job by itself, and a tab that is not looked at lets go
    const js = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    const add = async (v) => (await (await fetch(U + "/api/jobs", { method: "POST", headers: { "content-type": "application/json", origin: U }, body: JSON.stringify({ url: "https://www.youtube.com/watch?v=" + v, lang: "en" }) })).json()).id;
    errs.length = 0;
    await call("Page.navigate", { url: U + "/" });
    await until(() => js("document.querySelectorAll('#list .job').length > 0"));
    ok("browser: the page counts as looked at", (await js("document.visibilityState")) === "visible");
    const v1 = await add("slowlive123");
    ok("browser: running job shows with its time", !!(await until(() => js("!!document.querySelector('#list .job.running [data-since]')"), 3000)));
    const t1 = await js("document.querySelector('[data-since]')?.textContent"); await sleep(1300);
    ok("browser: the time counts on", t1 !== await js("document.querySelector('[data-since]')?.textContent"), t1);
    ok("browser: top bar counts it", (await js("document.getElementById('ab-run').textContent")) === "● 1");
    ok("browser: then shows as done", !!(await until(() => js("lastJobs[0].id === '" + v1 + "' && lastJobs[0].state === 'done' && !document.querySelector('#list .job.running') && document.getElementById('ab-run').hidden"))),
      v1 + " " + await js("JSON.stringify([lastJobs.slice(0, 3).map(j => [j.id, j.state, j.phase, j.error, (j.log || []).slice(-2)]), document.getElementById('ab-run').textContent, document.documentElement.className])")
      + " server: " + JSON.stringify((await (await fetch(U + "/api/jobs")).json()).slice(0, 3).map((j) => [j.id, j.state])));
    ok("browser: no polling", (await js("performance.getEntriesByType('resource').filter(e => /api\\/(jobs|status)|healthz/.test(e.name)).length")) === 0);
    const hide = (h) => js(`Object.defineProperty(document, 'hidden', { value: ${h}, configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`);
    await hide(true); await sleep(200);
    const v2 = await add("whileaway12"); await sleep(1500);
    ok("browser: a hidden tab lets go", (await js("lastJobs[0].id")) === v1);
    await hide(false);
    ok("browser: and catches up when shown", !!(await until(() => js("lastJobs[0].id === '" + v2 + "'"), 3000)));
    ok("browser: no console errors while following", errs.length === 0, JSON.stringify(errs.slice(0, 3)));

    // ---- the buttons, clicked as a person would
    const click = async (sel) => {
      const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (!at) return false;
      for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      return true;
    };
    await until(() => js("lastJobs.length > 1 && lastJobs.every(j => j.state !== 'running' && j.state !== 'queued')"));
    const more = `[data-do="menu"][data-id="${v2}"]`, menu = () => js("!!document.querySelector('#list .menu')");
    ok("buttons: More opens the menu", await click(more) && await menu());
    ok("buttons: a click in the menu leaves it open", await click("#list .menu hr") && await menu());
    ok("buttons: a click outside closes it", await click(".brand h1") && !(await menu()));
    await click(more); await click(more);
    ok("buttons: More again closes it", !(await menu()));
    await click(more); await click('.menu [data-do="retry"]');
    const again = await until(() => js(`lastJobs[0].id !== '${v2}' && lastJobs[0].id`), 5000);
    ok("buttons: transcribe again", !!again && !(await menu()), String(again));
    ok("buttons: cancel", !!(await until(() => click('[data-do="cancel"]'), 3000)) && !!(await until(() => js(`lastJobs.find(j => j.id === '${again}').state === 'cancelled'`), 8000)), await js("JSON.stringify(lastJobs[0])"));
    if (await js("!!document.querySelector('[data-do=\"log\"]')")) { await click('[data-do="log"]'); ok("buttons: show log", await js("!!document.querySelector('#list pre')")); }
    await js("window.asked = []; window.confirm = (s) => { asked.push(s); return asked.length > 1; }");
    const gone = `[data-do="del"][data-id="${again}"]`;
    await click(gone); await sleep(400);
    ok("buttons: delete asks first", await js("asked.length") === 1 && await js(`lastJobs.some(j => j.id === '${again}')`));
    await click(gone);
    ok("buttons: delete", !!(await until(() => js(`!lastJobs.some(j => j.id === '${again}')`), 4000)));
    ok("buttons: no console errors", errs.length === 0, JSON.stringify(errs.slice(0, 3)));
    await click(".ab-lang");
    ok("buttons: the language switch", !!(await until(async () => (await js("document.documentElement.lang")) === "zh" && (await js("typeof lastJobs")) !== "undefined", 5000)), await js("document.documentElement.lang"));
    ok("buttons: the DTW note follows the model", (await js("DTW_PRESETS['ggml-small.bin']")) === "small");

    // ---- a playlist: read, choose, start; then one message when the last one is done
    const want = async (v) => { await js(`$("url").value = ${JSON.stringify(v)}; $("url").dispatchEvent(new Event("input", { bubbles: true }))`); };
    await js("document.cookie = 'ytsrt_lang=en; path=/'");
    await call("Browser.grantPermissions", { origin: U, permissions: ["notifications"] });
    await call("Page.enable");
    await call("Page.addScriptToEvaluateOnNewDocument", { source: "window.told = []; ServiceWorkerRegistration.prototype.showNotification = async function (t, o) { told.push(o.body); }; window.Notification = class { static permission = 'granted'; constructor(t, o) { told.push(o.body); } };" });
    await call("Page.navigate", { url: U + "/" });
    await until(() => js("typeof lastJobs !== 'undefined' && lastJobs.length > 0 && document.documentElement.lang === 'en'"));
    const was = await js("lastJobs.length");
    await want("https://youtu.be/aaaaaaaaaa7  https://youtu.be/aaaaaaaaaa8\nhttps://youtu.be/aaaaaaaaaa7");
    ok("playlist page: several links are counted once each", await js("$('go').textContent") === "Transcribe (2)", await js("$('go').textContent"));
    await want("https://www.youtube.com/playlist?list=PLtest"); await click("#go");
    ok("playlist page: listed, the private one cannot be chosen", !!(await until(() => js("!!list && document.querySelectorAll('#pl [data-v]').length === 4"))) && await js("$('go').textContent") === "Transcribe (2)" && await js("document.querySelectorAll('#pl [data-v]:disabled').length") === 2);
    ok("playlist page: titles are only text", await js("!document.querySelector('#pl .plh b b') && $('pl').textContent.includes('<b>')"));
    await click("#go");
    ok("playlist page: both become jobs and end", !!(await until(() => js(`$('pl').hidden && lastJobs.length === ${was + 2} && lastJobs.slice(0, 2).every(j => j.state === 'done')`))), await js("$('note').textContent + JSON.stringify(lastJobs.slice(0, 3).map(j => [j.title, j.state]))"));
    await sleep(400);
    ok("playlist page: one notification for all", JSON.stringify(await js("told")) === JSON.stringify(["讲座 <b>系列</b> — done 2"]), JSON.stringify(await js("told")));
    ok("playlist page: no console errors", errs.length === 0, JSON.stringify(errs.slice(0, 3)));

    // ---- choosing, dropping and sharing files
    await call("DOM.enable"); await call("Network.enable");
    const give = async (...paths) => {
      const root = (await call("DOM.getDocument")).result.root.nodeId, node = (await call("DOM.querySelector", { nodeId: root, selector: "#pick" })).result.nodeId;
      await call("DOM.setFileInputFiles", { nodeId: node, files: paths });
    };
    const f1 = join(DATA, "讲座 1.mp4"), f2 = join(DATA, "talk 2.m4a"), f3 = join(DATA, "notes.txt");
    writeFileSync(f1, Buffer.alloc(30e6, 1)); writeFileSync(f2, "small"); writeFileSync(f3, "text");
    await js("document.cookie = 'ytsrt_lang=en; path=/'"); await call("Page.navigate", { url: U + "/" });
    await until(() => js("typeof lastJobs !== 'undefined' && lastJobs.length > 0 && document.documentElement.lang === 'en'"));
    await give(f1, f2, f3);
    ok("files: media listed, the rest refused", await js("document.querySelectorAll('#ups .up').length") === 2 && /notes\.txt/.test(await js("$('note').textContent")), await js("$('ups').textContent + $('note').textContent"));
    const slow = (offline) => call("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: 12e6 });
    await slow(false); await click("#go");
    ok("files: progress shows", !!(await until(() => js("ups[0] && ups[0].at > 0 && !!document.querySelector('#ups .bar') && $('go').disabled"), 8000)));
    await slow(true); ok("files: a lost connection is said", !!(await until(() => js("/Connection lost/.test($('ups').textContent)"), 8000)), await js("$('ups').textContent"));
    await slow(false);
    ok("files: goes on by itself, both become jobs", !!(await until(() => js("!ups.length && !sending && lastJobs[0].file === 'talk 2.m4a' && lastJobs[1].file === '讲座 1.mp4' && lastJobs[0].state === 'done'"), 25000)), await js("$('ups').textContent + $('note').textContent + JSON.stringify(lastJobs.slice(0,2))"));
    ok("files: the Start button is back", await js("!$('go').disabled && $('go').textContent") === "Transcribe");
    await js("document.querySelector('[data-do=menu]').click()");
    ok("files: no YouTube link for a file", !(await js("document.querySelector('#list .menu').textContent")).includes("YouTube") && !(await js("document.querySelector('#list .menu').innerHTML")).includes("null"));
    await js("document.body.click()");
    await js(`(() => { const d = new DataTransfer(); d.items.add(new File(["x"], "dropped.mov")); document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: d, bubbles: true, cancelable: true })); })()`);
    ok("files: dropped on the page", await js("ups.length === 1 && ups[0].file.name") === "dropped.mov");
    await click('[data-do="noup"]');
    ok("files: taken off again", await js("ups.length") === 0 && !(await js("$('ups').innerHTML")));
    errs.splice(0, errs.length, ...errs.filter((e) => !/ERR_INTERNET_DISCONNECTED/.test(e)));      // ours, above
    ok("files: no console errors", errs.length === 0, JSON.stringify(errs.slice(0, 3)));

    const shareTo = async (fill) => {                        // a form to /share, as the phone's Share sends it
      await js("navigator.serviceWorker.ready.then(() => 1)");
      await js(`(() => { const f = document.createElement("form"); f.method = "post"; f.action = "/share"; f.enctype = "multipart/form-data";
        const add = (n, v, t) => { const i = document.createElement("input"); i.name = n; if (t) i.type = t; if (v) i.value = v; f.append(i); return i; };
        ${fill}; document.body.append(f); window.old = 1; f.submit(); })()`);
      await until(() => js("!window.old && typeof lastJobs !== 'undefined' && document.readyState === 'complete' && location.pathname === '/'"), 8000);
    };
    await shareTo(`add("title", "A talk"); add("text", "Watch this https://youtu.be/abcdefghijk thanks")`);
    ok("share: a link fills the form", !!(await until(() => js("$('url').value === 'https://youtu.be/abcdefghijk'"), 4000)), await js("$('url').value + ' ' + location.href"));
    ok("share: and is forgotten", !!(await until(() => js("caches.has('yt-srt-shared').then(x => !x)"), 3000)));
    await shareTo(`const i = add("file", "", "file"); const d = new DataTransfer(); d.items.add(new File([new Uint8Array(9e6)], "手机 视频.mp4", { type: "video/mp4" })); i.files = d.files`);
    ok("share: a video is listed, nothing sent yet", !!(await until(() => js("ups.length === 1 && ups[0].file.name === '手机 视频.mp4' && ups[0].file.size === 9e6 && !sending"), 5000)), await js("$('ups').textContent"));
    await click("#go");
    ok("share: then sent on Start, and forgotten", !!(await until(() => js("lastJobs[0].file === '手机 视频.mp4' && lastJobs[0].state === 'done'"), 15000)) && await js("caches.has('yt-srt-shared')") === false, await js("$('ups').textContent + $('note').textContent"));
    ok("share: no console errors", errs.length === 0, JSON.stringify(errs.slice(0, 3)));
    await js("document.cookie = 'ytsrt_lang=zh; path=/'");

    // ---- the editor plays a file the person opens (a blob), and works with it
    errs.length = 0;
    await call("Page.navigate", { url: U + "/editor" }); await until(() => js("typeof loadMedia === 'function'"), 5000);
    ok("editor: a local file plays", (await js(`(async () => {
      const b = await (await fetch("/audio/${id}")).blob(), a = new Audio();
      return await new Promise((r) => { a.onloadedmetadata = () => r("ok"); a.onerror = () => r("error " + a.error.message); a.src = URL.createObjectURL(b); setTimeout(() => r("nothing"), 4000); }); })()`)) === "ok");
    ok("editor: no console errors with it", errs.length === 0, JSON.stringify(errs.slice(0, 3)));

    // ---- HTML that slipped into a page cannot act
    const bad = await js(`(async () => {
      window.hit = []; const d = document.createElement("div"); document.body.append(d);
      d.innerHTML = '<img src="/nope.png" onerror="hit.push(1)"><a id="x1" href="#" onclick="hit.push(2)">x</a><a id="x2" href="javascript:hit.push(3)">y</a><iframe srcdoc="<script>parent.hit.push(4)<\/script>"></iframe>';
      const s = document.createElement("script"); s.textContent = "hit.push(5)"; d.append(s);
      const far = document.createElement("script"); far.src = "http://localhost:${dport}/x.js"; d.append(far);
      document.getElementById("x1").click(); document.getElementById("x2").click();
      const sent = await fetch("http://127.0.0.1:${dport}/json/version", { mode: "no-cors" }).then(() => "sent", () => "blocked");
      await new Promise((r) => setTimeout(r, 800)); return JSON.stringify({ hit, sent });
    })()`);
    ok("policy: nothing injected runs, nothing is sent elsewhere", bad === '{"hit":[],"sent":"blocked"}', bad);
    ok("policy: the browser reports it", errs.some((e) => /Content Security Policy/i.test(e)), JSON.stringify(errs.slice(0, 2)));

    // ---- the offline page, from the service worker's cache
    ok("offline page is kept, the old cache gone", (await js(`(async () => { await caches.open("yt-srt-2"); const r = await navigator.serviceWorker.ready; return (await caches.keys()).includes("yt-srt-4") && !!(await caches.match("/offline")); })()`)) === true);
    await Promise.race([call("Browser.close"), sleep(3000)]);      // all of Edge's processes, not only the first
    closed = true;
    ws.close();
  } finally {
    if (v && !closed) await new Promise((r) => {                   // a check failed halfway: Edge must still go
      const b = new WebSocket(v.webSocketDebuggerUrl); b.onopen = () => b.send('{"id":1,"method":"Browser.close"}'); b.onclose = b.onerror = r; setTimeout(r, 3000);
    });
    ed.kill();
    // Edge lets go of its profile (about 250 MB) a moment after it closes
    for (let i = 0; i < 20 && existsSync(prof); i++) { await sleep(500); try { rmSync(prof, { recursive: true, force: true }); } catch {} }
    if (existsSync(prof)) console.log("(could not delete the temporary Edge profile: " + prof + ")");
  }
}
