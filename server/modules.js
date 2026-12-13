// modules.js — private modules (add-ons): install-specific code kept out of the public release, such
// as deploying from a synced folder or borrowing another app's Whisper.
//
// Every .js file in `modulesDir` (config.json; default: private/ beside yt-srt-server.js) that
// exports `api` and `register(app)` is loaded at start. MODULES.md describes what it may do; this
// file is the only place that does it. Rules:
//   - `api` says which version of the interface the module was written for. Outside the range in
//     module-api.json the module is switched off, and the pages say so.
//   - What a module adds counts only when its register() has finished: all of it or nothing.
//   - A module's own code (a label, a check, a login) that fails later is logged and passed over.
// Change module-api.json when the interface changes: `newest` for every addition, `oldest` too when
// something a module may rely on is removed or works differently.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { L } from "../i18n.js";
import { BIN, DATA, HERE, RUN_DIR, conf } from "./env.js";
import { ENGINE, cookieCopy, suggestCookies } from "./engine.js";
import { SETTINGS } from "./access.js";
import { log } from "./log.js";
import { busy, requestRestart } from "./jobs.js";
import { inbox } from "./reviews.js";
import { extraTools, mcpTools } from "./mcp-tools.js";

const RANGE = JSON.parse(readFileSync(new URL("./module-api.json", import.meta.url), "utf8"));
const PATIENCE = 15000;         // how long register() may take
export const MODULES = [];      // { file, on, what, why: "" | "none" | "old" | "new" | "failed", api }

const need = (good, what) => { if (!good) throw new TypeError(what); };
const isText = (x) => typeof x === "string" || typeof x === "function" || (!!x && typeof x.zh === "string" && typeof x.en === "string");
// Text for people: a string, { zh, en }, or a function of the language ("zh" | "en").
const inLang = (x, lang) => String(typeof x === "function" ? x(lang) : typeof x === "string" ? x : x[lang] ?? x.zh);

// What register() gets, and commit(), which puts what it added in place.
function createApp(file) {
  const todo = [], first = { whisper: [], ffmpeg: [], cookies: [] }, names = new Set();
  let open = true;
  const say = (m) => `[${file}] ${m}`;
  const later = (f) => { need(open, "only possible while register() runs"); todo.push(f); };
  const place = (list, item, opt) => later(() => { if (opt?.first) first[list].push(item); else ENGINE[list].push(item); });
  // A module's own function, called later: a fault in it gives `other` and a line in the log.
  // once: only the first time, for what runs again and again.
  const guarded = (what, f, other, once = true) => {
    let told = false;
    return (...a) => {
      try { return f(...a); } catch (e) { if (!told || !once) log.error(say(what + " failed"), e); told = true; return other(...a); }
    };
  };
  const defaults = new Set();

  const app = Object.freeze({
    api: RANGE.newest,
    paths: Object.freeze({ app: HERE, data: DATA, bin: BIN, run: RUN_DIR }),
    config: Object.freeze((({ mcpToken, ...rest }) => structuredClone(rest))(conf.raw)),
    log: (m) => log.info(say(m)),
    warn: (m) => log.warn(say(m)),
    busy: () => busy(),
    requestRestart: (why) => requestRestart(String(why || file)),
    loginFile(job, text) { need(job?.id && typeof text === "string", "loginFile(job, text)"); return cookieCopy({ id: job.id }, text); },

    addWhisper(x, opt) {
      need(x && isAbsolute(String(x.dir || "")) && typeof x.gpu === "boolean" && typeof x.label === "string", "addWhisper({ dir, gpu, label })");
      place("whisper", { dir: x.dir, gpu: x.gpu, label: x.label }, opt);
    },
    addFfmpeg(dir, opt) { need(isAbsolute(String(dir || "")), "addFfmpeg(dir)"); place("ffmpeg", dir, opt); },
    addJsRuntime(kind, exe) {                                    // after the others of its kind: deno is preferred to bun
      need(["deno", "bun"].includes(kind) && isAbsolute(String(exe || "")), 'addJsRuntime("deno" | "bun", exe)');
      later(() => { const i = ENGINE.js.findLastIndex(([k]) => k === kind); ENGINE.js.splice(i < 0 ? ENGINE.js.length : i + 1, 0, [kind, exe]); });
    },
    addLogin(x, opt) {
      need(x && /^[a-z]+$/.test(x.id || "") && isText(x.label) && typeof x.args === "function", "addLogin({ id, label, args })");
      need(!ENGINE.cookies.some((c) => c.id === x.id) && !names.has("login " + x.id), `there already is a login "${x.id}"`);
      names.add("login " + x.id);
      place("cookies", {
        id: x.id,
        label: guarded(`login ${x.id}: label`, (t, lang) => inLang(x.label, lang), () => x.id),
        args: guarded(`login ${x.id}`, (job) => {
          const a = x.args({ id: job.id, url: job.url, note: (n) => { job.cookieNote = String(n); } });
          need(Array.isArray(a) && a.every((s) => typeof s === "string"), "args() must return a list of yt-dlp options");
          return a;
        }, (job) => { job.cookieNote = `${x.id} failed (see the log) — continuing signed out`; return []; }, false),
      }, opt);
    },
    addCheck(f) {
      need(typeof f === "function", "addCheck(function)");
      const safe = guarded("check", (lang, login) => {
        const r = f({ lang, login });
        if (r) need(["warn", "bad"].includes(r.sev) && isText(r.text), "a check returns null or { sev, text }");
        return r ? { sev: r.sev, msg: inLang(r.text, lang) } : null;
      }, () => null);
      later(() => ENGINE.problems.push(({ lang, defaultCookies }) => safe(lang, defaultCookies)));
    },
    addTool(x) {
      need(x && /^[a-z][a-z0-9_]{0,49}$/.test(x.name || "") && isText(x.title) && isText(x.description) && typeof x.run === "function", "addTool({ name, title, description, input, run })");
      const input = Object.entries(x.input || {});
      for (const [k, p] of input) need(["string", "number", "boolean"].includes(p?.type) && isText(p.description ?? "") && (p.default === undefined || typeof p.default === p.type), `addTool: input "${k}"`);
      need(!(x.name in mcpTools) && !extraTools.some((y) => y.name === x.name) && !names.has("tool " + x.name), `there already is a tool "${x.name}"`);
      names.add("tool " + x.name);
      later(() => extraTools.push({
        name: x.name, run: async (args) => { const r = await x.run(args); return r && typeof r === "object" && !Array.isArray(r) ? r : { ok: true, result: r ?? null }; },
        describe: (lang) => ({ title: inLang(x.title, lang), description: inLang(x.description, lang),
          input: Object.fromEntries(input.map(([k, p]) => [k, { type: p.type, description: inLang(p.description ?? "", lang), default: p.default, optional: !!p.optional }])) }),
      }));
    },
    // A value for a setting config.json leaves out; the first module to offer one wins.
    // -> whether it is used now
    setDefault(key, value) {
      need(["inboxRoot", "modelsDir", "cookies"].includes(key) && typeof value === "string" && value, 'setDefault("inboxRoot" | "modelsDir" | "cookies", text)');
      const free = !defaults.has(key) && !taken.has(key), used = free && (key === "cookies" ? !conf.isSet("cookieBrowser") : key === "modelsDir" ? !ENGINE.modelsDir : !SETTINGS.inboxRoot);
      if (!free) return false;
      defaults.add(key);
      later(() => {
        taken.add(key);
        if (key === "cookies") suggestCookies(value);           // kept even when not used now: the setting can be cleared later
        else if (used && key === "modelsDir") ENGINE.modelsDir = value;
        else if (used) inbox.root = value;
      });
      return used;
    },
  });
  return {
    app,
    close() { open = false; },
    commit() { for (const f of todo) f(); for (const [list, items] of Object.entries(first)) ENGINE[list].unshift(...items); },
  };
}
const taken = new Set();        // settings a module has given a default

