// mcp-tools.js — what the MCP endpoint can do. The descriptions are in mcp/mcp.js.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { createMcpHandler } from "../mcp.bundle.js";
import { localize } from "../i18n.js";
import { T_CONTENT, T_FUNC } from "../lowconf.js";
import { parseSrt } from "../subtitles.js";
import { buildPack, packBase } from "./pack.js";
import { writeAtomic } from "../files.js";
import { Problem } from "../errors.js";
import { DATA, JOBS_DIR, RUN_DIR, baseUrl, serverLang, tm } from "./env.js";
import { YTDLP, defaultCookies, models, resolveModel, ytdlpVersion } from "./engine.js";
import { ROOTS, guardPath } from "./access.js";
import { enqueue, hasReport, jobError, jobSummary, jobs, leaving, newJob, queue, recentJobs } from "./jobs.js";
import { isPlaylist, readPlaylist } from "./playlist.js";
import { findMedia, outPaths, reviewItems, rvSessions, saveRv, stemOf } from "./reviews.js";

const stateName = (s) => ({ done: tm`完成`, error: tm`失败`, running: tm`处理中`, queued: tm`排队中`, cancelled: tm`已取消` })[s] || s;
const phaseName = (s) => ({ downloading: tm`下载音频`, transcribing: tm`转写中`, captions: tm`抓官方字幕`, converting: tm`转换音频` })[s] || s;

function jobOut(j) {
  const sum = jobSummary(j);
  return {
    job_id: j.id, state: j.state, 状态: stateName(j.state),
    phase: j.phase ? phaseName(j.phase) : null, progress: j.progress,
    title: j.title, source: j.url || j.upload || j.file || null, model: j.model, language: j.lang,
    kept: !!j.kept, deleted_by_next_job: leaving().includes(j),
    dtw: !!j.dtw, dtw_preset: j.dtwPreset || null,
    started: j.started ? new Date(j.started).toISOString() : null,
    finished: j.finished ? new Date(j.finished).toISOString() : null,
    error: jobError(j, serverLang()),
    review: sum ? { 低把握词: sum.low, 空隙: sum.gaps, 已对上定稿: sum.hasCur } : null,
    review_url: hasReport(j) ? `${baseUrl()}/report/${j.id}` : null,
    editor_url: j.state === "done" ? `${baseUrl()}/editor/${j.id}` : null,
  };
}
function getJob(id) { const j = jobs.get(String(id || "")); if (!j) throw new Error(tm`找不到这个任务:` + id); return j; }

// newJob, with a refusal in words: MCP answers carry a text, not a code.
function addJob(fields) {
  try { return newJob(fields); } catch (e) { throw e instanceof Problem ? new Error(e.say(serverLang())) : e; }
}

function uniqueName(dir, name) {
  if (!existsSync(join(dir, name))) return name;
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { const n = `${stem} (${i})${ext}`; if (!existsSync(join(dir, n))) return n; }
  throw new Error(tm`同名文件太多:` + name);
}

