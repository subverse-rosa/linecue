// bun tests/setup-test.mjs — the first-run setup page (server/setup.js with yt-srt.ps1) and the
// Start menu program (launcher/yt-srt.cs), on Windows.
//
// Nothing comes from the internet: a copy of the app in %TEMP% asks a server in this test instead
// of GitHub and Hugging Face, and gets stand-in tools. Puts nothing in the Start menu.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubTool } from "./fixtures/stub.mjs";

if (process.platform !== "win32") { console.log("skipped (Windows only)"); process.exit(0); }
const SRC = join(import.meta.dir, ".."), T = mkdtempSync(join(tmpdir(), "yt-srt-setup-"));
const APP = join(T, "app 副本"), DATA = join(T, "data"), WIN = process.env.SystemRoot || "C:\\Windows";
let fail = 0, pass = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await f(); if (v) return v; } return null; };
const sha = (b) => createHash("sha256").update(b).digest("hex");

// ---- what GitHub and Hugging Face would send
const stub = stubTool();
function zip(name, files) {
  const dir = join(T, "z-" + name, "inside"); mkdirSync(dir, { recursive: true });
  for (const f of files) cpSync(stub, join(dir, f));
  const r = Bun.spawnSync([join(WIN, "System32", "tar.exe"), "-a", "-c", "-f", join(T, name), "-C", join(T, "z-" + name), "inside"], { stderr: "pipe" });
  if (r.exitCode) throw new Error("tar: " + r.stderr);
  return readFileSync(join(T, name));
}
const FILES = {
  "yt-dlp.exe": readFileSync(stub),
  "ffmpeg-master-latest-win64-lgpl.zip": zip("ffmpeg-master-latest-win64-lgpl.zip", ["ffmpeg.exe", "ffprobe.exe"]),
  "whisper-bin-x64.zip": zip("whisper-bin-x64.zip", ["whisper-cli.exe"]),
  "whisper-bin-win-cuda-12.4.0-x64.zip": zip("whisper-bin-win-cuda-12.4.0-x64.zip", ["whisper-cli.exe", "cublas64_12.dll"]),
  "ggml-small.bin": Buffer.alloc(6 * 1024 * 1024, 5),
  "ggml-large-v3-turbo.bin": Buffer.alloc(1024 * 1024, 6),
};
let slow = false, wrong = "";
const ranges = [];
const web = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch(req) {
  const p = new URL(req.url).pathname, name = p.split("/").pop(), body = FILES[name];
  if (p.startsWith("/repos/")) {
    const rel = (names) => ({ tag_name: "t1", assets: names.map((n) => ({ name: n, size: FILES[n].length, digest: "sha256:" + (wrong === n ? "0".repeat(64) : sha(FILES[n])), browser_download_url: web.url + "dl/" + n })) });
    if (p.includes("yt-dlp")) return Response.json(rel(["yt-dlp.exe"]));
    if (p.includes("FFmpeg")) return Response.json(rel(["ffmpeg-master-latest-win64-lgpl.zip"]));
    if (p.includes("whisper.cpp")) return Response.json([rel(["whisper-bin-x64.zip", "whisper-bin-win-cuda-12.4.0-x64.zip"])]);
  }
  if (!body) return new Response("no", { status: 404 });
  const from = Number(/bytes=(\d+)-/.exec(req.headers.get("range") || "")?.[1] || 0), rest = body.subarray(from);
  const headers = { "x-linked-etag": `"${sha(body)}"`, "x-linked-size": String(body.length), "content-length": String(rest.length), "accept-ranges": "bytes" };
  if (req.method === "HEAD") return new Response(null, { headers });
  if (from) { ranges.push(name); headers["content-range"] = `bytes ${from}-${body.length - 1}/${body.length}`; }
  if (!slow || !name.endsWith(".bin")) return new Response(rest, { status: from ? 206 : 200, headers });
  return new Response(new ReadableStream({ async pull(c) {                        // one third, then nothing more
    c.enqueue(rest.subarray(0, body.length / 3)); await sleep(60000); try { c.close(); } catch {}
  } }), { headers });
} });

