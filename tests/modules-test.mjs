// bun tests/modules-test.mjs — private modules (server/modules.js, MODULES.md): a real server with good and bad ones.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { stubTool } from "./fixtures/stub.mjs";

const APP = join(import.meta.dir, ".."), DATA = mkdtempSync(join(tmpdir(), "yt-srt-modules-")), stub = stubTool();
const RANGE = JSON.parse(readFileSync(join(APP, "server", "module-api.json"), "utf8"));
let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, String(extra).slice(0, 600)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const f of ["bin/yt-dlp.exe", "bin/ffmpeg/ffmpeg.exe", "bin/ffmpeg/ffprobe.exe", "bin/whisper-cpu/whisper-cli.exe"]) { mkdirSync(dirname(join(DATA, f)), { recursive: true }); copyFileSync(stub, join(DATA, f)); }
mkdirSync(join(DATA, "models")); writeFileSync(join(DATA, "models", "ggml-small.bin"), "stub");
mkdirSync(join(DATA, "modules"));
const mod = (name, body, api = RANGE.newest) => writeFileSync(join(DATA, "modules", name), (api === null ? "" : `export const api = ${JSON.stringify(api)};\n`) + body);
const tool = (n) => `app.addTool({ name: "${n}", title: "T", description: "D", run: () => ({ ok: true }) });`;

mod("a-good.js", `let late;
export async function register(app) {
  late = app;
  app.addTool({ name: "echo", title: { zh: "回声", en: "Echo" }, description: (l) => l === "en" ? "Says it back" : "原样返回",
    input: { text: { type: "string", description: "what" }, times: { type: "number", default: 2 }, loud: { type: "boolean", optional: true } },
    run: async (a) => a });
  app.addTool({ name: "plain", title: "P", description: "D", run: () => "just text" });
  app.addTool({ name: "breaks", title: "B", description: "D", run: () => { throw new Error("tool trouble"); } });
  app.addTool({ name: "look", title: "L", description: "D", run: () => {
    let after = "added"; try { late.addFfmpeg("C:\\\\x"); } catch (e) { after = e.message; }
    let frozen = true; try { late.config.port = 1; frozen = false; } catch {}
    return { after, frozen, keys: Object.keys(late.config), mine: late.config.myOwnKey, api: late.api, busy: late.busy(), paths: Object.keys(late.paths) };
  } });
  app.addLogin({ id: "good", label: { zh: "好的登录", en: "Good login" }, args: (job) => { job.note("good, job " + (job.state ?? "has no state")); return ["--cookies", app.loginFile(job, "canary-login")]; } }, { first: true });
  app.addLogin({ id: "label", label: () => { throw new Error("label trouble"); }, args: () => [] });
  app.addLogin({ id: "args", label: "Args", args: () => { throw new Error("args trouble"); } });
  app.addLogin({ id: "notalist", label: "Not a list", args: () => "--exec" });
  app.addCheck(({ lang, login }) => ({ sev: "warn", text: { zh: "检查说 " + login, en: "The check says " + login } }));
  app.addCheck(() => { throw new Error("check trouble"); });
  await 0;
  return "all sorts, default " + app.setDefault("cookies", "good");
}`);
mod("b-half.js", `export function register(app) { ${tool("half")} app.addLogin({ id: "half", label: "Half", args: () => [] }, { first: true }); app.addWhisper({ dir: "C:\\\\half", gpu: true, label: "half" }, { first: true }); throw new Error("halfway"); }`);
mod("c-syntax.js", "export function register( {");
mod("d-none.js", `export function register(app) { ${tool("none")} }`, null);
mod("e-new.js", `export function register(app) { ${tool("toonew")} }`, RANGE.newest + 1);
mod("f-old.js", `export function register(app) { ${tool("tooold")} }`, RANGE.oldest - 1);
mod("g-same.js", `export function register(app) { ${tool("echo")} }`);
mod("h-core.js", `export function register(app) { ${tool("list_jobs")} }`);
mod("i-wrong.js", `export function register(app) { app.addWhisper({ dir: "relative", gpu: true, label: "x" }); }`);
mod("j-hangs.js", `export function register(app) { ${tool("hangs")} return new Promise(() => {}); }`);
mod("k-helper.js", "export const helper = 1;", null);
mod("l-second.js", `export function register(app) { return "second default " + app.setDefault("cookies", "args"); }`);

