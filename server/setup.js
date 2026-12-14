// setup.js — /setup: gets what a new install is missing, with a progress bar, instead of
// "yt-srt.bat setup" in a console. Only on the PC that runs Linecue: it downloads programs to it.
//
// The downloading, and the checking of what was downloaded, is yt-srt.ps1's job: this starts
// `setup -Public -Progress -Force -Only <missing pieces>` and reads its "@@ {json}" lines. What counts as
// missing is what engine.js cannot find, so an engine from a private module counts as there.
//   GET  /api/setup       { running, ready, pieces: [{ key, name, have, state, got, size }], problem }
//   POST /api/setup       { model }          start; a model that is not there yet is added to the others
//   POST /api/setup/stop                     stop downloading
//   POST /api/setup/app                      put Linecue in the Start menu
import { existsSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { L, localize } from "../i18n.js";
import { pageScript, pageShell } from "../webapp.js";
import { esc } from "../ui.js";
import { Problem } from "../errors.js";
import { DATA, conf } from "./env.js";
import { YTDLP, depsCache, ffmpegDir, hasFf, modelDir, models, whisperCpuExe, whisperExe } from "./engine.js";
import { advice, card, usableCard } from "./hardware.js";
import { changed } from "./jobs.js";
import { lines, powershell } from "./script.js";
import { log } from "./log.js";

const MB = 1024 * 1024;
// What is offered here, in which order and which is recommended: advise() in hardware.js. small on a
// processor was measured at about 17 minutes for an hour of speech on a fast laptop; the others are said in words.
const MODELS = [
  { id: "large-v3", mb: 2952, name: "最准", gpu: "错字最少", cpu: "错字最少,但很慢:可能要录音长度的好几倍" },
  { id: "large-v3-turbo", mb: 1549, name: "兼顾", gpu: "几乎一样准,快好几倍", cpu: "准得多,但可能比录音本身还久" },
  { id: "small", mb: 465, name: "最快", gpu: "错字比较多", cpu: "一小时的录音大约要 20 到 40 分钟;错字比较多" },
  { id: "base", mb: 141, name: "给旧电脑", gpu: "", cpu: "最省时间和内存,但错字多得多" },
];
const modelFile = (id) => join(modelDir(), `ggml-${id}.bin`);
// yt-srt.ps1 puts models in the folder from config.json; a private module may have them elsewhere
const canAdd = () => modelDir() === conf.path("modelsDir");
// the one being fetched now, or that failed; else any will do
const haveModel = () => (run?.model && !run.stopped && (!run.done || run.failed) ? existsSync(modelFile(run.model)) : models().length > 0);
// key: the name yt-srt.ps1 has for it. mb: about what it downloads, until the real size is known.
function pieces() {
  const gpu = !!usableCard(), w = whisperExe();
  return [
    { key: "yt-dlp", name: "yt-dlp", what: "下载 YouTube 的声音", mb: 23, have: existsSync(YTDLP) },
    { key: "ffmpeg", name: "ffmpeg", what: "转换声音", mb: 171, have: hasFf(ffmpegDir()) },
    ...(gpu ? [{ key: "whisper GPU", name: "Whisper (GPU)", what: "用显卡转写", mb: 701, have: !!w?.gpu }] : []),
    { key: "whisper CPU", name: "Whisper (CPU)", what: gpu ? "显卡用不了时的后备" : "转写", mb: 9, have: !!whisperCpuExe() },
    { key: "model", name: "", what: "", mb: 0, have: haveModel() },
  ];
}
export const setupNeeded = () => !whisperExe() || !models().length || !existsSync(YTDLP) || !hasFf(ffmpegDir());

let run = null;        // { proc, model, steps: Map(key -> { state, size, part }), said: [], done, failed, stopped }
function state() {
  const list = pieces().map((p) => {
    const s = run?.steps.get(p.key);
    let got = 0;
    if (s?.part && s.state === "start") try { got = s.seen = statSync(s.part).size; } catch { got = s.seen ? s.size : 0; }   // not there: not begun, or checked and moved
    return { key: p.key, have: p.have, state: p.have ? "done" : s?.state || "", got, size: s?.size || 0 };
  });
  return { running: !!run && !run.done, ready: list.every((p) => p.have), pieces: list,
    problem: run?.done && run.failed && !run.stopped ? run.said.slice(-6).join("\n") || "?" : "" };
}

async function start(b) {
  if (run && !run.done) return;
  const missing = pieces().filter((p) => !p.have), model = MODELS.find((m) => m.id === b.model);
  if (model && canAdd() && !existsSync(modelFile(model.id)) && !missing.some((p) => p.key === "model")) missing.push({ key: "model", mb: 0 });
  const needModel = missing.some((p) => p.key === "model");
  if (needModel && !model) throw new Problem("bad_request");
  if (!missing.length) return;
  const mb = missing.reduce((n, p) => n + p.mb, 0) + (needModel ? model.mb : 0);
  try { const s = statfsSync(needModel && existsSync(modelDir()) ? modelDir() : DATA); if (s.bavail * s.bsize < mb * MB * 1.5 + 1024 * MB) throw new Problem("no_space"); }
  catch (e) { if (e instanceof Problem) throw e; }
  const me = run = { model: needModel ? model.id : "", steps: new Map(), said: [], done: false, failed: false, stopped: false };
  log.info("setup: getting " + missing.map((p) => p.key).join(", "));
  const p = me.proc = powershell(["setup", "-Public", "-Progress", "-Force", "-Only", missing.map((x) => x.key).join(","), ...(needModel ? ["-Model", model.id] : [])]);
  const hear = (l) => {
    if (!l.startsWith("@@ ")) { if (l.trim()) me.said.push(l.trim()); return; }
    try { const s = JSON.parse(l.slice(3)); if (s.step) me.steps.set(s.step, { ...me.steps.get(s.step), ...s }); } catch {}
  };
  Promise.all([lines(p.stdout, hear), lines(p.stderr, hear), p.exited]).then(([, , code]) => { me.failed = code !== 0; }, () => { me.failed = true; })
    .finally(() => {
      me.done = true;
      depsCache.clear(); changed();
      log[me.failed ? "warn" : "info"]("setup: " + (me.stopped ? "stopped" : me.failed ? "did not finish: " + me.said.slice(-3).join(" | ") : "done"));
    });
}
function stop() {
  if (!run || run.done) return;
  run.stopped = true;
  Bun.spawnSync(["taskkill", "/PID", String(run.proc.pid), "/T", "/F"]);      // with the download it started
}

async function addApp() {
  const p = powershell(["app"]), out = [];
  await Promise.all([lines(p.stdout, (l) => l.trim() && out.push(l.trim())), lines(p.stderr, (l) => l.trim() && out.push(l.trim()))]);
  if (await p.exited) { log.warn("could not add the Start menu icon: " + out.join(" | ")); throw new Problem("app_failed", {}); }
  log.info("added to the Start menu");
}

function page(lang, local) {
  const t = L(lang), nv = card(!run || run.done), gpu = !!usableCard(), list = pieces(), needModel = list.some((p) => p.key === "model" && !p.have);
  const can = advice(gpu), offer = can.offer.map((id) => MODELS.find((m) => m.id === id));
  const there = (m) => !needModel && existsSync(modelFile(m.id)), more = !needModel && canAdd() && offer.some((m) => !there(m));
  const pick = offer.find((m) => m.id === can.best && !there(m)) || offer.find((m) => !there(m));
  const tr = (s) => localize(s, lang, true);
  const rows = list.map((p) => `<li data-k="${esc(p.key)}" class="${p.have ? "ok" : ""}"><b class="i">${p.have ? "✓" : "○"}</b><span>${p.key === "model" ? t`模型` : esc(p.name)}<small>${p.key === "model" ? t`Whisper 的「耳朵」` : esc(tr(p.what))}</small></span>` +
    `<em data-mb="${p.mb}">${p.have ? t`有` : ""}</em><div class="bar" hidden><i></i></div></li>`).join("");
  const size = (mb) => (mb >= 1000 ? (mb / 1024).toFixed(1) + " GB" : mb + " MB");
  const radios = offer.map((m) => `<label class="m"><input type="radio" name="model" value="${m.id}" data-mb="${m.mb}"${m === pick ? " checked" : ""}${there(m) ? " disabled" : ""}><span><b>${esc(tr(m.name))}</b>${m.id === can.best ? t` <i>推荐</i>` : ""}<small>${esc(tr(gpu ? m.gpu : m.cpu))}${can.tight.includes(m.id) ? t` · <b class="w">这台电脑的内存可能不够</b>` : ""}</small></span><em title="${m.id}">${there(m) ? t`有` : size(m.mb)}</em></label>`).join("");
  const name = esc(nv?.name || "");
  const about = gpu ? t`会用这台电脑的显卡 <b>${name}</b>,转写很快。`
    : nv?.why === "driver" ? t`这台电脑的显卡 <b>${name}</b> 要先更新驱动才能用:到 nvidia.com 更新,再重新打开这一页。不更新也行,会用处理器转写,比较慢。`
    : nv ? t`这台电脑的显卡 <b>${name}</b> 太旧或内存太小,会用处理器转写,比较慢。`
    : t`会用处理器转写,比较慢。能加速的只有 NVIDIA 显卡,AMD 和 Intel 的暂时用不上。`;
  return pageShell({ lang, bar: "", title: t`安装 · Linecue`, css: `
  h1{font-size:22px;margin:0 0 4px} h2{font-size:15px;margin:20px 0 4px} .sub{color:var(--dim);font-size:13.5px;margin:0 0 12px}
  ul{list-style:none;margin:0;padding:0} li{display:grid;grid-template-columns:22px 1fr auto;gap:2px 8px;padding:9px 0;border-top:1px solid var(--line)} li:first-child{border-top:0}
  small{display:block;color:var(--dim);font-size:12.5px} em{font-style:normal;color:var(--dim);font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
  #ask h2,#done h2{margin-top:0} details{margin-top:16px} summary{cursor:pointer;color:var(--dim);font-size:13.5px} details ul{margin-top:6px}
  .i{color:var(--faint)} li.ok .i{color:var(--ok)} li.bad .i,li.bad em{color:var(--err)}
  .bar{grid-column:2/-1;height:6px;background:var(--field);border-radius:4px;overflow:hidden;margin-top:4px} .bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .6s linear}
  .m{display:grid;grid-template-columns:20px 1fr auto;gap:8px;align-items:start;padding:8px 10px;border:1px solid var(--line);border-radius:9px;margin-bottom:6px;cursor:pointer}
  .m:has(:checked){border-color:var(--acc);background:var(--accsoft)} .m i{font-style:normal;font-size:12px;color:var(--acc)} .m input{margin:4px 0 0}
  .m:has(:disabled){opacity:.6;cursor:default} .m .w{color:var(--warn);font-weight:400}
  select{font:inherit;color:var(--fg);background:var(--field);border:1px solid var(--line);border-radius:8px;padding:8px 10px;width:100%}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:18px} .big{padding:12px 20px;font-size:15px}
  #msg{color:var(--err);font-size:13.5px} #log{white-space:pre-wrap;font:12px/1.5 var(--mono);color:var(--dim);background:var(--field);border-radius:8px;padding:10px;margin:12px 0 0}
`, body: t`<div class="wrap"><h1>准备 Linecue</h1>
${local ? t`<p class="sub" id="intro">${needModel ? t`选一种转写方式,其余的会自动下载好。只需要做一次。` : t`下载还缺的东西。只需要做一次。`}</p>
<form class="card" id="f">
  <div id="ask">${needModel || more ? `<h2>${t`要多准,还是要多快`}</h2><p class="sub">${about}</p>${radios}` : ""}</div>
  <div id="done" hidden><h2>${t`都准备好了`}</h2><p class="sub">${t`在主页面贴上 YouTube 链接,或把影音文件拖进去,就能开始。`}</p></div>
  <details id="parts"><summary>${t`会下载什么`}</summary><ul>${rows}</ul><p class="sub">${t`都来自各自的官方网站,下载后会核对校验码。`}</p></details>
  <div class="row" id="todo"><button class="btn pri big" id="go"></button><a class="btn" href="/?later=1">以后再说</a></div>
  <div class="row" id="busy" hidden><button class="btn" type="button" id="stop">停止</button><span class="sub">可以关掉这一页,下载会继续。</span></div>
  <div class="row" id="ready" hidden><a class="btn pri big" href="/">开始使用</a><button class="btn" type="button" id="app">加到开始菜单</button>${more ? t`<button class="btn" type="button" id="more">再下载一个模型</button>` : ""}</div>
  <div id="msg" role="status"></div><pre id="log" hidden></pre></form>` : t`<div class="card">只能在运行 Linecue 的电脑上设定。</div>`}
</div>${local ? script_(lang) : ""}` });
}

// -> Response or null
export async function setupRoute(req, p, lang, local, body) {
  const json = (o) => Response.json(o, { headers: { "cache-control": "no-store" } });
  if (p === "/setup" && req.method === "GET") return new Response(page(lang, local), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (p !== "/api/setup" && !p.startsWith("/api/setup/")) return null;
  if (!local) throw new Problem("this_pc_only");
  if (p === "/api/setup" && req.method === "GET") return json(state());
  if (req.method !== "POST") return null;
  if (p === "/api/setup") { await start(await body()); return json(state()); }
  if (p === "/api/setup/stop") { stop(); return json({ ok: true }); }
  if (p === "/api/setup/app") { await addApp(); return json({ ok: true }); }
  return null;
}

const CLIENT = `(() => {
  const $ = (id) => document.getElementById(id), f = $("f");
  const post = (u, b) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b || {}) }).then((r) => r.json()).catch(() => ({ ok: false, error: "连不上服务器" }));
  const mb = (n) => n >= 1000 ? (n / 1024).toFixed(1) + " GB" : Math.round(n) + " MB";
  const picked = () => f.querySelector("[name=model]:checked");
  let was = null, timer = null, more = false;      // more: another model, though nothing is missing
  function cost() {                            // about how much there is to download
    let n = 0;
    for (const li of f.querySelectorAll("li:not(.ok)")) n += li.dataset.k === "model" ? +(picked() || { dataset: { mb: 0 } }).dataset.mb : +li.querySelector("em").dataset.mb;
    if (more && picked()) n += +picked().dataset.mb;
    $("go").textContent = (was && was.problem ? "再试一次" : "下载并准备好") + " (" + mb(n) + ")";
  }
  function show(s) {
    was = s;
    for (const p of s.pieces) {
      const li = [...f.querySelectorAll("li")].find((x) => x.dataset.k === p.key); if (!li) continue;
      const bad = p.state === "failed" && !s.running, going = s.running && p.state === "start", part = p.size ? Math.min(1, p.got / p.size) : 0;
      li.className = p.have ? "ok" : bad ? "bad" : "";
      li.querySelector(".i").textContent = p.have ? "✓" : bad ? "✗" : going ? "↓" : "○";
      const all = p.key === "model" ? +(picked() || { dataset: { mb: 0 } }).dataset.mb : +li.querySelector("em").dataset.mb;
      li.querySelector("em").textContent = p.have ? "有" : bad ? "没有成功" : going ? (p.size && p.got >= p.size ? "核对与解压中…" : mb(p.got / 1048576) + " / " + mb(p.size / 1048576)) : s.running ? "等待中" : mb(all);
      li.querySelector(".bar").hidden = !going; li.querySelector(".bar i").style.width = 100 * part + "%";
    }
    if (s.running || s.problem) $("parts").open = true;            // the progress, or what went wrong, is in there
    const all = s.ready && !more, model = s.pieces.find((p) => p.key === "model");
    $("intro").hidden = s.ready && !s.running;
    $("done").hidden = !all || s.running; $("parts").hidden = s.ready && !s.running;
    $("ask").hidden = s.running || (model.have && !more); $("todo").hidden = s.running || all; $("busy").hidden = !s.running; $("ready").hidden = !all || s.running;
    $("msg").textContent = s.problem ? "有些没有下载成功。再试一次会跳过已经好的。" : "";
    $("log").hidden = !s.problem; $("log").textContent = s.problem || "";
    cost();
    clearTimeout(timer); if (s.running) timer = setTimeout(look, 1000);
  }
  async function look() {
    const s = await fetch("/api/setup", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (s && s.pieces) show(s); else timer = setTimeout(look, 2000);
  }
  f.addEventListener("change", () => { if (was) show(was); });
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); $("go").disabled = true;
    const s = await post("/api/setup", { model: picked() ? picked().value : "" });
    $("go").disabled = false;
    if (s.running) more = false;
    if (s.pieces) show(s); else $("msg").textContent = s.error || "没有成功";
  });
  $("stop").addEventListener("click", async () => { await post("/api/setup/stop"); setTimeout(look, 600); });
  if ($("more")) $("more").addEventListener("click", () => { more = true; show(was); });
  $("app").addEventListener("click", async () => {
    $("app").disabled = true;
    const r = await post("/api/setup/app");
    $("app").disabled = false;
    if (r.ok) $("app").textContent = "✓ 已加到开始菜单"; else $("msg").textContent = r.error || "没有成功";
  });
  look();
})();`;
const script_ = pageScript("setup", CLIENT);
