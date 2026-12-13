// bun tests/config-test.mjs — settings-table.json, config.js, and on Windows the same rules in
// yt-srt.ps1 (its own functions are run on a temporary data folder; nothing is started).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TABLE, check, createConfig } from "../config.js";
import { exampleText } from "../scripts/build-config-example.mjs";

const APP = join(import.meta.dir, "..");
let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const throws = (f) => { try { f(); return false; } catch { return true; } };
const dir = mkdtempSync(join(tmpdir(), "yt-srt-config-"));
const file = join(dir, "config.json");
const write = (o) => writeFileSync(file, typeof o === "string" ? o : JSON.stringify(o));
const open = (o, env = {}) => { if (o === null) rmSync(file, { force: true }); else write(o); return createConfig(dir, env); };

try {
  // old and new installs get their own defaults, once (server/access.js)
  const start = (files) => {
    const d = mkdtempSync(join(tmpdir(), "yt-srt-first-"));
    try {
      for (const [f, o] of Object.entries(files)) writeFileSync(join(d, f), JSON.stringify(o));
      const run = () => Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(pathToFileURL(join(APP, "server", "access.js")).href)})`], { env: { ...process.env, YTSRT_DATA: d }, stderr: "pipe" });
      const read = () => (existsSync(join(d, "config.json")) ? JSON.parse(readFileSync(join(d, "config.json"), "utf8")) : {});
      const r = run(), first = read(); run();
      if (r.exitCode) console.log(r.stderr.toString());
      return [JSON.stringify(first), JSON.stringify(read())];
    } finally { rmSync(d, { recursive: true, force: true }); }
  };
  const same = (name, files, want) => { const got = start(files); ok(name, got.every((x) => x === JSON.stringify(want)), got.join(" then ")); };
  const old = { "secrets.json": { mcpToken: "x".repeat(48) } };
  same("new install: this PC only, the browser's language, also at the second start", {}, { bind: "local", lang: "auto" });
  same("new install: what is set stays", { "config.json": { lang: "en", bind: "all" } }, { lang: "en", bind: "all" });
  same("old install without bind: goes on listening on Tailscale, in Chinese", old, { bind: "tailscale" });
  same("old install with bind: untouched", { ...old, "config.json": { bind: "tailscale", port: 9000 } }, { bind: "tailscale", port: 9000 });

  // the table itself
  for (const [k, f] of Object.entries(TABLE)) {
    ok("table: " + k + " has a known place", ["common", "local", "none"].includes(f.where));
    ok("table: " + k + "'s default passes its own check", !throws(() => check(k, f.default)));
    ok("table: " + k + "'s example passes its own check", !throws(() => check(k, f.example)));
  }
  ok("config.example.json matches the table", readFileSync(join(APP, "config.example.json"), "utf8").replace(/\r\n/g, "\n") === exampleText(), "run: bun scripts/build-config-example.mjs");

  // reading
  let c = open(null);
  ok("no file: defaults", c.get("port") === 8756 && c.get("keepJobs") === 40 && c.get("maxConcurrent") === 1 && c.get("bind") === "local" && !c.broken);
  ok("no file: folders in the data folder", c.path("jobsDir") === join(dir, "jobs") && c.path("modulesDir") === "" && !c.isSet("modelsDir"));
  c = open({ port: "9000", keepJobs: 0, maxConcurrent: "many", bind: "everyone", lang: "fr", allowedRoots: ["C:\\ok", "C:\\b?d"], memoX: 1 });
  ok("numbers as text accepted", c.get("port") === 9000);
  ok("unusable values: defaults", c.get("maxConcurrent") === 1 && c.get("bind") === "local" && c.get("lang") === "" && c.get("allowedRoots").length === 0);
  ok("unusable keepJobs keeps every job", c.get("keepJobs") >= 100000);
  ok("unusable values: each reported", c.problems("en").length === 5 && c.problems("en").every((p) => p.sev === "warn"), JSON.stringify(c.problems("en")));
  ok("a module's own keys are left alone", c.raw.memoX === 1);
  c = open({ keepJobs: 10, port: 9000 }, { KEEP_JOBS: "7", PORT: "x", HOST: "::1" });
  ok("environment wins", c.get("keepJobs") === 7 && c.envOf("keepJobs") === "KEEP_JOBS" && c.get("bind") === "::1");
  ok("unusable environment: default, reported", c.get("port") === 8756 && c.problems("en").length === 1);

  // a file that cannot be read
  for (const text of ['{"port": 9000,', "[1]", "null"]) {
    c = open(text);
    ok("broken file: defaults and a problem", c.get("port") === 8756 && c.get("keepJobs") >= 100000 && c.problems("en")[0].sev === "bad", text);
    ok("broken file: never overwritten", throws(() => c.save({ keepJobs: 5 })) && readFileSync(file, "utf8") === text);
  }

  // saving
  c = open({ port: 9000, keepJobs: 10, memoX: "mine" });
  ok("save: live one applies", c.save({ keepJobs: "12" }).changed[0] === "keepJobs" && c.get("keepJobs") === 12 && c.pending().length === 0);
  c.save({ port: "9100" }, { local: true });
  ok("save: the others wait for a restart", c.get("port") === 9000 && c.pending().join() === "port" && createConfig(dir, {}).get("port") === 9100);
  ok("save: other keys kept", JSON.parse(readFileSync(file, "utf8")).memoX === "mine");
  const was = readFileSync(file, "utf8");
  ok("save: all or nothing", throws(() => c.save({ keepJobs: 20, maxConcurrent: 99 })) && readFileSync(file, "utf8") === was);
  ok("save: this-PC settings", throws(() => c.save({ port: 9200 })));
  ok("save: not settings", ["jobsDir", "mcpToken", "toString", "__proto__", "_comment"].every((k) => throws(() => c.save(JSON.parse(`{"${k}":"x"}`), { local: true }))));
  c.save({ keepJobs: "" });
  ok("save: empty removes", !("keepJobs" in JSON.parse(readFileSync(file, "utf8"))) && c.get("keepJobs") === 40);
  ok("save: a backup each time", readdirSync(join(dir, "backups")).length === 3);

  // yt-srt.ps1 uses the same table
  if (process.platform === "win32") {
    const ps = readFileSync(join(APP, "yt-srt.ps1"), "utf8").replace(/\r\n/g, "\n");
    const part = (re) => { const m = re.exec(ps); if (!m) throw new Error("not found in yt-srt.ps1: " + re); return m[0]; };
    const q = (s) => "'" + s.replace(/'/g, "''") + "'";
    const run = (cfg, body) => {
      if (cfg === null) rmSync(file, { force: true }); else write(cfg);
      const script = join(dir, "t.ps1");
      writeFileSync(script, [`$ErrorActionPreference='Stop'; $Root=${q(APP)}; $Data=${q(dir)}`, "function Bad($m) { Write-Output \"BAD $m\" }",
        part(/\$Cfg {6}= \$null\n[\s\S]*?(?=\$Bin {6}= )/), part(/function Set-ConfigValue[\s\S]*?\n}\n/), body].join("\n"));
      const r = Bun.spawnSync(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { env: { ...process.env, PORT: "" } });
      return (r.stdout.toString() + r.stderr.toString()).trim();
    };
    const show = `"$(CfgInt 'port') $(CfgDir 'binDir')"`;
    ok("ps1: defaults", run(null, show) === `8756 ${join(dir, "bin")}`, run(null, show));
    ok("ps1: values", run({ port: 9000, binDir: "D:\\b" }, show) === "9000 D:\\b");
    ok("ps1: unusable port", run({ port: "x" }, show).startsWith("8756 "));
    const n = readdirSync(join(dir, "backups")).length;
    ok("ps1: saves", run({ port: 9000, inboxRoot: "C:\\字幕收件", allowedRoots: ["jobs"] }, "Set-ConfigValue 'cookieBrowser' 'firefox'") === "True");
    const o = JSON.parse(readFileSync(file, "utf8"));
    ok("ps1: keeps the rest", o.cookieBrowser === "firefox" && o.port === 9000 && o.inboxRoot === "C:\\字幕收件" && Array.isArray(o.allowedRoots), JSON.stringify(o));
    ok("ps1: backup, no temporary file", readdirSync(join(dir, "backups")).length === n + 1 && !readdirSync(dir).some((f) => f.endsWith(".tmp")));
    ok("ps1: first save", run(null, "Set-ConfigValue 'cookieBrowser' 'none'") === "True" && existsSync(file));
    const bad = run('{"port": 9000,', "Set-ConfigValue 'cookieBrowser' 'none'");
    ok("ps1: broken file left alone", /BAD/.test(bad) && readFileSync(file, "utf8") === '{"port": 9000,', bad);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
