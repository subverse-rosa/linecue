// home.js — the main page: the form for a new job, the review inbox and the job list.
import { L } from "../i18n.js";
import { pageScript, pageShell } from "../webapp.js";
import { ESC_JS, esc } from "../ui.js";
import { MEDIA_EXT } from "./uploads.js";
import { ENGINE, bestModel, cookieLabel, defaultCookies, dtwPreset, models, whisperExe } from "./engine.js";

export function homePage(lang) {
  const tp = L(lang);
  const ms = models();
  const w = whisperExe();
  const opts = ms.map((m) => {
    const sel = m === bestModel(ms) ? " selected" : "";
    return tp`<option value="${esc(m)}"${sel}>${esc(m.replace(/^ggml-|\.bin$/g, ""))}</option>`;
  }).join("");
  const cookieChoices = ENGINE.cookies.map((c) => [c.id, cookieLabel(c, lang)]);
  const cookieOpts = cookieChoices.map(([v, label]) =>
    tp`<option value="${v}"${v === defaultCookies() ? " selected" : ""}>${esc(label)}</option>`).join("");
  const bare = !w || !ms.length;                     // setup is not finished: the banner says so
  const engine = bare ? "" : (w.gpu ? tp`<span class="st ok">显卡加速</span>` : tp`<span class="st warn">没有用显卡(较慢)</span>`);

  return pageShell({ lang, bar: "jobs", title: "Linecue", css: `
  .wrap{max-width:840px;margin:0 auto;padding:28px 20px 0}
  a{color:var(--acc)}
  .hdr{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:18px;flex-wrap:wrap}
  .brand{display:flex;align-items:baseline;gap:10px}
  .brand h1{font-size:21px;margin:0;font-weight:700;letter-spacing:.2px}
  .brand span{color:var(--dim);font-size:13px}
  .status{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px}
  .st{border:1px solid var(--line);border-radius:20px;padding:3px 10px;color:var(--dim);white-space:nowrap}
  .st.ok{color:var(--ok);border-color:var(--okline)}.st.warn{color:var(--warn);border-color:var(--warnline)}.st.bad{color:var(--err);border-color:var(--errline)}
  .lnkbtn{background:none;border:0;color:var(--dim);font:inherit;font-size:12px;cursor:pointer;padding:3px 6px;margin:0}
  .lnkbtn:hover{color:var(--acc)}
  .card{padding:18px}
  input[type=text],select{width:100%;background:var(--field);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:10px 12px;font:inherit}
  input[type=text]:focus,select:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3px var(--accsoft)}
  .urlrow{display:flex;gap:10px}
  .urlrow input{font-size:16px;padding:12px 14px}
  .go{background:var(--acc);color:var(--onacc);border:0;border-radius:8px;padding:0 22px;font:700 15px/1 var(--sans);cursor:pointer;white-space:nowrap}
  .go:hover{background:var(--acchi)}.go:disabled{opacity:.5;cursor:default}
  .note{font-size:13px;margin-top:8px;display:none}
  .note.err{color:var(--err)}.note.info{color:var(--warn)}
  .drop{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;font-size:13px;color:var(--dim)}
  .drop .btn{margin:0;font-size:13px;color:var(--fg)}
  .drop input{position:absolute;opacity:0;width:1px;height:1px}
  .drop input:focus-visible + span{outline:2px solid var(--acc);outline-offset:6px;border-radius:4px}
  .up{display:grid;grid-template-columns:1fr auto auto;gap:4px 12px;align-items:center;margin-top:8px;padding:8px 10px;background:var(--field);border:1px solid var(--line);border-radius:8px;font-size:13.5px}
  .up b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .up em{font-style:normal;font-size:12.5px;color:var(--dim);font-variant-numeric:tabular-nums}
  .up.err em{color:var(--err);white-space:normal}
  .up .bar{grid-column:1/-1;margin:2px 0}
  .card.over{border-color:var(--acc);box-shadow:0 0 0 3px var(--accsoft)}
  .row{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
  .row>div{flex:1;min-width:160px}
  label{display:block;font-size:12px;color:var(--dim);margin-bottom:5px}
  .hint{font-size:12px;color:var(--faint);margin-top:8px;line-height:1.5}
  .chk{display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px;color:var(--dim)}
  .chk label{margin:0;font-size:13px}
  .dtwnote{font-size:12px;color:var(--warn)}
  .chk input:disabled + label{opacity:.45}
  details.adv{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
  details.adv>summary{cursor:pointer;color:var(--dim);font-size:13px}
  details.adv>summary:hover{color:var(--fg)}
  details.adv input[type=file]{width:100%;font-size:12px;color:var(--dim)}
  .listhead{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--dim);margin:6px 2px 10px}
  .listhead b{color:var(--fg);font-weight:600}
  .job{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:10px}
  .job.error{border-left:3px solid var(--err)}
  .job.running,.job.queued{border-left:3px solid var(--acc)}
  .jt{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
  .jt b{font-weight:600;word-break:break-word;font-size:15.5px;line-height:1.45}
  .jt b.untitled{color:var(--dim);font-weight:500}
  .tag{font-size:12px;padding:2px 10px;border-radius:20px;white-space:nowrap;font-weight:600}
  .tag.done{color:var(--ok);background:var(--oksoft)}
  .tag.error{color:var(--err);background:var(--errsoft)}
  .tag.running{color:var(--acc);background:var(--accsoft)}
  .tag.queued{color:var(--dim);background:var(--dimsoft)}
  .tag.cancelled{color:var(--warn);background:var(--warnsoft)}
  .meta{font-size:12.5px;color:var(--dim);margin-top:3px}
  .errbox{margin-top:10px;background:var(--errsoft);border:1px solid var(--errline);border-radius:8px;padding:9px 12px;font-size:13.5px;color:var(--err)}
  .dup{font-size:12px;color:var(--faint);margin-top:6px}
  .bar{height:6px;background:var(--field);border-radius:4px;overflow:hidden;margin-top:10px}
  .bar>i{display:block;height:100%;background:linear-gradient(90deg,var(--acc2),var(--acc));transition:width .4s ease}
  .phase{font-size:13px;color:var(--acc);margin-top:6px}
  pre{background:var(--field);border:1px solid var(--line);border-radius:8px;padding:10px;
    font:12px/1.45 var(--mono);max-height:220px;overflow:auto;margin:8px 0 0;white-space:pre-wrap;color:var(--dim)}
  .sumln{margin-top:10px;font-size:13px;color:var(--dim);display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center}
  .sumln a{color:inherit;text-decoration:none}
  .sumln a:hover{color:var(--fg)}
  .sumln .n{color:var(--warn);font-weight:700}
  .sumln .okc{color:var(--ok)}.sumln .wn{color:var(--warn)}
  .pgm{display:inline-flex;align-items:center;gap:6px}
  .pgm i{display:inline-block;width:60px;height:4px;background:var(--field);border-radius:3px;overflow:hidden}
  .pgm i b{display:block;height:100%;background:var(--ok)}
  .acts{margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .btn.ghost{background:transparent;border-color:transparent;color:var(--dim)}
  .btn.ghost:hover{color:var(--fg);background:var(--hover)}
  .btn.danger:hover{color:var(--err)}
  .mwrap{position:relative;display:inline-block}
  .menu{position:absolute;left:0;top:38px;z-index:9;background:var(--card2);border:1px solid var(--line);border-radius:10px;min-width:200px;padding:5px;box-shadow:0 10px 30px #000a}
  .menu a,.menu span{display:block;padding:9px 12px;border-radius:6px;font-size:13.5px;color:var(--fg);text-decoration:none;cursor:pointer}
  .menu a:hover,.menu span:hover{background:var(--hover)}
  .menu hr{border:0;border-top:1px solid var(--line);margin:4px 2px}
  .menu .red{color:var(--err)}
  .empty{color:var(--dim);font-size:14px;text-align:center;padding:30px 0}
  .banner{border-radius:10px;padding:10px 14px;margin-bottom:16px;font-size:13.5px;background:var(--sel);border:1px solid var(--acc);color:var(--acc)}
  .todo{display:flex;gap:10px 16px;align-items:center;justify-content:space-between;flex-wrap:wrap} .banner .todo a{color:var(--onacc);text-decoration:none}
  .empty .btn{margin-top:12px}
  .job .hint{color:var(--dim)}
  .fix{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px} .fix select{flex:1;min-width:180px;width:auto}
  .banner.warn{background:var(--warnbg);border-color:var(--warn);color:var(--warn)}
  .banner.bad{background:var(--errbg);border-color:var(--err);color:var(--err)}
  .banner a{color:inherit} .banner ul+div{margin-top:6px}
  .banner ul{margin:4px 0 0;padding-left:18px}
  #inbox{padding:12px 14px}
  .ibh{display:flex;gap:10px;align-items:baseline;margin-bottom:6px}
  .ibh b{font-size:15px;color:var(--hot)}.ibh span{font-size:12.5px;color:var(--dim)}
  .ib{display:grid;grid-template-columns:1fr auto auto;gap:4px 14px;align-items:center;padding:9px 0;border-top:1px solid var(--line);cursor:pointer}
  .ib:hover .fd{color:var(--fg)}
  .ib.done{opacity:.6}
  .ibt{min-width:0;display:flex;flex-direction:column}
  .ibt .fd{font-size:13.5px;color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ibt .sn{font-size:12px;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ibn{font-size:13px;color:var(--dim);white-space:nowrap}.ibn b{color:var(--hot);font-size:15px}
  .ibn .okc{color:var(--ok)}
  @media (max-width:640px){ .ib{grid-template-columns:1fr auto} .ibn{grid-column:1} }
  @media (max-width:640px){
    body{padding:0 0 40px} .wrap{padding:16px 12px 0}
    .card{padding:14px}
    .urlrow{flex-direction:column}
    .go{padding:14px}
    .row>div{min-width:100%}
    .job{padding:12px}
    .acts .btn{padding:10px 14px;font-size:14.5px}
    .acts .btn.pri{flex:1;justify-content:center}
    .menu{min-width:220px}
    .menu a,.menu span{padding:12px}
  }
`, body: tp`<div class="wrap">
<div class="hdr">
  <div class="brand"><h1>Linecue</h1><span>视频和录音 → 字幕</span></div>
  <div class="status">${engine}</div>
</div>
<div id="banner" class="banner" style="display:none"></div>

<div class="card" id="new">
  <div class="urlrow">
    <input type="text" id="url" placeholder="贴上 YouTube 链接…" autocomplete="off" spellcheck="false">
    <button class="go" id="go">开始转写</button>
  </div>
  <div class="drop"><label class="btn"><input type="file" id="pick" multiple accept="video/*,audio/*,${MEDIA_EXT.map((e) => "." + e).join()}"><span>选影音文件…</span></label><span>或把文件拖到这一页。文件会传到运行 Linecue 的电脑上转写。</span></div>
  <div id="ups"></div>
  <div class="note" id="note"></div>
  <div class="row">
    <div><label>模型</label><select id="model" data-dtw="${esc(JSON.stringify(Object.fromEntries(ms.map((m) => [m, dtwPreset(m)]))))}">${opts || tp`<option value="">安装后可选</option>`}</select></div>
    <div><label>语言</label><select id="lang">
      <option value="auto" selected>自动识别</option>
      <option value="zh">中文</option>
      <option value="en">英文</option>
      <option value="ms">马来文</option>
      <option value="ja">日文</option>
      <option value="ko">韩文</option>
    </select></div>
    <div><label>YouTube 登录来源</label><select id="cookies">${cookieOpts}</select></div>
  </div>
  <div class="hint">登录来源用来通过 YouTube 的“确认你不是机器人”检查。选一个已登录 YouTube 的来源,第一项是推荐。这三项会记在这台设备上。</div>
  <div class="chk"><input type="checkbox" id="dtw"><label for="dtw">精确的逐字时间(较慢;拆开长字幕、重新对时间时更准)</label><span class="dtwnote" id="dtwnote"></span></div>
  <div class="chk"><input type="checkbox" id="captions"><label for="captions">视频有官方字幕时直接用(秒出,不跑 Whisper,也没有复查数据)</label></div>
  <details class="adv"><summary>进阶:把握度 / 校对后的字幕 / 常见错字表(可不填)</summary>
    <div class="row">
      <div><label>实词:把握低于多少就列出(默认 0.50)</label><input type="text" id="tcin" inputmode="decimal" placeholder="0.50"></div>
      <div><label>虚词(的、了、是…):把握低于多少就列出(默认 0.20)</label><input type="text" id="tfin" inputmode="decimal" placeholder="0.20"></div>
    </div>
    <div class="row">
      <div><label>校对后的字幕 .srt(复查清单会用它的编号)</label><input type="file" id="curin" accept=".srt,.txt"></div>
      <div><label>常见错字表 .txt(每行 错误=&gt;正确)</label><input type="file" id="ledin" accept=".txt"></div>
    </div>
    <div class="hint">只会新增到这个任务的文件夹里,不改动任何已有字幕。转写完成后也可以在复查页再补。</div>
  </details>
</div>

<div id="inbox" class="card" style="display:none"></div>

<div id="list"><div class="empty">载入中…</div></div>

${script(lang)}
</div>` });
}

