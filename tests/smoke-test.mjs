// bun tests/smoke-test.mjs [Linecue-<version>.zip] — the finished download, used as a stranger would.
// Without a zip it makes one from the last commit. The other tests run in the source folder; this one
// sees only what is in the zip, on a PC that seems to have nothing: no settings, no data folder, no
// private folder, and a PATH without Bun or ffmpeg. No network. Checks:
//   • the zip: every file as RELEASE.json says, and nothing that does not belong in it;
//   • the guides: every link to a file or a heading leads somewhere;
//   • the first start, with nothing installed, and a second one with stand-in tools and one finished job:
//     every page and everything it links to loads, in Chinese and in English (no Chinese left there),
//     without console errors in Edge, and the server logs no fault;
//   • the MCP bundle answers, the standalone editors open, yt-srt.ps1 runs.
// scripts/build-release.mjs runs it on each zip it makes, and deletes the zip if it fails.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stubTool } from "./fixtures/stub.mjs";

if (process.platform !== "win32") { console.log("skipped (Windows only)"); process.exit(0); }
let fail = 0, pass = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await f(); if (v) return v; } return null; };
const WIN = process.env.SystemRoot || "C:\\Windows", FIX = join(import.meta.dir, "fixtures");
const T = mkdtempSync(join(tmpdir(), "yt-srt-smoke-")), BOX = join(T, "新 folder"), LOCAL = join(T, "local");
const PORT = 20000 + Math.floor(Math.random() * 9000), U = `http://127.0.0.1:${PORT}`;
const CJK = /[\u3400-\u9fff]/;

// Nothing of this PC's: not its tools, not its settings. The data folder is the one a new user gets.
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(path|psmodulepath|host|port|ytsrt_.*)$/i.test(k)) env[k] = v;
Object.assign(env, { Path: [join(WIN, "System32"), WIN, join(WIN, "System32", "WindowsPowerShell", "v1.0")].join(";"), LOCALAPPDATA: LOCAL, PORT: String(PORT), YTSRT_STUB_FIXTURES: FIX });
let DATA = join(LOCAL, "yt-srt");
if (existsSync("C:\\yt-srt-data")) { DATA = join(T, "data"); env.YTSRT_DATA = DATA; console.log("(this PC has C:\\yt-srt-data, so the usual data folder is not tried)"); }
mkdirSync(BOX, { recursive: true }); mkdirSync(LOCAL);

let server = null, said = "", edge = null;
try {
  const zip = process.argv[2] ? resolve(process.argv[2]) : await makeZip();
  const APP = unpack(zip);
  if (APP) { guides(APP); await starts(APP); }
} catch (e) { fail++; console.log("FAIL test crashed:", e.stack || e); }
finally {
  await edge?.close();
  await stop();
  for (let i = 0; i < 50; i++) try { rmSync(T, { recursive: true, force: true }); break; } catch { await sleep(300); }
}
if (fail && said) console.log("--- server output ---\n" + said.split("\n").slice(-25).join("\n"));
console.log(fail ? `${pass} passed, ${fail} failed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);

// ---- the zip
async function makeZip() {
  const { pack } = await import("../scripts/build-release.mjs"), pub = join(T, "public");
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "scripts", "export-public.mjs"), pub], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" });
  if (r.exitCode) throw new Error("export-public.mjs: " + r.stdout + r.stderr);
  return pack(pub, { version: "0.0.1", repo: "someone/linecue", out: T }).zip;
}

function unpack(zip) {
  const flat = join(T, "unpacked"); mkdirSync(flat);                  // tar.exe cannot go into a folder with a Chinese name
  const r = Bun.spawnSync([join(WIN, "System32", "tar.exe"), "-xf", zip, "-C", flat], { stderr: "pipe" });
  const top = readdirSync(flat), app = join(BOX, "Linecue");
  ok("zip: opens, with one folder Linecue in it", !r.exitCode && top.join() === "Linecue", top.join() + r.stderr);
  if (top.includes("Linecue")) renameSync(join(flat, "Linecue"), app);
  if (!existsSync(join(app, "RELEASE.json"))) { ok("zip: has RELEASE.json", false); return null; }
  const { files } = JSON.parse(readFileSync(join(app, "RELEASE.json"), "utf8"));
  const there = readdirSync(app, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(app.length + 1).replaceAll("\\", "/")).filter((f) => f !== "RELEASE.json");
  const wrong = Object.entries(files).filter(([f, h]) => !there.includes(f) || createHash("sha256").update(readFileSync(join(app, f))).digest("hex") !== h).map(([f]) => f);
  ok("zip: every file as RELEASE.json says", !wrong.length && there.length === Object.keys(files).length, wrong.join() + " / " + there.filter((f) => !files[f]).join());
  const odd = there.filter((f) => /^(private|tests|scripts|jobs|run|logs|bin|models)\/|(^|\/)(config|secrets|deploy-manifest|DEPLOYED)\.json$|cookies|\.(bak|log|exe|wav|mp4)$/i.test(f));
  ok("zip: nothing that does not belong in it", !odd.length, odd.join());
  for (const f of ["install.bat", "yt-srt.bat", "yt-srt.ps1", "README.md", "LICENSE", "launcher/yt-srt.cs", "mcp.bundle.js"]) ok("zip: has " + f, there.includes(f));
  return app;
}

// ---- the guides: links within them
function guides(app) {
  const slug = (h) => h.trim().toLowerCase().replace(/[`*]/g, "").replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
  for (const f of ["README.md", "MODULES.md", "docs/GUIDE.md", "docs/DEVELOPING.md"]) {
    const s = readFileSync(join(app, f), "utf8"), dead = [];
    for (const [, to] of s.replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?|mailto):/.test(to)) continue;
      const [file, at] = to.split("#"), path = file ? join(app, dirname(f), file) : join(app, f);
      if (!existsSync(path)) dead.push(to);
      else if (at && ![...readFileSync(path, "utf8").matchAll(/^#+ (.+)$/gm)].some((m) => slug(m[1]) === at)) dead.push(to);
    }
    ok("guide: links in " + f, !dead.length, dead.join(" "));
  }
}

