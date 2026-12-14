// engine.js — the programs a transcription needs (whisper, models, ffmpeg, yt-dlp, a JS runtime),
// the YouTube login sources, and the self-checks that report what is missing.
//
// The core looks only in the data folder and config.json. A private module (one that borrows
// another app's engine, say) adds candidates to ENGINE before the server starts.
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { L, localize } from "../i18n.js";
import { writeAtomic } from "../files.js";
import { advice, card, usableCard } from "./hardware.js";
import { BIN, DATA, RUN_DIR, conf, serverLang, tm } from "./env.js";

export const hasFf = (d) => !!d && existsSync(join(d, "ffmpeg.exe")) && existsSync(join(d, "ffprobe.exe"));
export const YTDLP = join(BIN, "yt-dlp.exe");
export const ENGINE = {
  // whisper-cli.exe folders, first match wins; gpu:false ones are the fallback if a GPU build fails
  whisper: [
    ...(conf.path("whisperDir") ? [{ dir: conf.path("whisperDir"), gpu: conf.get("whisperGpu"), label: conf.get("whisperGpu") ? "GPU (config)" : "CPU (config)" }] : []),
    { dir: join(BIN, "whisper-gpu"), gpu: true, label: "GPU/CUDA" },
    { dir: join(BIN, "whisper-cpu"), gpu: false, label: "CPU" },
  ],
  modelsDir: conf.isSet("modelsDir") ? conf.path("modelsDir") : "",   // "" = a module's, else the default folder
  ffmpeg: [join(BIN, "ffmpeg")],                 // folders holding ffmpeg.exe + ffprobe.exe; then PATH
  js: [["deno", join(BIN, "deno.exe")], ["bun", join(BIN, "bun.exe")]],   // then the Bun running this server
  // YouTube login sources shown in the form, first = recommended. args(job) returns yt-dlp flags
  // and sets job.cookieNote; label may be a function (evaluated when the page is drawn).
  cookies: [
    { id: "firefox", label: "Firefox", args: (job) => { job.cookieNote = "firefox"; return ["--cookies-from-browser", "firefox"]; } },
    { id: "file", label: (t) => t`cookie 文件(数据夹的 cookies.txt)` + (existsSync(join(DATA, "cookies.txt")) ? "" : t`(未找到)`),
      args: (job) => {
        const src = join(DATA, "cookies.txt");
        if (!existsSync(src)) { job.cookieNote = "cookies.txt not found — continuing signed out"; return []; }
        let out;                                                 // a copy: yt-dlp rewrites the file it is given
        try { out = cookieCopy(job, readFileSync(src)); }
        catch { job.cookieNote = "cookies.txt could not be copied — continuing signed out"; return []; }
        job.cookieNote = "cookies.txt"; return ["--cookies", out];
      } },
    { id: "edge", label: "Edge(通常读不到)", args: (job) => { job.cookieNote = "edge (blocked by app-bound encryption on Windows)"; return ["--cookies-from-browser", "edge"]; } },
    { id: "chrome", label: "Chrome(通常读不到)", args: (job) => { job.cookieNote = "chrome (blocked by app-bound encryption on Windows)"; return ["--cookies-from-browser", "chrome"]; } },
    { id: "none", label: "不用登录", args: (job) => { job.cookieNote = "none"; return []; } },
  ],
  problems: [],   // extra self-checks: () => ({ sev, msg }) or null
};
export const modelDir = () => ENGINE.modelsDir || conf.path("modelsDir");
export function ffmpegDir() {
  const d = ENGINE.ffmpeg.find(hasFf);
  if (d) return d;
  const w = typeof Bun !== "undefined" && Bun.which ? Bun.which("ffmpeg") : null;
  if (w && hasFf(dirname(w))) return dirname(w);
  return ENGINE.ffmpeg[0];
}
// A label is a string or a function of the language tag (evaluated when the page is drawn).
export const cookieLabel = (c, lang = "zh") => localize(typeof c.label === "function" ? c.label(L(lang), lang) : c.label, lang, true);
// the login source to suggest in error messages: the first one that is not a blocked browser or none
export const recommendedLogin = (lang = "zh") => cookieLabel(ENGINE.cookies.find((c) => !["edge", "chrome", "none"].includes(c.id)) || ENGINE.cookies[0], lang);

// The login source for YouTube when a job names none: config.json, else what a module suggests.
let moduleCookies = "";
export const defaultCookies = () => conf.get("cookieBrowser") || moduleCookies || "none";
export function suggestCookies(id) { if (!moduleCookies) moduleCookies = String(id); return !conf.isSet("cookieBrowser"); }

