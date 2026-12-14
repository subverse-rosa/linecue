// report-page.js — the Review page of a job: every place worth listening to, with the sound.
import { L } from "../i18n.js";
import { pageScript, pageShell } from "../webapp.js";
import { ESC_JS, esc } from "../ui.js";
import { MAX_T, T_CONTENT, T_FUNC, buildListen } from "../lowconf.js";
import { lintZh, withoutText } from "../subtitles.js";

// String.raw: no substitutions in here, so regex backslashes stay literal.
// (No backticks and no dollar-brace sequences: this text is also embedded in a server template literal.)
const CLIENT_BODY = String.raw`
const $ = (id) => document.getElementById(id);
const ID = document.body.dataset.id;
let deck = null, rows = [], tab = "all", curText, curFileName = "", stopAt = null;
let review = {}, hideDone = false, inputs = {}, touchedT = false;
const a = $("a");
const ML = "‹‹", MR = "››";

function clock(ms) {
  ms = Math.max(0, Math.round(ms));
  const s = (ms % 60000) / 1000;
  return Math.floor(ms / 3600000) + ":" + String(Math.floor(ms / 60000) % 60).padStart(2, "0") + ":" + s.toFixed(2).padStart(5, "0");
}
function tcv() { return +$("tc").value; }
function tfv() { return +$("tf").value; }
function q() { return "tc=" + tcv() + "&tf=" + tfv(); }

function allRows() { return deck ? buildListen(deck, tcv(), tfv()) : []; }
// The lists a finding belongs to, by the first letter of its key (lowconf.js); its type is a
// translated word, so it cannot tell them apart.
const IN = { words: "w", known: "kc", gaps: "g" }, inList = (t) => (x) => IN[t].includes(x.key[0]);
// What a list holds. The subtitle rules: what must be changed first, then by time.
function rowsOf(tab, all) {
  let r;
  if (tab === "all") r = all;
  else if (tab === "words") r = all.filter(inList(tab)).sort((x, y) => x.p - y.p || x.ms - y.ms);
  else if (IN[tab]) r = all.filter(inList(tab));
  else r = deck.lint.map(x => ({ key: "l|" + x.n + "|" + x.msg, ms: x.ms == null ? 0 : x.ms, type: x.sev, pl: x.pl, text: x.text,
    content: (x.n ? "#" + x.n + " " : "") + lintZh(x.msg), sug: "" })).sort((x, y) => ORDER.indexOf(x.type) - ORDER.indexOf(y.type) || x.ms - y.ms);
  return r;
}
const ORDER = ["ERR", "WARN", "INFO"], SEV = {ERR: "必须修改", WARN: "建议查看", INFO: "仅供参考"};
const TYPE_CLS = {"低把握实词":"t1","低把握虚词":"t2","常见错字":"t3","空隙":"t4","间隙过短":"t4","字幕规范":"t5","ERR":"t3","WARN":"t5","INFO":"t6"};

function chip(cls, html, go, title) { return '<button type="button" class="chip ' + cls + '" data-go="' + go + '"' + (title ? ' title="' + title + '"' : "") + '>' + html + '</button>'; }
// list: what the open list holds, done or not
function drawStatus(list) {
  const todo = list.filter(x => x.type !== "INFO"), done = todo.filter(x => review[x.key]).length;
  const pct = todo.length ? Math.round(100 * done / todo.length) : 100;
  let h = "";
  if (deck.hasCur) {
    h += chip("ok", "校对后的字幕 " + esc(inputs.curName || "已提供") + " · " + deck.curCount + " 条", "files", inputs.curSavedAt ? new Date(inputs.curSavedAt).toLocaleString() : "");
  } else {
    h += chip("dim", "+ 加上校对后的字幕", "files", "还没有的话,编号就是原始转写的编号");
  }
  if (deck.ledgerCount) h += chip("ok", "常见错字表 " + deck.ledgerCount + " 条" +
    (inputs.ledgerFrom ? "(" + ({job:"本任务",default:"默认",file:"程序文件夹"})[inputs.ledgerFrom] + ")" : ""), "files");
  if (deck.lintSummary.ERR) h += chip("bad", "必须修改 " + deck.lintSummary.ERR, "lint", "字幕规范");
  if ($("chips").innerHTML !== h) $("chips").innerHTML = h;
  $("pgt").textContent = todo.length ? "已处理 " + done + " / " + todo.length : "";
  $("pgt").parentNode.style.visibility = todo.length ? "" : "hidden";
  $("pgb").style.width = pct + "%";
}

function body(r) {
  if (r.ctx) {
    const c = r.ctx;
    const badge = r.p != null ? '<span class="pb" title="Whisper 置信度">' + r.p.toFixed(2) + '</span>' : "";
    const fix = c.fix ? ' <span class="fx">→ ' + esc(c.fix) + '</span>' : "";
    return '<div class="cx">…' + esc(c.pre) + '<mark>' + esc(c.x) + '</mark>' + esc(c.post) + '…' + fix + badge + '</div>' +
      '<div class="sg">' + esc(r.sug) + (c.cur ? ' · <span class="cu">' + esc(c.cur) + '</span>' : "") + '</div>';
  }
  if (r.text) return '<div class="cx">' + esc(r.text).replace(/\n/g, "<br>") + '</div><div class="sg">' + esc(withoutText(r.content, r.text)) + (r.sug ? " · " + esc(r.sug) : "") + '</div>';
  return esc(r.content) + (r.sug ? '<div class="sg">' + esc(r.sug) + '</div>' : "");
}
let sel = -1;
function select(i, scroll) {
  sel = Math.max(0, Math.min(rows.length - 1, i));
  document.querySelectorAll(".r.sel").forEach(e => e.classList.remove("sel"));
  const el = document.querySelector('.r[data-i="' + sel + '"]');
  if (el) { el.classList.add("sel"); if (scroll) el.scrollIntoView({ block: "center", behavior: "smooth" }); }
}
document.addEventListener("keydown", e => {
  if (e.target.closest("input,textarea,select") || e.ctrlKey || e.metaKey || e.altKey || !rows.length) return;
  const k = e.key.toLowerCase();
  if (k === "j" || k === "arrowdown") { select(sel + 1, true); e.preventDefault(); }
  else if (k === "k" || k === "arrowup") { select(sel - 1, true); e.preventDefault(); }
  else if (sel < 0) return;
  else if (k === " " || k === "enter") { playWindow(rows[sel].pl); e.preventDefault(); }
  else if (k === "p") playFrom(rows[sel].ms);
  else if (k === "d") { const i = sel; mark(rows[i].key, "done"); if (!hideDone) select(i + 1, true); }
  else if (k === "x") { const i = sel; mark(rows[i].key, "skip"); if (!hideDone) select(i + 1, true); }
});

function draw() {
  if (!deck) return;
  const all = allRows();
  const c = {
    all: all.length,
    words: all.filter(inList("words")).length,
    known: all.filter(inList("known")).length,
    gaps: all.filter(inList("gaps")).length,
    lint: deck.lintSummary.ERR + deck.lintSummary.WARN
  };
  document.querySelectorAll(".tab").forEach(b => {
    b.textContent = b.dataset.l + " " + c[b.dataset.t];
    b.classList.toggle("on", b.dataset.t === tab); b.classList.toggle("none", !c[b.dataset.t]);
    b.setAttribute("aria-pressed", b.dataset.t === tab);
  });
  document.querySelectorAll("[data-v]").forEach(b => b.textContent = (b.dataset.v === "tc" ? tcv() : tfv()).toFixed(2));
  $("mk").href = "/dl/" + ID + "?mark=1&" + q();
  $("pk").href = "/pack/" + ID + "?" + q();
  const list = rowsOf(tab, all);
  drawStatus(list);
  rows = hideDone ? list.filter(x => !review[x.key]) : list;
  const at = document.activeElement, back = at && at.closest("#list") && at.dataset.i != null ? "." + at.classList[0] + '[data-i="' + at.dataset.i + '"]' + (at.dataset.s ? '[data-s="' + at.dataset.s + '"]' : "") : "";
  $("list").className = "wrap" + (tab === "lint" ? " lint" : "");
  $("list").innerHTML = (tab === "lint" && !deck.hasCur && rows.length ? '<p class="say">这是原始转写,还没校对过,所以这些不算进总清单。</p>' : "") + (rows.length ? rows.map((r, i) => {
    const st = review[r.key] || "";
    return (tab === "lint" && (!i || rows[i - 1].type !== r.type) ? '<h2 class="' + TYPE_CLS[r.type] + '">' + SEV[r.type] + ' <span>' + deck.lintSummary[r.type] + '</span></h2>' : "") + '<div class="r ' + st + (i === sel ? " sel" : "") + '" data-i="' + i + '"><button class="pl" data-i="' + i + '" title="播放这一段(前后各多 1.5 秒)" aria-label="播放这一段">▶</button>' +
    '<button class="tcl" data-i="' + i + '" title="从这里开始连续播放">' + clock(r.ms) + '</button>' +
    '<span class="ty ' + (TYPE_CLS[r.type] || "") + '">' + esc(SEV[r.type] || r.type) + '</span>' +
    '<div class="ct">' + body(r) + '</div>' +
    '<div class="mk"><button class="m ok' + (st === "done" ? " on" : "") + '" data-i="' + i + '" data-s="done" title="已处理" aria-label="已处理" aria-pressed="' + (st === "done") + '">✓</button>' +
    '<button class="m sk' + (st === "skip" ? " on" : "") + '" data-i="' + i + '" data-s="skip" title="忽略(没问题)" aria-label="忽略(没问题)" aria-pressed="' + (st === "skip") + '">✕</button></div></div>';
  }).join("") : '<div class="empty">' + (list.length ? "这一类已全部处理 🎉" : tab === "known" && !deck.ledgerCount ? '还没有常见错字表。 <button type="button" class="btn sm" data-go="files">加一份</button>' : "这一类没有条目。") + '</div>');
  if (back) { const b = document.querySelector("#list " + back); if (b) b.focus({ preventScroll: true }); }
}

function playWindow(pl) {
  if (!a || !pl) return;
  a.currentTime = pl[0]; stopAt = pl[1]; a.play();
}
function playFrom(ms) {
  if (!a) return;
  a.currentTime = Math.max(0, ms / 1000 - 2); stopAt = null; a.play();
}
if (a) a.addEventListener("timeupdate", () => {
  if (stopAt != null && a.currentTime >= stopAt) { a.pause(); stopAt = null; }
});

async function mark(key, state) {
  const was = review[key];
  const next = was === state ? "" : state;
  if (next) review[key] = next; else delete review[key];
  draw();
  try {
    const r = await fetch("/api/review/" + ID, { method: "POST", headers: {"content-type":"application/json"},
      body: JSON.stringify({ key: key, state: next }) });
    if (!r.ok) throw (await r.json().catch(() => ({}))).error;
  } catch (e) {
    if (was) review[key] = was; else delete review[key];
    draw(); toast(typeof e === "string" ? e : "保存失败,请检查网络");
  }
}
let toastT;
function toast(m) { const t = $("toast"); t.textContent = m; t.style.display = "block"; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = "none", 2500); }

$("list").addEventListener("click", e => {
  const p = e.target.closest(".pl"), t = e.target.closest(".tcl"), m = e.target.closest(".m"), rr = e.target.closest(".r");
  if (rr) select(+rr.dataset.i, false);
  if (m) mark(rows[+m.dataset.i].key, m.dataset.s);
  else if (p) playWindow(rows[+p.dataset.i].pl);
  else if (t) playFrom(rows[+t.dataset.i].ms);
});
function open(name) {
  if (tab !== name) sel = -1;
  tab = name; draw();
  const b = document.querySelector(".tab.on"), row = b.parentNode;                    // on a phone the names do not all fit
  row.scrollLeft = b.offsetLeft - row.offsetLeft - (row.clientWidth - b.offsetWidth) / 2;
  if ($("list").getBoundingClientRect().top < 0) $("list").scrollIntoView();          // the new list from its start
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => open(b.dataset.t)));
document.addEventListener("click", e => {
  const b = e.target.closest("[data-go]");
  if (b && b.dataset.go === "lint") open("lint");
  else if (b) { $("files").open = true; $("files").scrollIntoView({ block: "center" }); }
});
$("hd").addEventListener("change", () => { hideDone = $("hd").checked; draw(); });
function onT() { touchedT = true; $("svt").style.display = ""; draw(); }
$("tc").addEventListener("input", onT);
$("tf").addEventListener("input", onT);
$("svt").addEventListener("click", async () => {
  await post({ tc: tcv(), tf: tfv() });
  $("svt").style.display = "none"; toast("已设为此任务的默认把握度");
});
document.addEventListener("click", e => document.querySelectorAll("details.more[open]").forEach(d => { if (!d.contains(e.target)) d.open = false; }));
document.addEventListener("keydown", e => { if (e.key === "Escape") document.querySelectorAll("details.more[open]").forEach(d => { d.open = false; d.firstElementChild.focus(); }); });

async function load(first) {
  const r = await fetch("/api/deck/" + ID);
  if (!r.ok) { $("list").innerHTML = '<div class="empty">无法载入数据。</div>'; return; }
  const j = await r.json();
  deck = j.deck; inputs = j.inputs || {}; review = j.review || {};
  if (!touchedT && j.defaults) { $("tc").value = j.defaults.tc; $("tf").value = j.defaults.tf; }
  if (!$("ledger").dataset.touched) $("ledger").value = inputs.ledger || "";
  $("nocur").style.display = deck.hasCur ? "" : "none";
  $("curname").textContent = deck.hasCur ? "现用:" + (inputs.curName || "已提供") + "(" + deck.curCount + " 条)" : "";
  draw();
}
$("ledger").addEventListener("input", () => { $("ledger").dataset.touched = "1"; });

$("curf").addEventListener("change", async e => {
  const f = e.target.files[0];
  if (!f) return;
  curText = await f.text(); curFileName = f.name;
  $("curname").textContent = f.name + "(待应用)";
});
async function post(body) {
  if ("cur" in body && body.base === undefined) body.base = inputs.curRev || "";      // the version this page knows
  const r = await fetch("/api/inputs/" + ID, { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify(body) });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    if (e.code === "saved_elsewhere" && confirm("校对后的字幕在别处存过新的一版(" + new Date(e.at).toLocaleString() + ")。还是要换掉吗?那一版会留备份。"))
      return post({ ...body, base: e.rev });
    toast(e.error || "保存失败"); return false;
  }
  return true;
}
$("apply").addEventListener("click", async () => {
  const body = { ledger: $("ledger").value, makeDefault: $("dflt").checked };
  if (curText !== undefined) { body.cur = curText; body.curName = curFileName; }
  if (await post(body)) { curText = undefined; $("ledger").dataset.touched = ""; $("curf").value = ""; toast("已应用"); }
  await load();
});
$("nocur").addEventListener("click", async () => { await post({ cur: null }); curText = undefined; $("curf").value = ""; await load(); });

$("stripf").addEventListener("change", async e => {
  const f = e.target.files[0];
  if (!f) return;
  const t = (await f.text()).split(ML).join("").split(MR).join("");
  let name = f.name.replace(/\.marked(\.srt)?$/i, "$1");
  if (name === f.name) name = f.name.replace(/(\.[^.]+)?$/, ".nomark$1");
  const url = URL.createObjectURL(new Blob([t], { type: "application/x-subrip" }));
  const l = document.createElement("a"); l.href = url; l.download = name; document.body.appendChild(l); l.click(); l.remove();
  $("stripmsg").textContent = "已清除标记,另存为 " + name;
  e.target.value = "";
});

// other computers may be marking at the same time
setInterval(async () => {
  if (document.hidden || !deck) return;
  try {
    const r = await fetch("/api/review/" + ID, { cache: "no-store" });
    if (!r.ok) return;
    const n = await r.json();
    if (JSON.stringify(n) !== JSON.stringify(review)) { review = n; draw(); }
  } catch (e) {}
}, 15000);
load();
`;