// ---- the server
async function start(app) {
  server = Bun.spawn([process.execPath, "yt-srt-server.js"], { cwd: app, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  for (const s of [server.stdout, server.stderr]) (async () => { const d = new TextDecoder(); for await (const b of s) said += d.decode(b, { stream: true }); })();
  return until(async () => { try { return (await fetch(U + "/healthz")).ok; } catch { return false; } });
}
async function stop() { if (server) { server.kill(); await server.exited; server = null; } }

async function starts(app) {
  ok("first start, with nothing installed", await start(app));
  ok("data folder: the usual one, outside the program", existsSync(join(DATA, "secrets.json")) && !existsSync(join(app, "jobs")) && !existsSync(join(app, "secrets.json")), DATA);
  const cfg = JSON.parse(readFileSync(join(DATA, "config.json"), "utf8"));
  ok("settings: only this PC can open it", cfg.bind === "local", JSON.stringify(cfg));
  const home = await fetch(U + "/", { redirect: "manual" });
  ok("main page leads to setup", home.status === 302 && home.headers.get("location") === "/setup");
  edge = await browser();
  const bare = ["/setup", "/?later=1", "/editor", "/settings", "/devices", "/pair", "/offline"];
  await pages("nothing installed", bare);
  for (const f of ["editor-standalone.html", "editor-standalone.en.html"]) if (edge) {
    const errs = await edge.open(pathToFileURL(join(app, f)).href);
    ok("standalone editor opens: " + f, !errs.length && (await edge.js("document.title")).includes("Linecue"), JSON.stringify(errs.slice(0, 2)));
  }
  const ps = Bun.spawnSync(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(app, "yt-srt.ps1"), "status"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  ok("yt-srt.ps1 status: finds the server", !ps.exitCode && ps.stdout.toString().includes(U) && !ps.stderr.toString().trim(), ps.stdout + " " + ps.stderr);
  await stop();

  // as after setup
  const stub = stubTool(), put = (f) => { mkdirSync(dirname(join(DATA, f)), { recursive: true }); copyFileSync(stub, join(DATA, f)); };
  for (const f of ["yt-dlp.exe", "ffmpeg/ffmpeg.exe", "ffmpeg/ffprobe.exe", "whisper-cpu/whisper-cli.exe"]) put("bin/" + f);
  mkdirSync(join(DATA, "models"), { recursive: true }); writeFileSync(join(DATA, "models", "ggml-small.bin"), "stub");
  ok("start after setup", await start(app));
  const post = (p, b, h = {}) => fetch(U + p, { method: "POST", headers: { "content-type": "application/json", origin: U, ...h }, body: JSON.stringify(b) });
  const { id } = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=test", lang: "en" })).json();
  const job = await until(async () => { const j = (await (await fetch(U + "/api/jobs")).json()).find((x) => x.id === id); return ["done", "error"].includes(j?.state) && j; });
  ok("a link becomes subtitles", job?.state === "done" && job.report, JSON.stringify(job));
  ok("subtitles: can be downloaded", (await (await fetch(U + "/dl/" + id)).text()).includes("-->"));
  await pages("after setup", ["/", "/editor", "/settings", "/devices", "/editor/" + id, "/report/" + id, "/dl/" + id, "/view/" + id, "/audio/" + id, "/pack/" + id, "/api/editor/" + id, "/api/review/" + id, "/api/deck/" + id, "/manifest.webmanifest"]);

  const key = JSON.parse(readFileSync(join(DATA, "secrets.json"), "utf8")).mcpToken;
  const tools = (await (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer " + key, accept: "application/json, text/event-stream" })).json()).result?.tools || [];
  ok("MCP: its tools are there", ["transcribe_url", "job_status", "open_review"].every((n) => tools.some((x) => x.name === n)) && !tools.some((x) => x.name === "deploy"), tools.map((x) => x.name).join());
  const log = readFileSync(join(DATA, "logs", "yt-srt.log"), "utf8");
  ok("the log has no fault in it", !/ ERROR /.test(log), (log.match(/.* ERROR .*/g) || []).slice(0, 3).join(" | "));
}

// Each page, and whatever it links to, in both languages.
async function pages(when, list) {
  for (const lang of ["zh", "en"]) {
    const todo = [...list], seen = new Set(todo), from = {};
    while (todo.length) {
      const p = todo.shift(), r = await fetch(U + p, { headers: { cookie: "ytsrt_lang=" + lang, accept: "text/html,*/*" }, redirect: "manual" });
      const type = r.headers.get("content-type") || "", body = /text|json|javascript/.test(type) ? await r.text() : (await r.arrayBuffer(), "");
      ok(`${when} ${lang}: ${p} loads`, r.status === 200 || (r.status === 302 && from[p]), `${r.status}${from[p] ? ", linked from " + from[p] : ""} ${body.slice(0, 120)}`);
      if (!type.includes("text/html")) {
        if (type.includes("manifest")) for (const i of JSON.parse(body).icons) if (!seen.has(i.src)) { seen.add(i.src); from[i.src] = p; todo.push(i.src); }
        continue;
      }
      const shown = body.replace(/<(script|style)[\s\S]*?<\/\1>/g, "");
      if (p !== "/offline") {                                        // that one is in both languages at once
        ok(`${when} ${lang}: ${p} says its language`, body.includes(`<html lang="${lang}"`));
        const left = lang === "en" && CJK.exec(shown.replace(/切换到中文|中文/g, ""));
        ok(`${when} ${lang}: ${p} has no Chinese left`, !left, left && JSON.stringify(left.input.slice(Math.max(0, left.index - 30), left.index + 30)));
      }
      for (const [, , to] of body.matchAll(/\s(href|src)="([^"]+)"/g)) {
        const u = new URL(to.replaceAll("&amp;", "&"), U + p), at = u.pathname + u.search;
        if (u.origin === U && !seen.has(at) && !to.startsWith("#")) { seen.add(at); from[at] = p; todo.push(at); }
      }
      if (edge) { const errs = await edge.open(U + p, lang); ok(`${when} ${lang}: ${p} without console errors`, !errs.length, JSON.stringify(errs.slice(0, 3))); }
    }
  }
}

// ---- Edge, without a window. -> { open(url, lang) -> what went wrong, js(expression), close() }
async function browser() {
  const exe = [process.env.EDGE, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((f) => f && existsSync(f));
  if (!exe) { console.log("(console errors not checked: Edge not found; set EDGE to a Chromium browser)"); return null; }
  const at = 9400 + Math.floor(Math.random() * 400);
  const p = Bun.spawn([exe, "--headless=new", "--remote-debugging-port=" + at, "--user-data-dir=" + join(T, "edge"), "--no-first-run", "about:blank"], { stdout: "ignore", stderr: "ignore" });
  const tab = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${at}/json`)).json()).find((t) => t.type === "page"); } catch { return null; } });
  if (!tab) { p.kill(); throw new Error("Edge did not start"); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let n = 0, errs = [], loaded = null; const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data), q = d.params;
    if (waiting.has(d.id)) { waiting.get(d.id)(d.result); waiting.delete(d.id); }
    else if (d.method === "Page.loadEventFired") loaded?.();
    else if (d.method === "Runtime.exceptionThrown") errs.push(q.exceptionDetails.exception?.description || q.exceptionDetails.text);
    else if (d.method === "Runtime.consoleAPICalled" && q.type === "error") errs.push(q.args.map((a) => a.value ?? a.description).join(" "));
    else if (d.method === "Log.entryAdded" && q.entry.level === "error") errs.push(q.entry.text + " " + (q.entry.url || ""));
  };
  // a browser that stops answering must not hold up the test for ever
  const call = (method, params = {}) => new Promise((r, no) => { waiting.set(++n, r); setTimeout(() => no(new Error("Edge did not answer " + method)), 45000).unref(); ws.send(JSON.stringify({ id: n, method, params })); });
  for (const d of ["Runtime", "Log", "Page", "Network"]) await call(d + ".enable");
  return {
    async open(url, lang) {
      if (lang) await call("Network.setCookie", { name: "ytsrt_lang", value: lang, url: U });
      errs = []; const done = new Promise((r) => (loaded = r));
      await call("Page.navigate", { url });
      if (!(await Promise.race([done.then(() => true), sleep(15000)]))) errs.push("did not finish loading");
      await sleep(500);
      return errs;
    },
    js: async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.value,
    async close() { await Promise.race([call("Browser.close"), sleep(3000)]); ws.close(); await Promise.race([p.exited, sleep(3000)]); p.kill(); },
  };
}