// yt-dlp needs a JS runtime to solve YouTube's signature / n challenges.
// We pass --ignore-config, so this must be supplied explicitly.
export function jsRuntimeArgs() {
  for (const [kind, exe] of ENGINE.js) if (existsSync(exe)) return ["--js-runtimes", `${kind}:${exe}`];
  if (typeof Bun !== "undefined" && process.execPath && existsSync(process.execPath)) return ["--js-runtimes", `bun:${process.execPath}`];
  return [];
}

// Login cookies handed to yt-dlp live in a per-job copy in run\, only while yt-dlp needs it:
// dropCookies runs after the download and when the job ends; sweepCookies (at start) removes what
// a crash or power cut left. cookies.txt in the data folder is the user's own file: never touched.
const cookieCopyPath = (job) => join(RUN_DIR, `cookies-job-${job.id}.txt`);
export function cookieCopy(job, data) { const f = cookieCopyPath(job); writeAtomic(f, data); return f; }
export function dropCookies(job, tries = 6) {
  try { rmSync(cookieCopyPath(job), { force: true }); }
  catch { if (tries > 0) setTimeout(() => dropCookies(job, tries - 1), 500); }   // a killed yt-dlp holds it briefly
}
export function sweepCookies() {
  for (const f of readdirSync(RUN_DIR)) if (f === "cookies-file.txt" || /^cookies-job-.*\.(txt|tmp)$/.test(f))
    try { rmSync(join(RUN_DIR, f), { force: true }); } catch {}
}

export function cookieArgs(job) {
  const src = job.cookies || defaultCookies();
  const c = ENGINE.cookies.find((x) => x.id === src);
  if (c) return c.args(job);
  if (src === "none" || !/^[a-z]+$/.test(src)) { job.cookieNote = "none"; return []; }
  job.cookieNote = `${src} (not in this install's list)`;
  return ["--cookies-from-browser", src];
}

export function models() {
  const d = modelDir();
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith(".bin")).sort();
}

export function whisperExe() {
  for (const c of ENGINE.whisper) {
    const exe = join(c.dir, "whisper-cli.exe");
    if (existsSync(exe)) return { exe, gpu: c.gpu, label: c.label, dir: c.dir };
  }
  return null;
}

// The one we fall back to if the GPU build won't run.
export function whisperCpuExe() {
  for (const c of ENGINE.whisper) {
    if (c.gpu) continue;
    const exe = join(c.dir, "whisper-cli.exe");
    if (existsSync(exe)) return exe;
  }
  return null;
}

// ---- DTW token-level timestamps ----
// whisper.cpp only ships alignment-head presets for the official OpenAI checkpoints.
// distil-* (and anything unrecognised) has none, so DTW is unavailable for it.
export function dtwPreset(model) {
  const m = String(model || "").toLowerCase().replace(/^ggml-/, "").replace(/\.bin$/, "")
    .replace(/[-_.]q\d+(_\d+|_k(_[sml])?)?$/, "");                     // drop quantisation suffix
  if (/distil/.test(m)) return null;
  const map = {
    "tiny": "tiny", "tiny.en": "tiny.en", "base": "base", "base.en": "base.en",
    "small": "small", "small.en": "small.en", "medium": "medium", "medium.en": "medium.en",
    "large-v1": "large.v1", "large": "large.v1", "large-v2": "large.v2",
    "large-v3": "large.v3", "large-v3-turbo": "large.v3.turbo",
  };
  return map[m] || null;
}

// ---- dependency self-check (shown as a banner on the page) ----
export const depsCache = new Map();
export function depProblems(lang = serverLang()) {
  const c = depsCache.get(lang);
  if (c && Date.now() - c.at < 30000) return c.val;
  const t = L(lang);
  const out = conf.problems(lang);
  const w = whisperExe();
  if (!w) out.push({ sev: "bad", msg: t`找不到 Whisper(bin\\whisper-gpu 或 bin\\whisper-cpu 里要有 whisper-cli.exe),无法转写。到「设置」里的安装页下载。` });
  else if (!w.gpu && usableCard()) out.push({ sev: "warn", msg: t`这台电脑有 NVIDIA 显卡,但 Whisper 只能用处理器,转写会很慢。到「设置」里的安装页下载显卡版。` });
  let ms = [];
  try { ms = models(); } catch {}
  if (!ms.length) out.push({ sev: "bad", msg: t`模型文件夹里没有模型(` + modelDir() + t`)。到「设置」里的安装页下载,或在 config.json 设 modelsDir。` });
  if (!hasFf(ffmpegDir())) out.push({ sev: "bad", msg: t`缺少 ffmpeg/ffprobe,下载的音频无法转换给 Whisper。` });
  if (!existsSync(YTDLP)) out.push({ sev: "bad", msg: t`bin\\ 里缺少 yt-dlp.exe。` });
  if (!jsRuntimeArgs().length) out.push({ sev: "warn", msg: t`缺少解 YouTube 验证用的程序(bun.exe 或 deno.exe),YouTube 下载多半会失败。` });
  for (const f of ENGINE.problems) {
    try { const r = f({ defaultCookies: defaultCookies(), lang, t }); if (r) out.push({ ...r, msg: localize(r.msg, lang, true) }); } catch {}
  }
  depsCache.set(lang, { at: Date.now(), val: out });
  return out;
}

