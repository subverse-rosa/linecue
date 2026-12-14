// bun tests/update-test.mjs — updating from a release and going back (server/update.js, yt-srt.ps1
// and scripts/build-release.mjs), on Windows, with the real watchdog.
//
// Nothing comes from the internet: an install in %TEMP% asks a server in this test instead of GitHub.
// Its watchdog uses a lock of its own, so a yt-srt that is running on this PC is left alone.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pack } from "../scripts/build-release.mjs";

if (process.platform !== "win32") { console.log("skipped (Windows only)"); process.exit(0); }
const SRC = join(import.meta.dir, ".."), T = mkdtempSync(join(tmpdir(), "yt-srt-update-")), REPO = "someone/linecue";
const APP = join(T, "app 副本"), DATA = join(T, "data"), WIN = process.env.SystemRoot || "C:\\Windows";
let fail = 0, pass = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 90000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const v = await f(); if (v) return v; } return null; };
const read = (f) => readFileSync(join(APP, f), "utf8");

// ---- the releases
let latest = "1.0.0", wrong = false;
const zips = {};
const web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  const p = new URL(req.url).pathname;
  if (p === `/repos/${REPO}/releases/latest`) {
    const b = zips[latest], name = `Linecue-${latest}.zip`;
    return Response.json({ tag_name: "v" + latest, body: "what is new in " + latest + " <b>", assets: [{ name, size: b.length, browser_download_url: web.url + name,
      digest: "sha256:" + (wrong ? "0".repeat(64) : createHash("sha256").update(b).digest("hex")) }] });
  }
  const b = zips[/^\/Linecue-(.+)\.zip$/.exec(p)?.[1]];
  return b ? new Response(b) : new Response("no", { status: 404 });
} });
const base = web.url.href.slice(0, -1), lock = "yt-srt-test-" + randomBytes(4).toString("hex");
const tree = join(T, "tree");
cpSync(SRC, tree, { recursive: true, filter: (f) => !/[\\/](node_modules|private|\.git|deploy-manifest\.json|RELEASE\.json|DEPLOYED\.json)$/.test(f) });
const change = (f, g) => { const p = join(tree, f); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, g(existsSync(p) ? readFileSync(p, "utf8") : "")); };
change("server/update.js", (s) => s.replaceAll("https://api.github.com", base));
change("yt-srt.ps1", (s) => s.replaceAll("https://api.github.com", base).replaceAll("yt-srt-watchdog'", lock + "'").replaceAll("Start-This $to 60", "Start-This $to 20"));
const release = (version) => { zips[version] = readFileSync(pack(tree, { version, repo: REPO, out: T }).zip); };
release("1.0.0");
change("extra/new.txt", () => "new"); rmSync(join(tree, "restart.bat"));
change("README.md", (s) => "version 1.1\n" + s); change("yt-srt.ps1", (s) => s + "\n# 1.1\n");
release("1.1.0");
const good = readFileSync(join(tree, "yt-srt-server.js"), "utf8");
change("yt-srt-server.js", (s) => s + "\nthrow new Error('this one is broken');\n"); change("extra/third.txt", () => "3");
release("1.2.0");
writeFileSync(join(tree, "yt-srt-server.js"), good);
release("1.3.0");
writeFileSync(join(tree, "yt-srt-server.js"), good + "\nthrow new Error('this one is broken');\n");
release("1.4.0");
writeFileSync(join(tree, "yt-srt-server.js"), good);
release("1.5.0");