// ---- the app, asking there; a PATH without ffmpeg
cpSync(SRC, APP, { recursive: true, filter: (f) => !/[\\/](node_modules|private|\.git)$/.test(f) });
const ps1 = join(APP, "yt-srt.ps1"), base = web.url.href.slice(0, -1);
const text = readFileSync(ps1, "utf8");
writeFileSync(ps1, text.replaceAll("https://api.github.com", base).replaceAll("https://huggingface.co", base));
mkdirSync(DATA);
const PORT = 20000 + Math.floor(Math.random() * 9000), U = `http://127.0.0.1:${PORT}`;
writeFileSync(join(DATA, "config.json"), JSON.stringify({ port: PORT }));
const env = { ...process.env, YTSRT_DATA: DATA, YTSRT_SUPERVISED: "", PSModulePath: "",
  // a PC with a 4 GB card, whatever this one has; its Whisper then finds that it cannot use it
  YTSRT_SMI: join(T, "nvidia-smi.exe"), YTSRT_STUB_SMI: "NVIDIA GeForce GTX 1650, 4096, 551.86, 7.5", YTSRT_STUB_NOGPU: "1", YTSRT_STUB_FIXTURES: join(SRC, "tests", "fixtures") };
cpSync(stub, env.YTSRT_SMI);
for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
env.Path = [join(WIN, "System32"), WIN, join(WIN, "System32", "WindowsPowerShell", "v1.0")].join(";");
let log = "";
const server = Bun.spawn([process.execPath, "yt-srt-server.js"], { cwd: APP, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
for (const s of [server.stdout, server.stderr]) (async () => { for await (const b of s) log += new TextDecoder().decode(b); })();

const get = (p, headers = {}) => fetch(U + p, { headers, redirect: "manual" });
const post = (p, body, headers = {}) => fetch(U + p, { method: "POST", headers: { "content-type": "application/json", origin: U, ...headers }, body: JSON.stringify(body ?? {}) });
const state = async () => (await get("/api/setup")).json();
const ended = () => until(async () => { const s = await state(); return !s.running && s; });
const piece = (s, k) => s.pieces.find((p) => p.key === k);

async function setup() {
  ok("server up with nothing installed", await until(async () => { try { return (await get("/healthz")).ok; } catch { return false; } }));
  const home = await get("/");
  ok("main page leads to setup", home.status === 302 && home.headers.get("location") === "/setup");
  const cfg = JSON.parse(readFileSync(join(DATA, "config.json"), "utf8"));
  ok("new install: this PC only, the browser's language", cfg.bind === "local" && cfg.lang === "auto" && cfg.port === PORT, JSON.stringify(cfg));
  ok("main page knows setup is not finished", (await (await get("/healthz")).json()).setup === true);
  ok("unless asked for", (await get("/?later=1")).status === 200);
  for (const [lang, words] of [["zh", "准备 Linecue"], ["en", "Set up Linecue"]]) {
    const h = await (await get("/setup", { "accept-language": lang })).text();
    ok("page: " + lang, h.includes(words) && h.includes('name="model"') && h.includes('id="ready"'));
    ok("page names the card and suggests what fits: " + lang, h.includes("GTX 1650") && /value="large-v3-turbo"[^>]* checked/.test(h) && h.includes('class="w"') && !h.includes('value="base"'));
  }
  // through `tailscale serve`, so from another device
  const far = { "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https" };
  ok("another device: may not", (await (await post("/api/setup", { model: "small" }, far)).json()).ok === false && !(await (await get("/setup", far)).text()).includes('id="go"'));
  ok("another site: may not", (await post("/api/setup", { model: "small" }, { origin: "http://evil.example" })).status >= 400);
  let s = await state();
  ok("everything missing", !s.ready && !s.running && s.pieces.length >= 4 && s.pieces.every((p) => !p.have), JSON.stringify(s));
  ok("unknown model refused", (await (await post("/api/setup", { model: "x; calc" })).json()).code === "bad_request");

  // stopped in the middle of the model; a wrong checksum on the way
  slow = true; wrong = "ffmpeg-master-latest-win64-lgpl.zip";
  const a = await (await post("/api/setup", { model: "small" })).json();
  ok("started", a.running === true, JSON.stringify(a));
  s = await until(async () => { const x = await state(); return (piece(x, "model").got > 1e6 || !x.running) && x; });
  const m = s && piece(s, "model");
  ok("progress", m?.state === "start" && m.size === FILES["ggml-small.bin"].length && m.got < m.size, JSON.stringify(s));
  ok("pieces done meanwhile", s && piece(s, "yt-dlp").have && piece(s, "whisper CPU").have);
  ok("wrong checksum: not installed", s && piece(s, "ffmpeg").state === "failed" && !existsSync(join(DATA, "bin", "ffmpeg", "ffmpeg.exe")));
  await post("/api/setup/stop");
  s = await ended();
  ok("stopped, no complaint", s && !s.ready && !s.problem && !existsSync(join(DATA, "models", "ggml-small.bin")), JSON.stringify(s));

  // failing says why
  slow = false;
  await post("/api/setup", { model: "small" });
  s = await ended();
  ok("failure is explained", s && !s.ready && /checksum/.test(s.problem), JSON.stringify(s));
  ok("model went on where it stopped", ranges.includes("ggml-small.bin") && sha(readFileSync(join(DATA, "models", "ggml-small.bin"))) === sha(FILES["ggml-small.bin"]), ranges.join());

  wrong = "";
  await post("/api/setup", {});
  s = await ended();
  ok("ready", s?.ready === true && !s.problem, JSON.stringify(s));
  ok("nothing left over", !readdirSync(join(DATA, "run")).some((f) => f.startsWith("setup-")) && !readdirSync(join(DATA, "models")).some((f) => f.endsWith(".part")));
  ok("main page knows setup is finished", (await (await get("/healthz")).json()).setup === false);
  ok("main page is the main page", (await get("/")).status === 200);
  ok("the graphics card version came too", existsSync(join(DATA, "bin", "whisper-gpu", "whisper-cli.exe")));
  ok("ready: offers another model", /value="small"[^>]* disabled/.test(await (await get("/setup")).text()) && (await (await get("/setup")).text()).includes('id="more"'));
  ok("another model: started", (await (await post("/api/setup", { model: "large-v3-turbo" })).json()).running === true);
  s = await ended();
  ok("another model: there, and the first one too", s?.ready === true && ["small", "large-v3-turbo"].every((m) => existsSync(join(DATA, "models", `ggml-${m}.bin`))), JSON.stringify(s));
  ok("again: nothing to do", (await (await post("/api/setup", {})).json()).running === false);
}

// The graphics card version goes on with the processor without failing: the job must not say "graphics card".
async function silentProcessor() {
  const r = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", model: "ggml-small.bin" })).json();
  const id = r.id || r.job?.id || r.ids?.[0], file = join(DATA, "jobs", String(id), "meta.json");
  const m = await until(() => { try { const x = JSON.parse(readFileSync(file, "utf8")); return ["done", "error"].includes(x.state) && x; } catch { return null; } });
  ok("no card after all: the job says processor", m?.state === "done" && m.gpu === false && m.engine === "Whisper (CPU) · ggml-small.bin", JSON.stringify([r, m]).slice(0, 600));
}

async function launcher() {
  const exe = join(T, "yt-srt.exe"), said = join(T, "said.txt");
  const csc = ["Framework64", "Framework"].map((f) => join(WIN, "Microsoft.NET", f, "v4.0.30319", "csc.exe")).find((f) => existsSync(f));
  const c = Bun.spawnSync([csc, "/nologo", "/target:winexe", "/codepage:65001", "/win32icon:" + join(APP, "launcher", "yt-srt.ico"), "/out:" + exe,
    "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll", join(APP, "launcher", "yt-srt.cs")], { stdout: "pipe" });
  ok("launcher builds", c.exitCode === 0, String(c.stdout));
  const run = async (...args) => {
    rmSync(said, { force: true });
    await Bun.spawn([exe, ...args], { env: { ...env, YTSRT_LAUNCHER_TEST: said }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;
    return existsSync(said) ? readFileSync(said, "utf8") : "(nothing)";
  };
  let r = await run("--open", U);
  ok("open only: opens the address", r === U + "/", r);
  r = await run("--open", `http://127.0.0.1:${PORT + 1}`);
  ok("open only: says when it is not there", r.startsWith("error: ") && r.includes(String(PORT + 1)), r);
  r = await run("--open", web.url.href);
  ok("open only: not some other server", r.startsWith("error: "), r);
  r = await run("--open", "file:///C:/Windows/notepad.exe");
  ok("open only: web addresses only", r.startsWith("error: "), r);
  r = await run("--app", APP, DATA);
  ok("here: the one that is running", r === U + "/", r);
  r = await run("--app", join(T, "moved"), DATA);
  ok("here: the folder was moved", r.startsWith("error: ") && r.includes("install.bat"), r);
}

try { await setup(); await silentProcessor(); await launcher(); }
catch (e) { fail++; console.log("FAIL", e); }
finally {
  if (fail) console.log(log.slice(-2000));
  server.kill(); await server.exited; web.stop(true);
  for (let i = 0; i < 20; i++) try { rmSync(T, { recursive: true, force: true }); break; } catch { await sleep(300); }
}
console.log(fail ? `${fail} failed, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);