const PORT = 20000 + Math.floor(Math.random() * 9000), U = `http://127.0.0.1:${PORT}`;
writeFileSync(join(DATA, "config.json"), JSON.stringify({ port: PORT, bind: "local", lang: "zh", modulesDir: join(DATA, "modules"), myOwnKey: "mine", mcpToken: "canary-old-key" }));
const p = spawn(process.execPath, ["yt-srt-server.js"], { cwd: APP, env: { ...process.env, YTSRT_DATA: DATA, YTSRT_STUB_FIXTURES: join(APP, "tests", "fixtures"), YTSRT_SUPERVISED: "" }, stdio: "ignore" });
const get = (path, lang = "zh") => fetch(U + path, { headers: { cookie: "ytsrt_lang=" + lang } });
const post = (path, body, headers = {}) => fetch(U + path, { method: "POST", headers: { "content-type": "application/json", origin: U, ...headers }, body: JSON.stringify(body) });
try {
  let up = false;
  for (let i = 0; i < 150 && !up; i++) { try { up = (await fetch(U + "/healthz")).ok; } catch {} if (!up) await sleep(200); }
  ok("the server starts whatever the modules do", up);
  const token = JSON.parse(readFileSync(join(DATA, "secrets.json"), "utf8")).mcpToken;
  const rpc = async (method, params) => (await (await post("/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: "Bearer " + token, accept: "application/json, text/event-stream" })).json());
  const call = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result;

  const tools = (await rpc("tools/list", {})).result.tools, names = tools.map((t) => t.name), echo = tools.find((t) => t.name === "echo");
  ok("tools of the good module only", ["echo", "plain", "breaks", "look", "list_jobs"].every((n) => names.includes(n)) && !["half", "none", "toonew", "tooold", "hangs"].some((n) => names.includes(n)) && new Set(names).size === names.length, names.join());
  ok("tool: title, text and input", echo?.title === "回声" && echo.description === "原样返回" && echo.inputSchema.required.join() === "text" && echo.inputSchema.properties.times.default === 2 && echo.inputSchema.properties.text.description === "what", JSON.stringify(echo));
  ok("tool: defaults filled in", JSON.stringify((await call("echo", { text: "x" })).structuredContent) === '{"text":"x","times":2}');
  ok("tool: wrong input refused", (await call("echo", { text: 5 }))?.isError !== false && !(await call("echo", { text: 5 }))?.structuredContent?.text);
  ok("tool: a plain answer is wrapped", (await call("plain")).structuredContent.result === "just text");
  const br = await call("breaks");
  ok("tool: an error is its answer", br.isError === true && /tool trouble/.test(JSON.stringify(br)));
  const look = (await call("look")).structuredContent;
  ok("nothing can be added later", /only possible while/.test(look.after), JSON.stringify(look));
  ok("config: its own keys, read-only, no MCP key", look.mine === "mine" && look.frozen && !look.keys.includes("mcpToken"), JSON.stringify(look));
  ok("version and paths", look.api === RANGE.newest && look.paths.join() === "app,data,bin,run" && look.busy === false);

  for (const [lang, off, older, says] of [["zh", "没有启用", "旧版", "检查说 good"], ["en", "is switched off", "older", "The check says good"]]) {
    const list = JSON.parse((await (await fetch(U + "/api/events?jobs=1", { headers: { cookie: "ytsrt_lang=" + lang }, signal: AbortSignal.timeout(8000) }).then(async (r) => {
      const rd = r.body.getReader(), d = new TextDecoder(); let s = "";
      while (!/event: health\ndata: .*\n\n/.test(s)) { const { value, done } = await rd.read(); if (done) break; s += d.decode(value); }
      rd.cancel(); return /event: health\ndata: (.*)\n\n/.exec(s)[1];
    })))).problems.map((x) => x.msg);
    const about = (f) => list.filter((m) => m.includes(f) && m.includes(off)).length;
    ok(lang + ": each one that is off is named once", ["b-half.js", "c-syntax.js", "d-none.js", "e-new.js", "f-old.js", "g-same.js", "h-core.js", "i-wrong.js", "j-hangs.js"].every((f) => about(f) === 1), JSON.stringify(list));
    ok(lang + ": the others are not", !["a-good.js", "k-helper.js", "l-second.js"].some(about));
    ok(lang + ": why", list.some((m) => m.includes("f-old.js") && m.includes(older)) && list.some((m) => m.includes("d-none.js") && m.includes("MODULES.md")), JSON.stringify(list));
    ok(lang + ": all in one language", lang === "zh" || !list.some((m) => /[\u4e00-\u9fff]/.test(m)), JSON.stringify(list));
    ok(lang + ": a module's check shows", list.includes(says), JSON.stringify(list));
    const page = await (await get("/settings", lang)).text(), home = await get("/", lang), html = await home.text();
    ok(lang + ": Settings lists those that are on", /a-good\.js \(all sorts, default true\) · l-second\.js \(second default false\)/.test(page), page.match(/a-good[^<]*/)?.[0]);
    ok(lang + ": logins on the main page", home.status === 200 && html.includes(lang === "en" ? "Good login" : "好的登录") && !html.includes("Half"), html.match(/<option[^>]*good[^<]*<[^<]*/)?.[0]);
  }

  const done = async (cookies) => {
    const { id } = await (await post("/api/jobs", { url: "https://www.youtube.com/watch?v=x", lang: "en", cookies })).json();
    let j; for (let i = 0; i < 80; i++) { j = (await (await get("/api/jobs")).json()).find((x) => x.id === id); if (["done", "error"].includes(j?.state)) break; await sleep(250); }
    return { state: j?.state, meta: readFileSync(join(DATA, "jobs", id, "meta.json"), "utf8"), left: existsSync(join(DATA, "run", `cookies-job-${id}.txt`)) };
  };
  const g = await done("");
  ok("login: the module's default is used, its file deleted", g.state === "done" && /good, job has no state/.test(g.meta) && !g.left && !g.meta.includes("canary-login"), g.meta.slice(0, 900));
  for (const c of ["args", "notalist"]) { const r = await done(c); ok(`login: "${c}" fails, the job goes on signed out`, r.state === "done" && r.meta.includes(c + " failed"), r.meta.slice(0, 900)); }

  const said = readFileSync(join(DATA, "logs", "yt-srt.log"), "utf8");
  ok("log: the reasons", [/b-half\.js is switched off[\s\S]*halfway/, /e-new\.js is switched off: it is for interface \d+/, /d-none\.js.*not stated/, /g-same\.js[\s\S]*already is a tool "echo"/, /h-core\.js[\s\S]*already is a tool "list_jobs"/, /i-wrong\.js[\s\S]*addWhisper/, /j-hangs\.js[\s\S]*did not finish/, /label trouble/, /args trouble/, /check trouble/].every((re) => re.test(said)), said.slice(0, 3000));
  ok("log: a check that keeps failing is told once", said.split("check trouble").length === 2);
} catch (e) { fail++; console.log("FAIL test crashed:", e.stack || e); }
finally { p.kill(); await sleep(500); try { rmSync(DATA, { recursive: true, force: true }); } catch {} }
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