let updating = null;
async function updateYtdlp() {
  const before = await ytdlpVersion();
  const p = Bun.spawn([YTDLP, "-U"], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  const code = await p.exited;
  const after = await ytdlpVersion();
  return { ok: code === 0, before, after, output: out.trim().split(/\r?\n/).slice(-6),
    说明: before === after ? tm`已是最新版(${after})。` : tm`已从 ${before} 更新到 ${after}。` };
}

export const mcpTools = {
  async transcribe_url({ url, model, language, dtw }) {
    if (!/^https?:\/\//i.test(String(url || ""))) throw new Error(tm`这不是网址:` + url);
    if (isPlaylist(url)) throw new Error(tm`这是整个播放清单或频道。先用 read_playlist 列出里面的视频,再逐个转写。`);
    const job = addJob({ url: String(url).slice(0, 2000), model: resolveModel(model), lang: language || "zh",
      cookies: defaultCookies(), captions: false, dtw: dtw !== false, via: "mcp" });
    enqueue(job);
    return { ok: true, job_id: job.id, 说明: tm`已排入队列(第 ${queue.indexOf(job) + 1 || 1} 位)。用 job_status 查进度。` };
  },
  async transcribe_file({ path, model, language, dtw, max_seconds }) {
    const f = guardPath(path, tm`影音文件`);
    if (!existsSync(f)) throw new Error(tm`找不到这个文件:` + f);
    if (!statSync(f).isFile()) throw new Error(tm`这不是文件:` + f);
    const job = addJob({ url: null, file: f, model: resolveModel(model), lang: language || "zh", cookies: "none", captions: false,
      dtw: dtw !== false, maxSeconds: max_seconds ? Math.round(max_seconds) : undefined, via: "mcp" });
    enqueue(job);
    return { ok: true, job_id: job.id, 说明: tm`已排入队列${max_seconds ? tm`(只转写开头 ${Math.round(max_seconds)} 秒)` : ""}。用 job_status 查进度。` };
  },
  async job_status({ job_id }) {
    const j = getJob(job_id);
    return { ok: true, ...jobOut(j), log_tail: j.state === "done" ? [] : (j.log || []).slice(-8),
      说明: j.state === "done" ? tm`已完成,可用 export_job 导出输出包。` : j.state === "error" ? tm`任务失败:` + (jobError(j, serverLang()) || tm`原因见 log_tail`) : tm`进行中,稍后再查。` };
  },
  async list_jobs({ limit }) {
    const list = recentJobs().slice(0, limit || 20).map(jobOut);
    return { ok: true, jobs: list, allowed_roots: ROOTS, models: models().map((m) => m.replace(/^ggml-|\.bin$/g, "")), 说明: tm`共 ${jobs.size} 个任务,列出 ${list.length} 个。` };
  },
  async export_job({ job_id, dest_dir }) {
    const j = getJob(job_id);
    if (j.state !== "done") throw new Error(tm`任务还没完成(${stateName(j.state)})`);
    const dest = guardPath(dest_dir, tm`目标文件夹`);
    const work = join(JOBS_DIR, j.id);
    const pack = buildPack(j, work, { tc: j.tc ?? T_CONTENT, tf: j.tf ?? T_FUNC, runDir: RUN_DIR, appDir: DATA, lang: serverLang() });
    let files;
    if (pack) files = pack.files;
    else if (j.srt && existsSync(j.srt)) files = [{ name: packBase(j) + ".srt", data: readFileSync(j.srt) }];
    else throw new Error(tm`这个任务没有可导出的文件`);
    mkdirSync(dest, { recursive: true });
    const written = [];
    for (const f of files) {
      const name = uniqueName(dest, f.name);
      writeAtomic(join(dest, name), f.data);
      written.push({ file: join(dest, name), renamed: name !== f.name });
    }
    return { ok: true, dest_dir: dest, written, 说明: tm`已写入 ${written.length} 个文件${written.some((w) => w.renamed) ? tm`(有同名文件,已加后缀,没有覆盖)` : ""}。` };
  },
  async open_review({ srt_path, review_path, media_path }) {
    const srt = guardPath(srt_path, tm`字幕`);
    if (!existsSync(srt)) throw new Error(tm`找不到字幕:` + srt);
    if (!parseSrt(readFileSync(srt, "utf8")).entries.length) throw new Error(tm`这个文件读不到字幕:` + srt);
    let rv = review_path ? guardPath(review_path, "review.json") : join(dirname(srt), stemOf(srt) + ".review.json");
    let review = null;
    if (existsSync(rv)) { try { review = JSON.parse(readFileSync(rv, "utf8").replace(/^﻿/, "")); } catch (e) { throw new Error(tm`review.json 不是合法 JSON:` + e.message); } }
    else if (review_path) throw new Error(tm`找不到 review.json:` + rv);
    else rv = null;
    let media = media_path ? guardPath(media_path, tm`影音`) : findMedia(srt, review);
    if (media && !existsSync(media)) throw new Error(tm`找不到影音:` + media);
    const id = randomBytes(9).toString("base64url");
    rvSessions[id] = { srt, review: rv, media, created: Date.now() };
    saveRv();
    const items = review ? reviewItems(review).length : 0;
    return { ok: true, session_id: id, editor_url: `${baseUrl()}/review/${id}`, srt_path: srt, review_path: rv, media_path: media,
      items, outputs: outPaths(srt),
      说明: tm`审阅会话已建立:${items} 条待确认${media ? "" : tm`,没找到影音(只能看文字)`}。在浏览器打开 editor_url;保存后用 get_decisions 取结果。` };
  },
  async get_decisions({ session_id, srt_path }) {
    let srt;
    if (session_id) { const s = rvSessions[session_id]; if (!s) throw new Error(tm`找不到这个审阅会话:` + session_id); srt = s.srt; }
    else srt = guardPath(srt_path, tm`字幕`);
    const o = outPaths(srt);
    const has = { edited: existsSync(o.edited), decisions: existsSync(o.decisions) };
    let decisions = null;
    if (has.decisions) try { decisions = JSON.parse(readFileSync(o.decisions, "utf8")); } catch {}
    return { ok: true, srt_path: srt, edited_srt: has.edited ? o.edited : null, decisions_path: has.decisions ? o.decisions : null, decisions,
      说明: has.decisions ? tm`已取到确认结果。` : tm`还没有保存过确认结果(编辑器里点「保存」后才会出现)。` };
  },
  // Asked for twice at once: one update, the same answer for both.
  update_ytdlp: () => (updating ??= updateYtdlp().finally(() => { updating = null; })),
};
// Tools from private modules (modules.js): { name, run(args), describe(lang) }.
// read_playlist is here too: mcp.bundle.js need not be built again for it.
export const extraTools = [{
  name: "read_playlist",
  run: async ({ url }) => {
    if (!/^https?:\/\//i.test(String(url || ""))) throw new Error(tm`这不是网址:` + url);
    const r = await readPlaylist(String(url), defaultCookies(), serverLang());
    const seen = new Map([...jobs.values()].filter((j) => j.state === "done").map((j) => [String(j.url).match(/[?&]v=([\w-]{11})/)?.[1], j.id]));
    return { ok: true, title: r.title, more: r.more, videos: r.items.map((v) => ({ url: v.url, title: v.title, seconds: v.sec, unavailable: v.off || null, done_job_id: seen.get(v.id) || null })),
      说明: tm`共 ${r.items.length} 个视频,还没有开始转写。要转写的逐个交给 transcribe_url。` };
  },
  describe: (lang) => ({ title: localize("列出播放清单", lang, true),
    description: localize("列出 YouTube 播放清单或频道里的视频(标题、长度、是否已转写过),不下载。之后用 transcribe_url 逐个转写要的视频。", lang, true),
    input: { url: { type: "string", description: localize("播放清单或频道的网址", lang, true) } } }),
}];
// The tool descriptions are in the server's language, so a language change needs a new handler.
let mcp = { lang: "", handle: null };
export function mcpHandle(req) {
  const lang = serverLang();
  if (mcp.lang !== lang) mcp = { lang, handle: createMcpHandler({ version: "1.0.0", tools: mcpTools, extra: extraTools.map((x) => ({ name: x.name, run: x.run, ...x.describe(lang) })), tr: (s) => localize(s, lang, true) }) };
  return mcp.handle(req);
}