// ---- the install
const unpack = (zip, to) => { mkdirSync(to, { recursive: true }); return Bun.spawnSync([join(WIN, "System32", "tar.exe"), "-x", "-f", zip, "--strip-components", "1"], { cwd: to }).exitCode === 0; };
ok("zip unpacks", unpack(join(T, "Linecue-1.0.0.zip"), APP) && existsSync(join(APP, "RELEASE.json")) && !existsSync(join(APP, "tests")) && !existsSync(join(APP, "scripts")));
mkdirSync(join(APP, "private")); writeFileSync(join(APP, "private", "mine.js"), 'export const api = 1; export function register() { return "mine"; }');
const own = read("README.md") + "\nmy own note\n"; writeFileSync(join(APP, "README.md"), own);
mkdirSync(DATA);
const PORT = 20000 + Math.floor(Math.random() * 9000), U = `http://127.0.0.1:${PORT}`, cfg = JSON.stringify({ port: PORT, bind: "local", lang: "zh" });
writeFileSync(join(DATA, "config.json"), cfg);
const env = { ...process.env, YTSRT_DATA: DATA, YTSRT_SUPERVISED: "", YTSRT_WATCHDOG: "", PSModulePath: "" };
for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
env.Path = [dirname(process.execPath), join(WIN, "System32"), WIN, join(WIN, "System32", "WindowsPowerShell", "v1.0")].join(";");
const ps = async (...args) => {
  const p = Bun.spawn(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(APP, "yt-srt.ps1"), ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [a, b, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: a + b };
};
const get = (p, headers = {}) => fetch(U + p, { headers });
const post = async (p, body, headers = {}) => (await fetch(U + p, { method: "POST", headers: { "content-type": "application/json", origin: U, ...headers }, body: JSON.stringify(body ?? {}) })).json();
const version = async () => { try { return (await (await get("/healthz")).json()).version; } catch { return null; } };
const state = async () => { try { return await (await get("/api/update")).json(); } catch { return null; } };
const swapped = () => { try { return JSON.parse(readFileSync(join(DATA, "run", "update.json"), "utf8")); } catch { return {}; } };
const kept = () => readdirSync(join(DATA, "versions")).join();
const offer = async (v) => { latest = v; await sleep(3100); return post("/api/update/check"); };
const stopAll = async () => {
  for (const f of ["watchdog.pid", "server.pid"]) try { process.kill(Number(readFileSync(join(DATA, "run", f), "utf8"))); } catch {}
  await until(async () => !(await version()), 10000);
};

async function pages() {
  // someone's own window that happens to name the folder: no start, stop or update may close it
  const other = Bun.spawn(["powershell.exe", "-NoProfile", "-Command", `Start-Sleep 900 # ${APP}\\notes.txt`], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try { await updates(); ok("another program that names the folder is left alone", other.exitCode === null && !other.killed); }
  finally { other.kill(); }
}
async function updates() {
  ok("starts", (await ps("start")).code === 0 && await until(async () => await version() === "1.0.0"));
  let s = await post("/api/update/check");
  ok("newest already", s.ok && s.newer === "" && s.version === "1.0.0", JSON.stringify(s));
  s = await offer("1.1.0");
  ok("a newer one", s.newer === "1.1.0" && s.notes.includes("<b>") && s.page === `https://github.com/${REPO}/releases/tag/v1.1.0` && !s.previous, JSON.stringify(s));
  ok("the main page hears of it", (await (await get("/healthz")).json()).update === "1.1.0");
  for (const [lang, word] of [["zh", "查看有没有新版"], ["en", "Look for a new version"]]) {
    const h = await (await get("/settings", { cookie: "ytsrt_lang=" + lang })).text();
    ok("settings: " + lang, h.includes('id="update"') && h.includes(word) && h.includes('name="updates"'));
  }
  const far = { host: "pc.tail1234.ts.net", origin: "http://pc.tail1234.ts.net", "tailscale-user-login": "me@example.com" };
  ok("another device: may not", (await post("/api/update/install", {}, far)).code === "this_pc_only" && (await post("/api/update/back", {}, far)).code === "this_pc_only", JSON.stringify(await post("/api/update/back", {}, far)));
  ok("nothing to go back to", (await post("/api/update/back")).code === "no_earlier");

  wrong = true;
  await post("/api/update/install");
  s = await until(async () => { const x = await state(); return x?.phase === "failed" && x; });
  ok("wrong checksum: refused", /checksum/.test(s?.problem) && await version() === "1.0.0" && !existsSync(join(APP, "extra")), JSON.stringify(s));
  wrong = false;

  s = await post("/api/update/install");
  ok("installing", s.phase === "getting", JSON.stringify(s));
  ok("updated", await until(async () => await version() === "1.1.0" && swapped().state === "done"), JSON.stringify(swapped()));
  ok("files: changed, new, gone", read("README.md").startsWith("version 1.1") && read("extra/new.txt") === "new" && !existsSync(join(APP, "restart.bat")));
  ok("mine stays", existsSync(join(APP, "private", "mine.js")) && readFileSync(join(DATA, "config.json"), "utf8") === cfg);
  await until(() => kept() === "1.0.0", 5000);
  ok("only the version before is kept", kept() === "1.0.0", kept());
  ok("nothing half-done", !readdirSync(APP).some((f) => f.endsWith(".new")) && !readdirSync(join(DATA, "run")).some((f) => f.startsWith("setup-")), [...readdirSync(APP), ...readdirSync(join(DATA, "run"))].join());

  s = await state();
  ok("can go back", s?.previous === "1.0.0", JSON.stringify(s));
  await post("/api/update/back");
  ok("went back", await until(async () => await version() === "1.0.0" && swapped().state === "done"), JSON.stringify(swapped()));
  ok("files as they were, own change too", read("README.md") === own && !existsSync(join(APP, "extra", "new.txt")) && existsSync(join(APP, "restart.bat")));
  ok("left again: not announced", !(await (await get("/healthz")).json()).update && (await state()).newer === "1.1.0");

  s = await offer("1.2.0");
  ok("the next one is", (await (await get("/healthz")).json()).update === "1.2.0");
  await post("/api/update/install");
  ok("one that does not start: back by itself", await until(async () => swapped().state === "failed" && swapped().to === "1.2.0" && await version() === "1.0.0"), JSON.stringify(swapped()));
  ok("and says why", /broken/.test(swapped().why) && (await state()).last.to === "1.2.0", JSON.stringify(swapped()));
  ok("stop and start", (await ps("stop")).code === 0 && !(await version()) && (await ps("start")).code === 0 && await until(async () => await version() === "1.0.0"));
  ok("no trace of it", read("README.md") === own && !existsSync(join(APP, "extra", "third.txt")) && read("yt-srt-server.js") === good);
}

async function commands() {
  latest = "1.3.0";
  let r = await ps("update", "-DryRun");
  ok("dry run", r.code === 0 && r.out.includes("1.0.0 -> 1.3.0") && !existsSync(join(DATA, "versions", "1.3.0")), r.out);
  // a zip whose files are not what its own list says
  const real = zips["1.3.0"], dir = join(T, "bad");
  unpack(join(T, "Linecue-1.3.0.zip"), join(dir, "yt-srt")); writeFileSync(join(dir, "yt-srt", "ui.js"), "// other");
  Bun.spawnSync([join(WIN, "System32", "tar.exe"), "-a", "-c", "-f", join(T, "bad.zip"), "-C", dir, "yt-srt"]);
  zips["1.3.0"] = readFileSync(join(T, "bad.zip"));
  r = await ps("update");
  ok("not complete: refused", r.code === 1 && /not complete/.test(r.out) && await version() === "1.0.0", r.out);
  zips["1.3.0"] = real;
  r = await ps("update");
  ok("update", r.code === 0 && await version() === "1.3.0", r.out);
  r = await ps("update");
  ok("again: up to date", r.code === 0 && r.out.includes("up to date"), r.out);

  // cut off in the middle, as by a power cut
  await stopAll();
  writeFileSync(join(DATA, "run", "update.json"), JSON.stringify({ state: "swapping", from: "1.0.0", to: "1.3.0", why: "", at: "" }));
  writeFileSync(join(APP, "ui.js"), "half a fi"); rmSync(join(APP, "config.js"));
  r = await ps("open", "-Progress");
  ok("cut off: the old one is put back", r.code === 0 && r.out.includes(`"url":`) && await version() === "1.0.0" && read("README.md") === own && !existsSync(join(APP, "extra", "new.txt")), r.out);
  ok("and it is noted", swapped().state === "failed" && /cut off/.test(swapped().why));

  await button();

  // a source folder, or a copy `deploy` filled
  writeFileSync(join(APP, "DEPLOYED.json"), "{}");
  r = await ps("update");
  ok("not from a release: says so", r.code === 1 && /did not come from/.test(r.out), r.out);
}

// The button on the main page, in Edge.
async function button() {
  const far = await (await get("/?later", { host: "pc.tail1234.ts.net", "tailscale-user-login": "me@example.com" })).text(), near = await (await get("/?later")).text();
  ok("main page: the button is for this PC only", / data-here/.test(near) && far.includes('id="banner"') && !/ data-here/.test(far));
  const exe = [process.env.EDGE, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find((f) => f && existsSync(f));
  if (!exe) return console.log("(the button is not pressed: Edge not found; set EDGE to a Chromium browser)");
  const at = 9800 + Math.floor(Math.random() * 150);
  const edge = Bun.spawn([exe, "--headless=new", "--remote-debugging-port=" + at, "--user-data-dir=" + join(T, "edge"), "--no-first-run", "--disable-extensions", "--disable-background-networking", "--disable-sync", "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let ws;
  try {
    const tab = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${at}/json`)).json()).find((t) => t.type === "page"); } catch { return null; } }, 20000);
    ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    let n = 0; const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); waiting.delete(d.id); };
    const call = (method, params = {}) => new Promise((r) => { const i = ++n; waiting.set(i, r); setTimeout(() => r(null), 5000).unref(); ws.send(JSON.stringify({ id: i, method, params })); });
    const js = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true }))?.result?.value;
    const shot = async (name) => { if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, name + ".png"), Buffer.from((await call("Page.captureScreenshot"))?.data || "", "base64")); };
    // in front, as for someone who waits for it: a page in the background lets go of its connection
    const says = async () => { await call("Page.bringToFront"); return js("document.getElementById('banner').innerText"); }, press = () => js(`(() => { const b = document.querySelector('#banner [data-do="update"]'); b.click(); return b.textContent; })()`);
    const shown = (what, ms) => until(async () => { const t = await says(); return t?.includes(what) && t; }, ms);

    await offer("1.4.0");
    await call("Network.setCookie", { name: "ytsrt_lang", value: "en", url: U });
    await call("Page.navigate", { url: U + "/?later" });
    ok("button: offered", !!(await shown("Update to 1.4", 15000)), await says()); await shot("offer");
    await press();
    ok("button: one that does not start is explained", !!(await shown("1.4 did not start, so this is again 1.0", 180000)), await says()); await shot("failed");
    ok("button: and it is not offered again", !!(await until(async () => !(await says()).includes("Update to"), 5000)), await says());

    await offer("1.5.0"); wrong = true;
    await shown("Update to 1.5", 15000); await press();
    ok("button: a bad download is explained, and can be tried again", !!(await until(async () => { const t = await says(); return t?.includes("nothing was changed") && t.includes("Update to 1.5"); }, 30000)), await says()); await shot("bad");
    wrong = false;
    await press();
    ok("button: updates, and the page is the new version's", !!(await shown("✓ Updated to 1.5", 180000)) && await version() === "1.5.0", await says()); await shot("done");
    ok("button: said once", await js("sessionStorage.getItem('ytsrt_updated')") === null);
    await call("Browser.close");
  } finally { try { ws?.close(); } catch {} edge.kill(); await Promise.race([edge.exited, sleep(3000)]); }
}

try { await pages(); await commands(); }
catch (e) { fail++; console.log("FAIL", e); }
finally {
  if (fail) for (const f of ["watchdog.log", "yt-srt.log", "server.err.log"]) try { console.log(f + "\n" + readFileSync(join(DATA, "logs", f), "utf8").slice(-2500)); } catch {}
  await stopAll(); web.stop(true);
  for (let i = 0; i < 20; i++) try { rmSync(T, { recursive: true, force: true }); break; } catch { await sleep(300); }
}
console.log(fail ? `${fail} failed, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);