// The Settings page: its health checklist.
export async function healthList(lang, supervised, oldWatchdog) {
  const t = L(lang), out = conf.problems(lang).map((p) => ({ sev: p.sev, label: t`设置`, detail: p.msg }));
  const w = whisperExe();
  out.push(w ? { key: "whisper", sev: w.gpu || !usableCard() ? "ok" : "warn", label: "Whisper", detail: w.gpu ? t`显卡加速` : t`没有用显卡(较慢)` + (card()?.why === "driver" ? t`。NVIDIA 驱动太旧:更新驱动后,到安装页下载显卡版` : "") }
             : { sev: "bad", label: "Whisper", detail: t`找不到` });
  let ms = [];
  try { ms = models(); } catch {}
  out.push({ sev: ms.length ? "ok" : "bad", label: t`模型`, detail: ms.length ? ms.join(" · ") : t`没有` });
  out.push({ sev: hasFf(ffmpegDir()) ? "ok" : "bad", label: "ffmpeg", detail: hasFf(ffmpegDir()) ? t`有` : t`缺少` });
  const yv = existsSync(YTDLP) ? await ytdlpVersion() : null;
  out.push({ key: "ytdlp", sev: yv ? "ok" : "bad", label: "yt-dlp", detail: yv || t`缺少` });
  const js = jsRuntimeArgs();
  out.push({ sev: js.length ? "ok" : "warn", label: t`YouTube 验证`, detail: js.length ? String(js[1] || js[0]).split(":")[0] : t`没有(YouTube 下载多半会失败)` });
  for (const f of ENGINE.problems) {
    try { const r = f({ defaultCookies: defaultCookies(), lang, t }); if (r) out.push({ sev: r.sev, label: t`提示`, detail: localize(r.msg, lang, true) }); } catch {}
  }
  if (oldWatchdog) out.push({ sev: "warn", label: t`自动恢复`, detail: t`开着,但还是更新前的版本。空闲时会自动换新;一直没换就运行 yt-srt.bat restart` });
  else out.push({ sev: supervised ? "ok" : "warn", label: t`自动恢复`, detail: supervised ? t`开着(出错时会自动重新启动)` : t`关着(从开始菜单或用 yt-srt.bat start 打开才有)` });
  return out;
}

// The default when none is named: the most accurate one installed that fits this PC (distil-* last).
const MODEL_PREFERENCE = ["large-v3", "large-v3-turbo", "large-v2", "large-v1", "large", "medium", "medium.en", "small", "small.en", "base", "base.en", "tiny", "tiny.en"];
export function bestModel(all = models()) {
  const tight = all.length > 1 ? advice(!!whisperExe()?.gpu).tight : [], fits = all.filter((m) => !tight.some((x) => m === `ggml-${x}.bin`));
  const ms = fits.length ? fits : all;
  for (const p of MODEL_PREFERENCE) { const hit = ms.find((m) => m === `ggml-${p}.bin`); if (hit) return hit; }
  return ms.find((m) => !m.includes("distil")) || ms[0];
}
export function resolveModel(name) {
  const ms = models();
  if (!name) return bestModel(ms);
  const n = String(name).toLowerCase().replace(/^ggml-/, "").replace(/\.bin$/, "");
  const hit = ms.find((m) => m.toLowerCase() === `ggml-${n}.bin`);
  if (!hit) throw new Error(tm`找不到模型 ${name}。可用:${ms.map((m) => m.replace(/^ggml-|\.bin$/g, "")).join(tm`、`)}`);
  return hit;
}

export async function ytdlpVersion() {
  try { const p = Bun.spawn([YTDLP, "--version"], { stdout: "pipe", stderr: "pipe" }); const t = await new Response(p.stdout).text(); await p.exited; return t.trim(); }
  catch { return null; }
}