// The page's own script (plain text: no backticks, and a backslash is written twice).
const CLIENT = `const $ = (id) => document.getElementById(id);
const DTW_PRESETS = JSON.parse($("model").dataset.dtw);
${ESC_JS}
const store = { get(k){ try { return localStorage.getItem(k); } catch(e) { return null; } },
                set(k,v){ try { localStorage.setItem(k, v); } catch(e) {} } };
["model","lang","cookies"].forEach(k => {
  const v = store.get("ytsrt." + k), el = $(k);
  if (v && [...el.options].some(o => o.value === v)) el.value = v;
  el.addEventListener("change", () => store.set("ytsrt." + k, el.value));
});

// DTW: on by default for Chinese; unavailable for models without an alignment preset.
let dtwTouched = false;
function syncDtw(fromLang){
  const preset = DTW_PRESETS[$("model").value];
  const cb = $("dtw");
  if (!preset) { cb.checked = false; cb.disabled = true; $("dtwnote").textContent = $("model").value ? "这个模型不支持" : ""; return; }
  cb.disabled = false; $("dtwnote").textContent = "";
  if (fromLang || !dtwTouched) cb.checked = $("lang").value === "zh";
}
$("dtw").addEventListener("change", () => { dtwTouched = true; });
$("lang").addEventListener("change", () => { dtwTouched = false; syncDtw(true); });
$("model").addEventListener("change", () => syncDtw(false));
syncDtw(true);

function vid(u){ const m = /(?:v=|youtu\\.be\\/|shorts\\/|live\\/)([\\w-]{11})/.exec(u || ""); return m ? m[1] : null; }
function note(msg, cls){ const n = $("note"); if (!msg) { n.style.display = "none"; return; } n.className = "note " + cls; n.innerHTML = msg; n.style.display = "block"; }
function checkDup(){
  const v = vid($("url").value.trim());
  if (!v) { note(null); return; }
  const prev = lastJobs.find(j => vid(j.url) === v && (j.state === "done" || j.state === "running" || j.state === "queued"));
  if (!prev) { note(null); return; }
  note(prev.state === "done"
    ? "这个视频已经转写过:" + esc(prev.title || v) + (prev.report ? ' · <a href="/report/' + prev.id + '" target="_blank">打开复查</a>' : "") + "。再点一次会重新转写。"
    : "这个视频正在处理中。", "info");
}
$("url").addEventListener("input", checkDup);

$("go").onclick = async () => {
  const url = $("url").value.trim();
  if (ups.length && !url) { sendFiles(); return; }
  if (!url) { $("url").focus(); return; }
  if (!/^https?:\\/\\//i.test(url)) { note("这看起来不是链接,请贴完整的 YouTube 网址。", "err"); return; }
  $("go").disabled = true; $("go").textContent = "提交中…";
  try {
    const r = await post("/api/jobs", {url, cookies:$("cookies").value, captions:$("captions").checked, ...(await options())});
    if (r.ok) { $("url").value = ""; $("curin").value = ""; $("ledin").value = ""; note(null); if (ups.length) sendFiles(); }
    else note(esc(r.error || "无法开始这个任务"), "err");
  } finally { ready(); }
};
// the choices that go with a link and with a file
async function options(){
  const body = {model:$("model").value, lang:$("lang").value, dtw:$("dtw").checked && !$("dtw").disabled};
  const tc = $("tcin").value.trim(), tf = $("tfin").value.trim();
  if (tc) body.tc = tc;
  if (tf) body.tf = tf;
  const cf = $("curin").files[0], lf = $("ledin").files[0];
  if (cf) { body.cur = await cf.text(); body.curName = cf.name; }
  if (lf) body.ledger = await lf.text();
  return body;
}
// -> the answer, with its status; { lost: true } when there was none
async function post(path, body, raw){
  try {
    const r = await fetch(path, raw ? {method:"POST", body, headers:{"content-type":"application/octet-stream"}}
      : {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify(body || {})});
    const j = await r.json().catch(() => ({}));
    return {...j, ok: r.ok, status: r.status};
  } catch (e) { return {ok: false, lost: true, error: "连不上服务器"}; }
}
let unready = false;       // setup is not finished
function ready(){ $("go").disabled = sending || unready; $("go").textContent = sending ? "上传中…" : "开始转写"; }

// ---- files from this device: chosen, dropped or shared, then sent in parts (server/uploads.js)
let ups = [], sending = false, upNo = 0;       // { n, file, at, id, err, gone }
const MEDIA = new RegExp("[.](" + $("pick").accept.split(",").filter(x => x[0] === ".").map(x => x.slice(1)).join("|") + ")$", "i");
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const big = (n) => n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + " KB" : n < 1e9 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + " MB" : (n / 1e9).toFixed(2) + " GB";
function addFiles(files){
  const bad = [];
  for (const file of files) {
    if (!MEDIA.test(file.name) && !/^(audio|video)[/]/.test(file.type)) { bad.push(file.name); continue; }
    if (!ups.some(u => u.file.name === file.name && u.file.size === file.size)) ups.push({ n: ++upNo, file, at: 0 });
  }
  note(bad.length ? "这不是影音文件:" + esc(bad.join(", ")) : null, "err");
  drawUps();
}
function upText(u){
  if (u.err) return esc(u.err);
  if (!u.on) return big(u.file.size);
  return (u.slow ? "连接断了,正在重试… " : "") + big(u.at) + " / " + big(u.file.size);
}
function drawUps(){
  $("ups").innerHTML = ups.map(u => '<div class="up' + (u.err ? " err" : "") + '" data-n="' + u.n + '"><b title="' + esc(u.file.name) + '">' + esc(u.file.name) + '</b><em role="status">' + upText(u) + '</em>' +
    '<button class="btn ghost danger" data-do="noup" data-id="' + u.n + '" aria-label="不要这个文件">✕</button>' +
    (u.on ? '<div class="bar"><i style="width:' + (100 * u.at / u.file.size).toFixed(1) + '%"></i></div>' : "") + '</div>').join("");
}
// while sending only the numbers move, so the ✕ stays the same button
function moveUp(u){
  const row = $("ups").querySelector('[data-n="' + u.n + '"]');
  if (!row || !row.querySelector(".bar")) { drawUps(); return; }
  row.querySelector("em").textContent = upText(u);
  row.querySelector(".bar i").style.width = (100 * u.at / u.file.size).toFixed(1) + "%";
}
function noup(n){
  const u = ups.find(x => x.n === +n); if (!u) return;
  u.gone = true; ups = ups.filter(x => x !== u);
  if (u.id) post("/api/upload-drop/" + u.id);
  drawUps(); if (!ups.length) forgetShared();
}
async function sendFiles(){
  if (sending) return;
  if ($("curin").files[0] && ups.length > 1) { note("校对后的字幕只能配一个文件,请一次传一个。", "err"); return; }
  sending = true; ready(); note(null);
  let lock = null;
  try { lock = await navigator.wakeLock.request("screen"); } catch (e) {}      // a phone that sleeps stops sending
  try {
    const opts = await options();
    for (const u of [...ups]) {
      if (u.gone) continue;
      u.err = null; u.on = true; drawUps();
      const bad = await sendOne(u, opts);
      u.on = false;
      if (u.gone) continue;
      if (bad) u.err = bad; else ups = ups.filter(x => x !== u);
      drawUps();
    }
    if (!ups.length) { $("curin").value = ""; $("ledin").value = ""; forgetShared(); }
    else if (ups.some(u => u.err)) note("没传完的文件还在:再点「开始转写」会接着传。", "err");
  } finally { sending = false; ready(); if (lock) lock.release().catch(() => {}); }
}
// -> null when it became a job, else what went wrong
async function sendOne(u, opts){
  const f = u.file;
  const ask = async (go) => {                  // again after a lost connection or a restart, for about two minutes
    for (let n = 0; ; n++) {
      const r = await go();
      if (u.gone || !(r.lost || r.status >= 502 && r.status <= 504 || r.status === 429) || n >= 14) { u.slow = false; return r; }
      if (r.status !== 429) { u.slow = true; moveUp(u); }
      await wait(r.wait ? r.wait * 1000 : Math.min(10000, 500 * 2 ** n));
    }
  };
  const b = await ask(() => post("/api/uploads", {name: f.name, size: f.size, type: f.type, key: [f.name, f.size, f.lastModified].join("/")}));
  if (!b.ok) return b.error || "没有成功";
  u.id = b.id; u.at = b.at;
  if (u.gone) { post("/api/upload-drop/" + u.id); return null; }
  let stuck = 0;
  while (u.at < f.size) {
    const from = u.at, r = await ask(() => post("/api/upload/" + u.id + "?at=" + from, f.slice(from, from + b.part), true));
    if (u.gone) return null;
    if (r.ok || r.code === "upload_at") u.at = r.at;          // upload_at: it had more, or less, than we thought
    else return r.error || "没有成功";
    if (u.at > from) stuck = 0; else if (++stuck > 20) return "没有成功"; else await wait(300);
    moveUp(u);
  }
  const j = await post("/api/jobs", {...opts, upload: u.id});
  return j.ok ? null : j.error || "无法开始这个任务";
}
$("pick").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
let over = 0;
document.addEventListener("dragover", (e) => { if (hasFiles(e) && e.target.type !== "file") { e.preventDefault(); $("new").classList.add("over"); clearTimeout(over); over = setTimeout(() => $("new").classList.remove("over"), 300); } });
document.addEventListener("drop", (e) => { if (hasFiles(e) && e.target.type !== "file") { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
window.addEventListener("beforeunload", (e) => { if (sending) e.preventDefault(); });

// What a phone shared to Linecue (the service worker in webapp.js kept it) goes into the form; the
// person still presses Start. It is forgotten once it is sent or taken off the list.
const forgetShared = () => { if ("caches" in window) caches.delete("yt-srt-shared").catch(() => {}); };
async function takeShared(){
  const how = new URLSearchParams(location.search).get("share");
  if (how) {
    history.replaceState(null, "", "/");
    note(how === "failed" ? "收不下分享来的内容,可能文件太大。请在这里用「选影音文件」。" : "Linecue 刚准备好,请再分享一次。", "err");
  }
  if (!("caches" in window) || !(await caches.has("yt-srt-shared"))) return;
  const c = await caches.open("yt-srt-shared"), files = [];
  for (const k of await c.keys()) {
    const r = await c.match(k), b = await r.blob();
    if (r.headers.get("x-name")) files.push(new File([b], decodeURIComponent(r.headers.get("x-name")), { type: b.type, lastModified: +r.headers.get("x-date") }));
    else { const m = /https?:[/][/][^ \\n]+/.exec(await b.text()); if (m) { $("url").value = m[0]; checkDup(); } }
  }
  if (files.length) { $("url").value = ""; addFiles(files); } else forgetShared();
}
$("url").addEventListener("keydown", e => { if (e.key === "Enter") $("go").click(); });

async function act(kind, id){
  openMenu = null; paint();
  const r = await fetch("/api/" + kind + "/" + id, {method:"POST"}).catch(() => null);
  if (!r) return note("连不上服务器", "err");
  if (!r.ok) { const e = await r.json().catch(() => ({})); note(esc(e.error || "没有成功"), "err"); }
}
const cancel = (id) => act("cancel", id);
const retry  = (id) => act("retry", id);
function del(id){
  const j = lastJobs.find(x => x.id === id) || {};
  if (!confirm("删除这个任务和它的字幕文件?\\n\\n" + (j.title || j.url || j.file || id))) return;
  act("delete", id);
}
async function clearDone(){
  if (!confirm("清除所有已结束的任务(包括已完成的字幕和复查记录)?")) return;
  await fetch("/api/clear", {method:"POST"});
}

function dur(a,b){const s=Math.round(((b||Date.now())-a)/1000);
  return s<60?s+" 秒":Math.floor(s/60)+" 分 "+(s%60)+" 秒";}
function ago(t){
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "刚刚";
  if (s < 3600) return Math.floor(s/60) + " 分钟前";
  if (s < 86400) return Math.floor(s/3600) + " 小时前";
  if (s < 86400*7) return Math.floor(s/86400) + " 天前";
  const d = new Date(t); return (d.getMonth()+1) + "月" + d.getDate() + "日";
}
function engineShort(e){
  if (!e) return "";
  const gpu = /GPU/i.test(e) ? "GPU" : /caption/i.test(e) ? "" : "CPU";
  const m = /ggml-([^ ]+?)\\.bin/.exec(e);
  if (/caption/i.test(e)) return "YouTube 官方字幕";
  return (m ? m[1] : e) + (gpu ? " · " + gpu : "");
}
const STATE = { done:"完成", error:"失败", running:"处理中", queued:"排队中", cancelled:"已取消" };
const PHASE = { converting:"转换音频", downloading:"下载音频", transcribing:"转写中", captions:"抓取官方字幕" };

let openMenu = null, openLog = new Set();
function toggleMenu(id){ openMenu = openMenu === id ? null : id; paint(); }
function toggleLog(id){ openLog.has(id) ? openLog.delete(id) : openLog.add(id); paint(); }
// Buttons say what they do: data-do="retry" data-id="<job>". A click outside the open menu closes it.
// YouTube asked for a login: try again with the one chosen there, and go on using it
const logins = () => [...$("cookies").options].filter(o => o.value !== "none");
const picked = new Map();      // job -> the login chosen there
function relogin(id){
  const v = picked.get(id) || logins()[0].value;
  $("cookies").value = v; store.set("ytsrt.cookies", v);
  act("retry", id + "?login=" + encodeURIComponent(v));
}
function askLogin(j){
  if (!j.askLogin || !logins().length) return "";
  const at = picked.get(j.id) || logins()[0].value;
  return '<div class="fix"><select data-login="' + j.id + '" aria-label="YouTube 登录来源">' + logins().map(o => '<option value="' + esc(o.value) + '"' + (o.value === at ? " selected" : "") + '>' + esc(o.textContent) + '</option>').join("") +
    '</select><button class="btn pri" data-do="relogin" data-id="' + j.id + '">用这个登录重试</button></div>' +
    (at === "firefox" ? '<div class="hint">先在运行 Linecue 的电脑上打开 Firefox,登录 YouTube。没有 Firefox 就先装一个:Edge 和 Chrome 的登录,Windows 不让别的程序读。</div>' : "");
}
$("list").addEventListener("change", (e) => { if (e.target.dataset.login) { picked.set(e.target.dataset.login, e.target.value); paint(); } });
const DO = { retry, relogin, del, cancel, menu: toggleMenu, log: toggleLog, clear: clearDone, noup };
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]"), what = b && b.dataset.do, id = b && b.dataset.id;
  if (openMenu && what !== "menu" && !e.target.closest(".menu")) { openMenu = null; paint(); }
  if (b) DO[what](id);
});

function sumLine(j){
  const m = j.sum;
  if (j.state !== "done" || !m) return "";
  const pct = m.total ? Math.round(100 * m.done / m.total) : 0;
  const parts = ['<a href="/report/' + j.id + '" target="_blank"><span class="n">' + m.low + '</span> 低把握词 · ' +
    (m.ledgerCount ? m.known + ' 常见错字 · ' : "") + m.gaps + ' 空隙</a>'];
  if (m.total) parts.push('<span class="pgm" title="复查进度"><i><b style="width:' + pct + '%"></b></i>' + m.done + '/' + m.total + '</span>');
  parts.push(m.hasCur ? '<span class="okc">✓ 已对上校对后的字幕(' + m.curCount + ' 条)</span>' : '<span class="wn">还没有校对后的字幕</span>');
  return '<div class="sumln">' + parts.join("") + '</div>';
}

function menuFor(j){
  const id = j.id;
  if (openMenu !== id) return "";
  return '<div class="menu">' +
    (j.state === "done" ? '<a href="/dl/' + id + '" download>干净版 .srt</a>' +
      (j.report ? '<a href="/dl/' + id + '?mark=1" download>标记版 .srt</a>' : "") +
      '<a href="/view/' + id + '" target="_blank">在浏览器中查看</a>' +
      (j.url ? '<a href="' + esc(j.url) + '" target="_blank" rel="noopener">打开 YouTube 原视频</a>' : "") + '<hr>' +
      '<span data-do="retry" data-id="' + id + '">重新转写</span>' : "") +
    '<span class="red" data-do="del" data-id="' + id + '">删除</span></div>';
}
function moreBtn(j){
  return '<span class="mwrap"><button class="btn ghost" data-do="menu" data-id="' + j.id + '">更多 ▾</button>' + menuFor(j) + '</span>';
}

function actsFor(j){
  const id = j.id;
  if (j.state === "running" || j.state === "queued")
    return '<button class="btn" data-do="cancel" data-id="' + id + '">取消</button>' + logBtn(j);
  if (j.state === "done") {
    if (j.report)
      return '<a class="btn pri" href="/pack/' + id + '" download>↓ 下载包</a>' +
             '<a class="btn" href="/report/' + id + '" target="_blank">复查</a>' +
             '<a class="btn" href="/editor/' + id + '">编辑</a>' + moreBtn(j);
    return '<a class="btn pri" href="/dl/' + id + '" download>↓ 下载 .srt</a>' +
           '<a class="btn" href="/editor/' + id + '">编辑</a>' + moreBtn(j);
  }
  return '<button class="btn' + (j.askLogin ? "" : " pri") + '" data-do="retry" data-id="' + id + '">↻ 重试</button>' + logBtn(j) +
         '<button class="btn ghost danger" data-do="del" data-id="' + id + '">删除</button>';
}
function logBtn(j){
  if (!j.log || !j.log.length) return "";
  return '<button class="btn ghost" data-do="log" data-id="' + j.id + '">' + (openLog.has(j.id) ? "收起日志" : "查看日志") + '</button>';
}

function render(j, dups){
  const active = j.state === "running" || j.state === "queued";
  const v = vid(j.url);
  const title = j.title ? '<b>' + esc(j.title) + '</b>' : '<b class="untitled">视频 ' + esc(v || j.url || j.file) + '</b>';
  const bits = [];
  if (j.file) bits.push('<span title="' + esc(j.file) + '">本地文件</span>');
  if (j.engine) bits.push(esc(engineShort(j.engine)));
  if (j.state === "done" || j.state === "error" || j.state === "cancelled") bits.push(ago(j.finished || j.started));
  if (j.state === "done") bits.push("用时 " + dur(j.started, j.finished));
  if (active) bits.push('已用 <span data-since="' + j.started + '">' + dur(j.started) + '</span>');
  if (j.state === "queued" && j.queuePos > 0) bits.push("队列第 " + j.queuePos + " 位");
  const phase = j.state === "running" && j.phase
    ? '<div class="phase">' + (PHASE[j.phase] || esc(j.phase)) + (j.progress != null ? " " + Math.round(j.progress) + "%" : "…") + '</div>' : "";
  const bar = (j.state === "running" && j.progress != null)
    ? '<div class="bar"><i style="width:' + Math.max(2, Math.min(100, j.progress)) + '%"></i></div>' : "";
  const log = openLog.has(j.id) && j.log && j.log.length ? '<pre>' + esc(j.log.join("\\n")) + '</pre>' : "";
  return '<div class="job ' + esc(j.state) + '">' +
    '<div class="jt">' + title + '<span class="tag ' + esc(j.state) + '">' + (STATE[j.state] || esc(j.state)) + '</span></div>' +
    '<div class="meta">' + bits.filter(Boolean).join(" · ") + '</div>' +
    phase + bar +
    (j.error ? '<div class="errbox">' + esc(j.error === "interrupted by a server restart" ? "服务重启时被中断,点重试即可。" : j.error) + askLogin(j) + '</div>' : "") +
    (dups ? '<div class="dup">同一视频另有 ' + dups + ' 次较早的失败记录已收起</div>' : "") +
    sumLine(j) + log +
    '<div class="acts">' + actsFor(j) + '</div></div>';
}

function banner(msg, cls, html){
  const b = $("banner");
  if (!msg) { b.style.display = "none"; return; }
  b.className = "banner" + (cls ? " " + cls : "");
  if (html) b.innerHTML = msg; else b.textContent = msg;
  b.style.display = "";
}

let lastJobs = [], painted = "";
function paint(){
  const js = lastJobs;
  if (!js.length) { painted = ""; $("list").innerHTML = '<div class="empty">' + (unready ? "安装完成后,任务会列在这里。" : '还没有任务。贴上一个 YouTube 链接开始吧。') + '</div>'; return; }
  // Collapse older failures of a video that has a newer job.
  const seen = new Map(), shown = [], dupCount = new Map();
  for (const j of js) {
    const v = vid(j.url) || j.url || j.id;
    if (seen.has(v) && (j.state === "error" || j.state === "cancelled")) {
      const head = seen.get(v); dupCount.set(head, (dupCount.get(head) || 0) + 1); continue;
    }
    if (!seen.has(v)) seen.set(v, j.id);
    shown.push(j);
  }
  const ended = js.filter(j => j.state !== "running" && j.state !== "queued").length;
  const head = '<div class="listhead"><span><b>任务</b> · ' + js.length + '</span>' +
    (ended ? '<button class="lnkbtn" data-do="clear">清除已结束(' + ended + ')</button>' : "") + '</div>';
  const out = head + shown.map(j => render(j, dupCount.get(j.id) || 0)).join("");
  if (out !== painted) $("list").innerHTML = painted = out;      // unchanged: keep the user's text selection
}
// The job list and the server's condition arrive over the top bar's connection (webapp.js):
// first everything, then only the jobs that changed.
let byId = new Map();
ytsrtOn("jobs", (d) => {
  for (const j of d.jobs) byId.set(j.id, j);
  byId = new Map(d.order.filter(id => byId.has(id)).map(id => [id, byId.get(id)]));
  lastJobs = [...byId.values()];
  paint();
});
ytsrtOn("health", (health) => {
  const news = health.update ? "<div>有新版 Linecue " + esc(health.update) + ' · <a href="/settings#update">到设置页更新</a></div>' : "";
  if (unready && !health.setup) { location.reload(); return; }       // now there are models to choose from
  if (unready !== !!health.setup) { unready = !!health.setup; ready(); paint(); }
  if (unready)
    banner('<div class="todo"><span>还差一步:下载转写要用的东西,之后就能开始。</span><a class="btn pri" href="/setup">完成安装</a></div>' + news, null, true);
  else if (health.restartPending)
    banner("等待重启(" + (health.restartReason || "") + "),空闲时自动进行。", "warn");
  else if (health.problems && health.problems.length) {
    const bad = health.problems.some(x => x.sev === "bad");
    banner("⚠ 运行环境有问题:<ul>" + health.problems.map(x => "<li>" + esc(x.msg) + "</li>").join("") + "</ul>" + news, bad ? "bad" : "warn", true);
  }
  else if (news) banner(news, null, true);
  else banner(null);
});
// what changes by itself: the seconds of a running job, and "3 minutes ago"
setInterval(() => { if (!document.hidden) for (const e of document.querySelectorAll("[data-since]")) e.textContent = dur(+e.dataset.since); }, 1000);
setInterval(() => { if (!document.hidden) paint(); }, 60000);

async function loadInbox(){
  try {
    const r = await fetch("/api/inbox", {cache:"no-store"}); const j = await r.json();
    const box = $("inbox");
    if (!j.items || !j.items.length) { box.style.display = "none"; return; }
    const pend = j.items.filter(x => x.pending > 0).length;
    box.innerHTML = '<div class="ibh"><b>待审阅</b><span>' + pend + ' 份有待确认 · 共 ' + j.items.length + ' 份</span></div>' +
      j.items.map(x => '<div class="ib' + (x.pending ? "" : " done") + '" data-p="' + esc(x.path) + '">' +
        '<div class="ibt"><span class="fd">' + esc(x.folder) + '</span><span class="sn">' + esc(x.srt) + (x.srtExists ? "" : "(字幕不存在)") + '</span></div>' +
        '<div class="ibn">' + (x.pending ? '<b>' + x.pending + '</b> 待确认' : '<span class="okc">✓ 全部已确认</span>') + ' · 已确认 ' + x.decided + ' / ' + x.total + '</div>' +
        '<button class="btn' + (x.pending ? " pri" : "") + '">审阅</button></div>').join("");
    box.style.display = "";
  } catch (e) {}
}
$("inbox").addEventListener("click", async e => {
  const row = e.target.closest(".ib"); if (!row) return;
  const w = window.open("about:blank", "_blank");
  const r = await fetch("/api/inbox/open", {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({path: row.dataset.p})});
  const j = await r.json().catch(() => ({}));
  if (j.url) { if (w) w.location = j.url; else location.href = j.url; }
  else { if (w) w.close(); banner("打不开这份审阅:" + (j.error || ""), "bad"); }
});
takeShared().catch(() => {});
loadInbox(); setInterval(() => { if (!document.hidden) loadInbox(); }, 60000);
`;
const script = pageScript("home", CLIENT, { punct: true });