export function reportPage(job, hasAudio, lang = "zh") {
  const t = L(lang);
  return pageShell({ lang, title: `${job.title || job.id} — review`, attrs: `data-id="${esc(job.id)}"`, css: `
  .top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 20px 10px}
  .in{max-width:980px;margin:0 auto}
  h1{font-size:17px;margin:0;font-weight:600;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .t1row{display:flex;gap:12px;align-items:center}
  .sub{color:var(--dim);font-size:12px}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
  .chip{font:12px/1.5 var(--sans);border:1px solid var(--line);border-radius:12px;padding:2px 9px;color:var(--dim);background:transparent;cursor:pointer}
  .chip:hover{background:var(--hover)}
  .chip.ok{color:var(--ok);border-color:var(--ok)}.chip.bad{color:var(--err);border-color:var(--err)}
  .pg{display:flex;align-items:center;gap:10px;margin-top:8px;font-size:12px;color:var(--dim)}
  .pgbar{flex:1;height:5px;background:var(--field);border-radius:3px;overflow:hidden}
  .pgbar i{display:block;height:100%;width:0;background:var(--ok);transition:width .3s}
  .abar{margin-top:8px}
  audio{width:100%;height:34px;display:block}
  .noaud{margin-top:8px;font-size:12px;color:var(--warn)}
  .lists{display:flex;gap:14px;align-items:center;margin-top:8px}
  .opts{display:flex;gap:14px;align-items:center;margin-left:auto;font-size:13px;color:var(--dim);white-space:nowrap}
  .opts label.hd{display:flex;gap:5px;align-items:center;cursor:pointer}
  .menu.sure{width:270px;padding:12px;white-space:normal}
  #list{scroll-margin-top:190px}
  .sure label{display:grid;grid-template-columns:auto 1fr 34px;gap:10px;align-items:center;padding:6px 0;color:var(--fg)}
  .sure input{width:100%;accent-color:var(--acc)}
  .sure p{margin:0 0 6px}
  .dl{display:flex;gap:8px;align-items:center}
  .pri{background:var(--acc);color:var(--onacc);text-decoration:none;font-weight:600;border-radius:7px;padding:7px 14px;font-size:13px}
  details.more{position:relative}
  details.more>summary{list-style:none;cursor:pointer;border:1px solid var(--line);border-radius:7px;padding:6px 10px;color:var(--fg);font-size:13px}
  details.more>summary::-webkit-details-marker{display:none}
  .menu{position:absolute;right:0;top:34px;z-index:9;background:var(--card);border:1px solid var(--line);border-radius:8px;min-width:170px;padding:4px;box-shadow:0 6px 24px #0008}
  .menu a{display:block;padding:9px 12px;color:var(--fg);text-decoration:none;font-size:13px;border-radius:5px}
  .menu a:hover{background:var(--hover)}
  .tabs{display:flex;gap:6px;overflow-x:auto;min-width:0;scrollbar-width:none}
  .tab{background:transparent;border:1px solid var(--line);color:var(--dim);border-radius:18px;padding:5px 12px;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
  .tab.on{border-color:var(--acc);color:var(--acc);background:var(--sel)}
  .tab.none{opacity:.6}
  .secs{max-width:980px;margin:12px auto 0;padding:0 20px;display:flex;flex-wrap:wrap;gap:6px 22px;align-items:baseline}
  details.sec[open]{flex:1 0 100%}
  details.sec>summary{cursor:pointer;color:var(--acc);font-size:13px;font-weight:600}
  .box{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;margin-top:8px;font-size:13px;color:var(--dim)}
  .box textarea{width:100%;min-height:90px;background:var(--field);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:8px;font:13px/1.5 var(--mono)}
  .box button{background:var(--acc);color:var(--onacc);border:0;border-radius:6px;padding:8px 14px;font:600 13px/1 var(--sans);cursor:pointer;margin-top:8px}
  .box button.g{background:transparent;color:var(--dim);border:1px solid var(--line)}
  .file{position:relative;font-weight:500}
  .file input{position:absolute;inset:0;width:100%;opacity:0;cursor:pointer}
  .file:focus-within{outline:2px solid var(--acc);outline-offset:2px}
  .box .row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:6px}
  .wrap{max-width:980px;margin:0 auto;padding:4px 20px}
  .r{display:grid;grid-template-columns:34px 82px ${lang === "en" ? 132 : 84}px 1fr auto;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);align-items:start}
  .r.done .ct,.r.skip .ct{opacity:.45}
  .r.done .ct{text-decoration:line-through;text-decoration-color:var(--ok)}
  .pl{width:30px;height:30px;border-radius:50%;border:1px solid var(--line2);background:transparent;color:var(--fg);font-size:12px;cursor:pointer;padding:0}
  .pl:hover{background:var(--acc);border-color:var(--acc);color:var(--onacc)}
  .tcl{color:var(--acc);font:13px var(--mono);cursor:pointer;padding:4px 0 0;border:0;background:none;text-align:left}
  .tcl:hover{text-decoration:underline}
  .ty{font-size:11px;border:1px solid var(--line);border-radius:12px;padding:2px 8px;justify-self:start;margin-top:3px;color:var(--dim)}
  .ty.t1{color:var(--warn);border-color:var(--warn)}.ty.t2{color:#b59a56;border-color:#b59a56}
  .ty.t3{color:var(--err);border-color:var(--err)}.ty.t4{color:var(--acc);border-color:var(--acc)}
  .ty.t5{color:#c792ea;border-color:#c792ea}.ty.t6{color:var(--dim)}
  .ct{min-width:0;word-break:break-word;font-size:15px}
  .cx{font-size:16px;line-height:1.6}
  .cx mark{background:var(--marksoft);color:var(--mark);border-bottom:2px solid var(--warn);padding:0 2px;border-radius:3px}
  .r .t3 ~ .ct mark{background:var(--errsoft);color:var(--err);border-color:var(--err)}
  .pb{display:inline-block;margin-left:8px;font:11px/1 var(--mono);color:var(--dim);border:1px solid var(--line);border-radius:10px;padding:3px 6px;vertical-align:2px}
  .fx{color:var(--ok);font-weight:600}
  .cu{color:var(--dim)}
  .r.sel{background:var(--sel);box-shadow:inset 3px 0 0 var(--acc)}
  .r{padding-left:6px;padding-right:6px;border-radius:6px}
  .keys{color:var(--dim);font-size:12px;margin-left:auto}
  .keys kbd{font:11px var(--mono);border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 4px;color:var(--fg)}
  .head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:6px}
  .head .pg{margin-top:0;flex:1;min-width:220px;max-width:420px}
  .sg{font-size:12px;color:var(--dim);margin-top:2px}
  .mk{display:flex;gap:6px}
  .m{width:30px;height:30px;border-radius:7px;border:1px solid var(--line);background:transparent;color:var(--dim);cursor:pointer;font-size:14px;padding:0}
  .m.ok{border-color:var(--okline);color:var(--ok)} .m.ok:hover{background:var(--oksoft)}
  .m.ok.on{background:var(--ok);border-color:var(--ok);color:var(--onacc)}
  .m.sk.on{background:var(--dim);border-color:var(--dim);color:var(--onacc)}
  .wrap h2{font-size:14px;font-weight:600;margin:18px 6px 4px;color:var(--warn)} .wrap h2.t3{color:var(--err)} .wrap h2.t6{color:var(--dim)}
  .wrap h2::first-letter{text-transform:uppercase}
  .wrap h2 span{font-weight:400;color:var(--dim)}
  .say{color:var(--dim);font-size:13px;margin:12px 6px 0}
  .lint .r{grid-template-columns:34px 82px 1fr auto} .lint .ty{display:none}
  .empty{color:var(--dim);padding:30px 0;text-align:center}
  #toast{bottom:84px}
  @media (max-width:640px){
    .keys{display:none}
    .top{padding:0;border:0} .top,.in,.lists{display:contents}      /* so that only the names of the lists stay in view */
    .t1row,.head,.opts{margin:10px 14px 0} .t1row{flex-wrap:wrap}
    h1{flex:1 0 100%;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .chip{padding:8px 12px;border-radius:20px}
    .opts{justify-content:space-between} .opts label.hd{min-height:40px}
    .opts .menu{left:auto}
    .wrap,.secs{padding-left:14px;padding-right:14px}
    details.sec>summary{padding:10px 0}
    .box button,.box .g{min-height:44px} .box label{min-height:40px;display:inline-flex;align-items:center;gap:8px}
    details.more>summary{padding:11px 14px}
    .menu a{padding:13px 12px}
    .sure input{height:32px}
    #list{scroll-margin-top:60px}
    body{padding-bottom:96px}
    .abar{position:fixed;left:0;right:0;bottom:0;z-index:10;background:var(--card);border-top:1px solid var(--line);padding:8px 10px;margin:0}
    .tabs{position:sticky;top:0;z-index:6;background:var(--bg);padding:8px 14px;margin-top:4px;border-bottom:1px solid var(--line)}
    .tab{padding:9px 14px;border-radius:20px}
    .r{grid-template-columns:44px 1fr auto;gap:6px 10px}
    .r .pl{width:44px;height:44px;font-size:15px;grid-row:1 / span 2}
    .r .tcl{grid-column:2;padding:2px 0 14px;margin-bottom:-8px;min-height:40px;font-size:14px}
    .lint .r{grid-template-columns:44px 1fr auto}
    .r .ty{grid-column:3;grid-row:1;margin-top:0}
    .r .ct{grid-column:2 / -1}
    .r .mk{grid-column:2 / -1;gap:10px}
    .m{width:56px;height:44px;font-size:17px}
    .dl{width:100%}
    .pri{flex:1;text-align:center;padding:11px}
    #toast{bottom:110px}
  }
`, body: t`<div class="top"><div class="in">
  <div class="t1row">
    <h1 title="${esc([job.title || job.id, job.engine].filter(Boolean).join(" · "))}">${esc(job.title || job.id)}</h1>
    <div class="dl">
      <a class="pri" id="pk" href="#" download>↓ 下载包</a>
      <details class="more" id="more"><summary>更多 ▾</summary>
        <div class="menu">
          <a id="mk" href="#" download>标记版 .srt</a>
          <a href="/dl/${esc(job.id)}" download>干净版 .srt</a>
          <a href="/view/${esc(job.id)}" target="_blank">在浏览器中查看 .srt</a>
          <a href="/editor/${esc(job.id)}" target="_blank">在字幕编辑器中打开</a>
        </div></details>
    </div>
  </div>
  <div class="head">
    <div class="chips" id="chips" style="margin-top:0"><span class="sub">载入中…</span></div>
    <div class="pg"><span id="pgt"></span><div class="pgbar"><i id="pgb"></i></div></div>
  </div>
  <div class="abar">${hasAudio ? t`<audio id="a" controls preload="metadata" src="/audio/${esc(job.id)}"></audio>`
             : t`<div class="noaud">没有保留音频,无法在这里试听;请按时间码到原视频里听。</div>`}</div>
  <div class="lists">
    <div class="tabs" role="group" aria-label="清单">
      <button class="tab" data-t="all" data-l="总清单"></button>
      <button class="tab" data-t="words" data-l="低把握词"></button>
      <button class="tab" data-t="known" data-l="常见错字"></button>
      <button class="tab" data-t="gaps" data-l="空隙/间隔"></button>
      <button class="tab" data-t="lint" data-l="字幕规范"></button>
    </div>
    <div class="opts">
      <label class="hd"><input type="checkbox" id="hd"> 隐藏已处理</label>
      <details class="more"><summary>把握度 <span data-v="tc"></span> / <span data-v="tf"></span> ▾</summary>
        <div class="menu sure">
          <p>Whisper 的把握低于这里的词会列出来。</p>
          <label>实词 <input id="tc" type="range" min="0.1" max="${MAX_T}" step="0.05" value="${T_CONTENT}"> <b data-v="tc"></b></label>
          <label>虚词 <input id="tf" type="range" min="0.05" max="${MAX_T}" step="0.05" value="${T_FUNC}"> <b data-v="tf"></b></label>
          <button class="btn sm" id="svt" type="button" style="display:none">设为此任务默认</button>
        </div></details>
    </div>
  </div>
</div></div>
<div class="secs">
<details class="sec" id="files"><summary>补充文件:校对后的字幕 / 常见错字表</summary>
  <div class="box">
    <div><b>校对后的字幕(.srt)</b>:上传后,所有条目会按<b>开始时间</b>映射到当前编号和当前文字;映射不到的标「已变动」。
      <div class="row"><label class="btn file">选择 .srt…<input type="file" id="curf" accept=".srt,.txt"></label> <span id="curname"></span>
      <button class="g" id="nocur" type="button">移除校对后的字幕</button></div></div>
    <div style="margin-top:12px"><b id="ledgern">常见错字表</b>:每行 <code>错误=&gt;正确</code>,<code>#</code> 开头为注释。
      <textarea id="ledger" aria-labelledby="ledgern" placeholder="在见=>再见"></textarea>
      <div class="row"><label><input type="checkbox" id="dflt"> 同时设为所有任务的默认常见错字表</label></div></div>
    <button id="apply" type="button">应用</button>
    <div style="margin-top:6px">只保存到这个任务里,不会改动任何已有的字幕文件。</div>
  </div>
</details>
<details class="sec"><summary>清除标记</summary>
  <div class="box">选择带 ‹‹ ›› 标记的 .srt,一键去掉标记并另存(在你自己的浏览器里完成,不上传)。
    <div class="row"><label class="btn file">选择 .srt…<input type="file" id="stripf" accept=".srt,.txt"></label> <span id="stripmsg" role="status"></span></div></div>
</details>
<span class="keys" title="键盘快捷键"><kbd>J</kbd>/<kbd>K</kbd> 上下 · <kbd>空格</kbd> 播放 · <kbd>D</kbd> 已处理 · <kbd>X</kbd> 忽略</span>
</div>
<div class="wrap" id="list"></div>
<div id="toast" role="status"></div>
${script(lang)}` });
}
const script = pageScript("report", lintZh.toString() + "\n" + withoutText.toString() + "\n" + buildListen.toString() + "\n" + ESC_JS + "\n" + CLIENT_BODY);