// range: of another version (update.js asks before it installs one)
export const fits = (api, range = RANGE) => (!Number.isInteger(api) ? "none" : api < range.oldest ? "old" : api > range.newest ? "new" : "");

export async function loadModules(dir = conf.path("modulesDir") || join(HERE, "private")) {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir).filter((x) => /\.m?js$/.test(x)).sort()) {
    const m = { file, on: false, what: "", why: "", api: null };
    let made = null, timer = null;
    try {
      const mod = await import(pathToFileURL(join(dir, file)).href);
      if (typeof mod.register !== "function") continue;         // a helper file
      MODULES.push(m);
      m.api = mod.api ?? null; m.why = fits(mod.api);
      if (m.why) { log.warn(`module ${file} is switched off: it is for interface ${m.api ?? "(not stated)"}, this Linecue has ${RANGE.oldest} to ${RANGE.newest}`); continue; }
      made = createApp(file);
      const what = await Promise.race([mod.register(made.app), new Promise((_, no) => { timer = setTimeout(() => no(new Error("register() did not finish")), PATIENCE); })]);
      made.close();
      made.commit();
      m.on = true; m.what = typeof what === "string" ? what : "";
    } catch (e) {
      made?.close();
      if (!MODULES.includes(m)) MODULES.push(m);
      m.why = "failed";
      log.error(`module ${file} is switched off: it failed to load`, e);
    } finally { clearTimeout(timer); }
  }
  // what is off shows as a warning on the main page and in Settings
  for (const m of MODULES.filter((x) => !x.on)) ENGINE.problems.push(({ lang }) => ({ sev: "warn", msg: whyOff(m, lang) }));
}

function whyOff(m, lang) {
  const t = L(lang);
  return t`附加模块 ${m.file} 没有启用:` + (m.why === "failed" ? t`载入时出错,原因见日志。`
    : m.why === "new" ? t`它需要更新版的 Linecue。`
    : m.why === "old" ? t`它是给旧版 Linecue 写的,要更新它。`
    : t`它没有写明接口版本(见 MODULES.md)。`);
}
// For Settings: the modules that are on.
export function modulesRow(lang) {
  const on = MODULES.filter((m) => m.on);
  return on.length ? [{ sev: "ok", label: L(lang)`附加模块`, detail: on.map((m) => m.file + (m.what ? ` (${m.what})` : "")).join(" · ") }] : [];
}
