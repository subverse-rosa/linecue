// bun tests/log-test.mjs — the server's log file (server/log.js), and what happens after an error
// nobody caught: it is written down, the programs of a running job are stopped, the exit code is 1
// (the watchdog then starts it again), and the next start lists the job as interrupted.
// Uses the stand-in tools and an empty temporary data folder.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, rmSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { stubTool } from "./fixtures/stub.mjs";

const APP = join(import.meta.dir, ".."), FIX = join(import.meta.dir, "fixtures");
let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DATA = mkdtempSync(join(tmpdir(), "yt-srt-log-"));
const LOGS = join(DATA, "logs"), FILE = join(LOGS, "yt-srt.log");

// ---- the file itself, in a process of its own (it reads its folder from the environment)
function inside(code) {
  const r = Bun.spawnSync([process.execPath, "-e", `const { log, oneLine, logRefused } = await import(${JSON.stringify("file:///" + join(APP, "server", "log.js").replace(/\\/g, "/"))});\n${code}`],
    { env: { ...process.env, YTSRT_DATA: DATA }, stdout: "pipe", stderr: "pipe" });
  return r.stdout.toString() + r.stderr.toString();
}
writeFileSync(join(DATA, "config.json"), "{}");
inside(`log.info("hello"); log.warn("a\\nb"); log.error("broke", new Error("why")); log.info(oneLine("x\\r\\n2026-01-01 00:00:00 INFO  forged\\u2028\\u001b[31m"));`);
let text = readFileSync(FILE, "utf8"), rows = text.split("\n").filter(Boolean);
ok("time and level on each event", /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d INFO  hello$/.test(rows[0]), rows[0]);
ok("more lines are indented", rows[1].endsWith("WARN  a") && rows[2] === "    b", JSON.stringify(rows.slice(1, 3)));
ok("errors have their stack", /ERROR broke\n    Error: why\n    +at /.test(text) || /ERROR broke\n    Error: why/.test(text), text);
ok("text from outside cannot add a line", !rows.some((l) => l.startsWith("2026-01-01")) && !/[\u001b]/.test(text));
for (let i = 0; i < 6; i++) { writeFileSync(FILE, `run ${i}\n` + "x".repeat(2.1e6)); inside(`log.info("next")`); }
const kept = readdirSync(LOGS).sort();
ok("rotates and keeps four", kept.join() === "yt-srt.1.log,yt-srt.2.log,yt-srt.3.log,yt-srt.4.log,yt-srt.log", kept.join());
ok("newest first", readFileSync(join(LOGS, "yt-srt.1.log"), "utf8").startsWith("run 5") && readFileSync(join(LOGS, "yt-srt.4.log"), "utf8").startsWith("run 2"));
ok("the new file starts small", readFileSync(FILE, "utf8").length < 100);
rmSync(LOGS, { recursive: true }); writeFileSync(LOGS, "a file where the folder should be");
ok("a log that cannot be written stops nothing", inside(`log.info("one"); console.log("still here")`).includes("still here"));
rmSync(LOGS);

// ---- a crash
const stub = stubTool();
for (const f of ["bin/yt-dlp.exe", "bin/ffmpeg/ffmpeg.exe", "bin/ffmpeg/ffprobe.exe", "bin/whisper-cpu/whisper-cli.exe"]) { mkdirSync(dirname(join(DATA, f)), { recursive: true }); copyFileSync(stub, join(DATA, f)); }
mkdirSync(join(DATA, "models")); writeFileSync(join(DATA, "models", "ggml-small.bin"), "stub");
mkdirSync(join(DATA, "modules"));
writeFileSync(join(DATA, "modules", "boom.js"), `export const api = 1;
export function register(app) {
  app.addTool({ name: "boom", title: "Boom", description: "Boom", input: { dry_run: { type: "boolean", default: false } }, run: async ({ dry_run }) => { setTimeout(() => { if (dry_run) Promise.reject(new Error("boom in the background")); else throw new Error("boom in a timer"); }, 50); return { ok: true }; } });
}`);
const PORT = 20000 + Math.floor(Math.random() * 9000), U = `http://127.0.0.1:${PORT}`;
writeFileSync(join(DATA, "config.json"), JSON.stringify({ port: PORT, bind: "local", lang: "zh", cookieBrowser: "none", modulesDir: join(DATA, "modules") }));
async function start() {
  const p = spawn(process.execPath, ["yt-srt-server.js"], { cwd: APP, env: { ...process.env, YTSRT_DATA: DATA, YTSRT_STUB_FIXTURES: FIX, YTSRT_SUPERVISED: "1" }, stdio: "ignore" });
  p.done = new Promise((r) => p.on("exit", r));
  for (let i = 0; i < 80; i++) { try { if ((await fetch(U + "/healthz")).ok) break; } catch {} await sleep(150); }
  return p;
}
const post = (path, body, headers = {}) => fetch(U + path, { method: "POST", headers: { "content-type": "application/json", origin: U, ...headers }, body: JSON.stringify(body) });
let p = null;
try {
  for (const background of [false, true]) {
    const what = background ? "rejected promise" : "thrown error";
    p = await start();
    const { id } = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=slow", lang: "en" })).json();
    await sleep(700);
    const token = JSON.parse(readFileSync(join(DATA, "secrets.json"), "utf8")).mcpToken;
    await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "boom", arguments: { dry_run: background } } },
      { authorization: "Bearer " + token, accept: "application/json, text/event-stream" }).then((r) => r.text()).catch(() => {});
    const code = await Promise.race([p.done, sleep(5000).then(() => "still running")]);
    ok(what + ": stops with code 1", code === 1, String(code));
    const said = readFileSync(FILE, "utf8");
    ok(what + ": cause in the log", new RegExp("ERROR unexpected error[^\\n]*stopping\\n[\\s\\S]*boom in " + (background ? "the background" : "a timer")).test(said), said.slice(-600));
    await sleep(4500);                                     // the stand-in yt-dlp would have finished by now
    ok(what + ": yt-dlp was stopped too", !existsSync(join(DATA, "jobs", id, "audio.info.json")), readdirSync(join(DATA, "jobs", id)).join());
    p = await start();
    const j = (await (await fetch(U + "/api/jobs")).json()).find((x) => x.id === id);
    ok(what + ": next start lists the job as interrupted", j?.state === "error" && !!j.error, JSON.stringify(j));
    ok(what + ": the log goes on in the same file", (readFileSync(FILE, "utf8").match(/started: http/g) || []).length === (background ? 4 : 2));
    p.kill(); await p.done;
  }
} catch (e) { fail++; console.log("FAIL test crashed:", e.stack || e); }
finally { try { p?.kill(); } catch {} await sleep(400); try { rmSync(DATA, { recursive: true, force: true }); } catch {} }
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
