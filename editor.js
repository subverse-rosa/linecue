// Linecue subtitle editor: drop a video/audio + .srt in the browser, watch the subtitles play,
// fix text and timing, export a new .srt (or save it back to a job as the current subtitle).
// The media file never leaves the browser: it is played from a local object URL.
import { T, parseSrt, textLang, lint, lintZh, withoutText } from "./subtitles.js";
import { L, localize, langSwitch } from "./i18n.js";
import { pageScript, pageShell } from "./webapp.js";
import { esc, ESC_JS } from "./ui.js";

const pyRound0 = (x) => { const f = Math.floor(x), d = x - f; return d === 0.5 ? (f % 2 === 0 ? f : f + 1) : Math.round(x); };
const W = (s) => { let n = 0; for (const c of s) n += /[A-Za-z0-9'\-.?: ]/.test(c) ? 0.5 : 1; return n; };
const REPLY = /^(是吗|是的?|对|对对+|很好|谢谢(您)?|好|是,?很好|是,?谢谢|是是+|不是|没有|不不+|没没+|真的吗|原来是这样子?)$/;

// The same subtitle rules the review page uses, shipped to the browser as source.
const SHARED = [
  "const pyRound0 = " + pyRound0.toString() + ";",
  "const W = " + W.toString() + ";",
  "const REPLY = " + REPLY.toString() + ";",
  T.toString(), parseSrt.toString(), textLang.toString(), lint.toString(), lintZh.toString(), withoutText.toString(),
].join("\n");

// Client code. Plain string (String.raw): no backticks and no dollar-brace inside.
const CLIENT = String.raw`
const $ = (id) => document.getElementById(id);
const JOB = document.body.dataset.job || "";
const RV = document.body.dataset.rv || "";
let RVDATA = null;
const SMALL = matchMedia("(max-width:860px)");      // one column, as on a phone (see the end of the css)
const media = $("media");
let subs = [];            // [{start,end,text}]
let srtName = "", sel = -1, editing = -1, dirty = false, follow = true;
let lintBy = new Map(), lowMarks = [], onlyIssues = false;
let hist = [], fut = [];
let base = "";            // which saved version this page started from (rev, from the server)

function clock(ms, short) {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, c = ms % 1000;
  const mm = String(m).padStart(2, "0"), ss = String(s).padStart(2, "0");
  return (h ? h + ":" : (short ? "" : "0:")) + mm + ":" + ss + "." + String(c).padStart(3, "0").slice(0, short ? 1 : 3);
}
function srtTime(ms) {
  ms = Math.max(0, Math.round(ms));
  const p = (n, w) => String(n).padStart(w, "0");
  return p(Math.floor(ms / 3600000), 2) + ":" + p(Math.floor(ms / 60000) % 60, 2) + ":" + p(Math.floor(ms / 1000) % 60, 2) + "," + p(ms % 1000, 3);
}
function toSrt() {
  return subs.map((e, i) => (i + 1) + "\n" + srtTime(e.start) + " --> " + srtTime(e.end) + "\n" + e.text.trim()).join("\n\n") + "\n";
}
let toastT;
function toast(m, bad) { const t = $("toast"); t.textContent = m; t.className = bad ? "bad" : ""; t.style.display = "block"; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = "none", 2600); }

// ---------- history ----------
function snap() { hist.push(JSON.stringify(subs)); if (hist.length > 200) hist.shift(); fut = []; }
function undo() { if (!hist.length) return; fut.push(JSON.stringify(subs)); subs = JSON.parse(hist.pop()); changed(true); toast("已撤销"); }
function redo() { if (!fut.length) return; hist.push(JSON.stringify(subs)); subs = JSON.parse(fut.pop()); changed(true); toast("已重做"); }

// ---------- loading ----------
function loadSrtText(text, name) {
  const p = parseSrt(text);
  if (!p.entries.length) { toast("这个文件里没有读到字幕", true); return false; }
  subs = p.entries.map(e => ({ start: e.start, end: e.end, text: e.lines.join("\n") }));
  srtName = name || "subtitles.srt"; hist = []; fut = []; sel = -1; dirty = false;
  $("srtname").textContent = srtName + " · " + subs.length + " 条" + (p.bad.length ? "(" + p.bad.length + " 段无法解析,已略过)" : "");
  changed(false, true); updateEmpty();   // quiet: loading is not an edit (no "unsaved", no draft)
  checkDraft();
  return true;
}
function loadMedia(src, name, isVideo) {
  media.src = src;
  $("medianame").textContent = name;
  document.body.classList.toggle("audioonly", !isVideo);
  updateEmpty();
}
async function takeFiles(files) {
  for (const f of files) {
    const n = f.name.toLowerCase();
    if (/\.(srt|txt)$/.test(n)) loadSrtText(await f.text(), f.name);
    else if (/\.json$/.test(n)) {
      let data = null;
      try { data = JSON.parse((await f.text()).replace(/^\uFEFF/, "")); } catch (e) { toast("读不了这个 JSON:" + f.name, true); continue; }
      if (data && (data.spec === "review-list/1" || Array.isArray(data.items)) && !/decisions/.test(data.spec || "")) initReview(data, f.name);
      else toast("这不是审阅清单(review.json):" + f.name, true);
    }
    else if (f.type.startsWith("video/") || f.type.startsWith("audio/") || /\.(mp4|mkv|webm|mov|m4v|mp3|m4a|wav|aac|ogg|opus|flac)$/.test(n)) {
      loadMedia(URL.createObjectURL(f), f.name, f.type.startsWith("video/") || /\.(mp4|mkv|webm|mov|m4v)$/.test(n));
    } else toast("不支持这个文件:" + f.name, true);
  }
}
function updateEmpty() {
  const hasMedia = !!media.getAttribute("src"), hasSubs = subs.length > 0;
  $("drop").style.display = hasMedia && hasSubs ? "none" : "";
  $("needmedia").style.display = hasMedia ? "none" : "";
  $("needsrt").style.display = hasSubs ? "none" : "";
  document.body.classList.toggle("ready", hasMedia || hasSubs); document.body.classList.toggle("nomedia", !hasMedia);
}
document.addEventListener("dragover", e => { e.preventDefault(); document.body.classList.add("dragging"); });
document.addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", e => { e.preventDefault(); document.body.classList.remove("dragging"); takeFiles([...e.dataTransfer.files]); });
$("pick").addEventListener("change", e => { takeFiles([...e.target.files]); e.target.value = ""; });
$("pick2").addEventListener("change", e => { takeFiles([...e.target.files]); e.target.value = ""; });

// ---------- drafts (survive a closed tab) ----------
function draftKey() { return "ytsrt.draft." + (JOB || srtName); }
function saveDraft() { try { localStorage.setItem(draftKey(), JSON.stringify({ at: Date.now(), name: srtName, subs, rv: rvState(), base })); } catch (e) {} }
function dropDraft() { try { localStorage.removeItem(draftKey()); } catch (e) {} }
function checkDraft() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(draftKey()) || "null"); } catch (e) {}
  const rvMarks = d && d.rv ? d.rv.filter(x => x.status || x.note).length : 0;
  if (!d || !d.subs || !d.subs.length || (JSON.stringify(d.subs) === JSON.stringify(subs) && !rvMarks)) return;
  const b = $("draft"), from = d.base === undefined ? "?" : d.base, newer = (JOB || RV) && base && from !== base;
  b.innerHTML = "发现 " + new Date(d.at).toLocaleString() + " 未保存的修改(" + d.subs.length + " 条" + (rvMarks ? ",审阅标记 " + rvMarks + " 条" : "") + ") " + (newer ? "这份字幕后来又在别处存过。 " : "") +
    '<button id="drY">恢复</button> <button id="drN" class="g">丢弃</button>';
  b.style.display = "";
  $("drY").onclick = () => { base = from; snap(); subs = d.subs; if (d.rv) { pendingRvDraft = d.rv; restoreRvDraft(); } changed(true); b.style.display = "none"; toast("已恢复草稿"); };
  $("drN").onclick = () => { dropDraft(); b.style.display = "none"; };
}


// ---------- review list (review-list/1 → review-decisions/1) ----------
let RVW = null;               // { file, data, items:[...] }
let rvOpen = true;
// Layout preferences (kept in this browser): review filter, priority, panel sizes and folds.
const LS = (k, v) => { try { if (v === undefined) return localStorage.getItem("ytsrt." + k); localStorage.setItem("ytsrt." + k, v); } catch (e) { return null; } };
let rvFilter = LS("rvf") || "all", rvPri = LS("rvp") || "", subOpen = LS("subopen") !== "0";
function rvActive() { return RVW && RVW.items.length; }
function normReview(data, file) {
  if (!data || !Array.isArray(data.items)) return null;
  const items = data.items.filter(it => it && it.id != null).map(it => ({
    id: String(it.id), start: +it.start || 0, end: +it.end || +it.start || 0, pad: it.pad == null ? 1.5 : +it.pad,
    hint: it.entry_hint, kind: it.kind || "choose", pri: it.priority, q: it.question || "", cur: it.current == null ? "" : String(it.current),
    cands: Array.isArray(it.candidates) ? it.candidates.map(c => typeof c === "string" ? { text: c, source: "" } : { text: c.text == null ? "" : String(c.text), source: c.source || "" }) : [],
    rec: it.recommend == null ? null : +it.recommend, note: it.note || "",
    ev: (Array.isArray(it.evidence) ? it.evidence : it.evidence ? [it.evidence] : []).map(x => typeof x === "string" ? { text: x, tone: "info" } : { text: String(x.text == null ? "" : x.text), tone: /^(ok|warn|bad|info)$/.test(x.tone) ? x.tone : "info" }).filter(x => x.text),
    status: "", choice: null, applied: null, myNote: "", entry: -1,
  }));
  items.sort((a, b) => a.start - b.start);
  return { file: file || "review.json", data, items };
}
// Which entry does an item point at? entry_hint first when that entry overlaps and contains the text;
// then any overlapping entry that contains it. (A neighbour with the same word inside the ±300 ms
// margin must not win over the hinted entry: a word right at the border once landed on the entry before.)
function findEntry(it) {
  const s = it.start * 1000, e = it.end * 1000;
  const ov = [];
  subs.forEach((x, i) => { if (x.end > s - 300 && x.start < e + 300) ov.push(i); });
  const look = it.applied != null ? it.applied : it.cur;
  const has = (i) => look !== "" && (subs[i].text.indexOf(look) >= 0 || subs[i].text.replace(/\n/g, "").indexOf(look) >= 0);
  const h = it.hint && subs[it.hint - 1] && ov.indexOf(it.hint - 1) >= 0 ? it.hint - 1 : null;
  let hit = h != null && has(h) ? h : ov.find(has);
  if (hit == null && h != null) hit = h;
  if (hit == null && ov.length) hit = ov[0];
  if (hit == null) {                       // nothing overlaps: nearest entry
    let best = -1, bd = Infinity;
    subs.forEach((x, i) => { const d = Math.min(Math.abs(x.start - s), Math.abs(x.end - e)); if (d < bd) { bd = d; best = i; } });
    hit = best;
  }
  return hit;
}
function mapReview() { if (!RVW) return; for (const it of RVW.items) it.entry = subs.length ? findEntry(it) : -1; }
function flagsFor(i) { return RVW ? RVW.items.filter(it => it.entry === i) : []; }
function pendingCount() { return RVW ? RVW.items.filter(it => it.kind !== "info" && !it.status).length : 0; }

// Replace the first occurrence of "from" in entry i (tolerating a line break inside it).
function replaceIn(i, from, to) {
  const t = subs[i].text;
  const k = t.indexOf(from);
  if (k >= 0) { subs[i].text = t.slice(0, k) + to + t.slice(k + from.length); return true; }
  if (from && from.indexOf("\n") < 0) {
    // the match may straddle a line break
    const flat = t.replace(/\n/g, ""), f = flat.indexOf(from);
    if (f < 0) return false;
    let n = -1, start = -1, end = -1;
    for (let j = 0; j < t.length; j++) { if (t[j] === "\n") continue; n++; if (n === f) start = j; if (n === f + from.length - 1) { end = j + 1; break; } }
    if (start < 0 || end < 0) return false;
    subs[i].text = t.slice(0, start) + to + t.slice(end);
    return true;
  }
  return false;
}
function tidy(s) { return s.replace(/^[，,\s]+|[，,\s]+$/g, "").replace(/\n{2,}/g, "\n").replace(/^\n|\n$/g, ""); }

function rvChoose(it, k) {
  const c = it.cands[k]; if (!c) return;
  const i = it.entry; if (i < 0 || !subs[i]) return toast("找不到这条对应的字幕", true);
  const from = it.applied != null ? it.applied : it.cur;
  if (from === c.text && it.applied != null) { it.choice = k; it.status = "done"; changed(); return; }
  snap();
  let ok = from === "" ? false : replaceIn(i, from, c.text);
  if (!ok) { hist.pop(); return toast("在 #" + (i + 1) + " 里找不到「" + from + "」,请直接改字", true); }
  if (c.text === "") subs[i].text = tidy(subs[i].text);
  it.applied = c.text; it.choice = k; it.status = "done";
  changed();
  toast(it.id + ":已换成「" + (c.text || "(删除)") + "」,Ctrl+Z 可撤销");
}
function rvMark(it, st) {
  if (st === "noted" && !it.myNote.trim()) { const el = document.querySelector('.mynote[data-n="' + RVW.items.indexOf(it) + '"]'); if (el) el.focus(); return toast("先在备注里写怎么改", true); }
  it.status = it.status === st ? (it.myNote.trim() ? "noted" : "") : st;
  if (st === "noted" && it.status === "") it.status = "noted";
  dirty = true; saveDraft(); renderReview(); renderList();
}
// A note on an undecided item counts as a decision (备注 = do what the note says); clearing it undoes that.
function rvNoteChanged(it) {
  const has = !!it.myNote.trim();
  if (has && !it.status) it.status = "noted"; else if (!has && it.status === "noted") it.status = "";
}
function rvGo(it, play) {
  if (it.entry >= 0) select(it.entry, { scroll: true });
  if (play) rvPlay(it); else seek(Math.max(0, (it.start - it.pad) * 1000));
  rvCurId = it.id; renderReview();
}
function rvPlay(it) {
  if (!media.getAttribute("src")) return toast("还没有影音", true);
  seek(Math.max(0, (it.start - it.pad) * 1000)); media.play(); stopAt = it.end + it.pad;
}
let rvCurId = null;
function rvStep(d) {
  if (!rvActive()) return;
  const list = RVW.items;
  let k = list.findIndex(x => x.id === rvCurId);
  if (k < 0) { const t = media.currentTime; k = d > 0 ? list.findIndex(x => x.start >= t) - 1 : list.findIndex(x => x.start >= t); if (k < -1) k = -1; }
  k = (k + d + list.length) % list.length;
  rvGo(list[k], false);
}
function slowToggle() {
  const r = media.playbackRate === 0.75 ? 1 : 0.75;
  media.playbackRate = r; $("rate").value = String(r); toast(r === 0.75 ? "慢放 0.75×" : "恢复 1×");
}

function rvDecisionText(it) {
  if (it.applied != null) return it.applied;
  const e = subs[it.entry];
  if (e && it.cur && e.text.replace(/\n/g, "").indexOf(it.cur) >= 0) return it.cur;
  return e ? e.text.replace(/\n/g, "") : null;
}
function buildDecisions() {
  const pad = (n) => String(n).padStart(2, "0"), d = new Date(), o = -d.getTimezoneOffset();
  const iso = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) +
    (o >= 0 ? "+" : "-") + pad(Math.floor(Math.abs(o) / 60)) + ":" + pad(Math.abs(o) % 60);
  const items = [];
  for (const it of (RVW ? RVW.items : [])) {
    if (it.status === "skipped") { const x = { id: it.id, status: "skipped" }; if (it.myNote) x.note = it.myNote; items.push(x); }
    else if (it.status === "noted") {
      const x = { id: it.id, status: "noted", note: it.myNote };
      if (it.kind !== "info") { const t = rvDecisionText(it); if (t != null && t !== it.cur) x.text = t; }
      items.push(x);
    }
    else if (it.status === "done") {
      const x = { id: it.id, status: "done" };
      if (it.kind !== "info") {
        x.choice = it.choice;
        x.text = rvDecisionText(it);
        if (it.choice == null && x.text != null) { const k = it.cands.findIndex(c => c.text === x.text); if (k >= 0) x.choice = k; }
      }
      if (it.myNote) x.note = it.myNote;
      else if (it.kind !== "info" && it.choice == null && it.applied == null && x.text !== it.cur) x.note = "在编辑器里直接改字;text 为该条全文";
      items.push(x);
    }
  }
  return { spec: "review-decisions/1", review: RVW ? RVW.file : null, srt_out: outName(), decided: iso, items };
}

function rvCounts() { const c = { all: 0, todo: 0, noted: 0, done: 0, skipped: 0 }; for (const it of RVW.items) { c.all++; if (it.kind === "info") continue; if (!it.status) c.todo++; else if (c[it.status] != null) c[it.status]++; } return c; }
// The current item always stays visible, so N / Shift+N never jump to a hidden card.
function rvShown(it) {
  if (it.id === rvCurId) return true;
  if (rvPri && String(it.pri) !== rvPri) return false;
  if (rvFilter === "all") return true;
  if (rvFilter === "todo") return it.kind !== "info" && !it.status;
  return it.status === rvFilter;
}
function renderRvHead() {
  const c = rvCounts(), n = pendingCount(), act = RVW.items.filter(x => x.kind !== "info").length, pct = act ? Math.round((act - n) / act * 100) : 100;
  $("rvhead").innerHTML = '<span class="ptl">⚑ 待确认</span> <b>' + n + '</b><span class="rvsub">采纳 ' + c.done + ' · 备注 ' + c.noted + ' · 跳过 ' + c.skipped + ' · 共 ' + RVW.items.length + ' 条 · ' + esc(RVW.file) + '</span>' +
    '<span class="rvtog">' + (rvOpen ? "收起 ▴" : "展开 ▾") + '</span>';
  const F = [["all", "全部", c.all], ["todo", "待确认", c.todo], ["noted", "备注", c.noted], ["done", "采纳", c.done], ["skipped", "跳过", c.skipped]];
  const pris = Array.from(new Set(RVW.items.map(x => x.pri).filter(x => x != null && x !== ""))).sort();
  $("rvbar").innerHTML = F.map(f => '<button class="chipf' + (rvFilter === f[0] ? " on" : "") + '" data-f="' + f[0] + '">' + f[1] + ' <span>' + f[2] + '</span></button>').join("") +
    (pris.length > 1 ? '<span class="sep"></span>' + pris.map(p => '<button class="chipf' + (rvPri === String(p) ? " on" : "") + '" data-p="' + esc(p) + '">P' + esc(p) + '</button>').join("") : "") +
    '<span class="prog" title="已处理 ' + (act - n) + ' / ' + act + '"><i><b style="width:' + pct + '%"></b></i>' + pct + '%</span>';
}
function kindZh(k) { return ({ choose: "选择", listen: "请听", confirm: "确认", info: "提示" })[k] || k; }
function renderReview() {
  const box = $("rvbox");
  document.body.classList.toggle("hasrv", !!rvActive());
  if (!rvActive()) { box.style.display = "none"; return; }
  box.style.display = "";
  document.body.classList.toggle("rvclosed", !rvOpen);
  renderRvHead();
  if (!rvOpen) { $("rvlist").innerHTML = ""; return; }
  $("rvlist").innerHTML = RVW.items.map((it, idx) => {
    if (!rvShown(it)) return "";
    const e = subs[it.entry];
    const cands = it.cands.map((c, k) =>
      '<button class="cand' + (it.choice === k ? " on" : "") + '" data-a="c" data-k="' + k + '" data-n="' + idx + '" title="' + esc(c.source) + '">' +
      (k < 9 ? '<kbd>' + (k + 1) + '</kbd>' : "") + (c.text === "" ? '<i>(删掉这段)</i>' : esc(c.text)) +
      (it.rec === k ? ' <span class="rec">★推荐</span>' : "") + '<span class="src">' + esc(c.source) + '</span></button>').join("");
    return '<div class="rv' + (it.id === rvCurId ? " cur" : "") + (it.status ? " " + it.status : "") + (it.kind === "info" ? " info" : "") + '" data-n="' + idx + '">' +
      '<div class="rvt"><b>' + esc(it.id) + '</b><span class="kd">' + kindZh(it.kind) + '</span>' + (it.pri ? '<span class="pr p' + it.pri + '">P' + it.pri + '</span>' : "") +
      '<a data-a="go" data-n="' + idx + '">' + clock(it.start * 1000, true) + (e ? ' · #' + (it.entry + 1) : ' · 找不到条目') + '</a>' +
      '<span class="st">' + (it.status === "done" ? "✓ 采纳" : it.status === "noted" ? "✎ 备注" : it.status === "skipped" ? "✕ 跳过" : "") + '</span></div>' +
      (it.ev.length ? '<div class="evs">' + it.ev.map(x => '<span class="evd ' + x.tone + '">' + esc(x.text) + '</span>').join("") + '</div>' : "") +
      '<div class="rvq">' + esc(it.q) + '</div>' +
      (it.cur !== "" ? '<div class="rvc">现有:<span>' + esc(it.applied != null ? it.applied || "(已删)" : it.cur) + '</span>' + (e ? '<span class="whole">' + esc(e.text.replace(/\n/g, " / ")) + '</span>' : "") + '</div>' : "") +
      (it.kind === "choose" && cands ? '<div class="cands">' + cands + '</div>' : "") +
      (it.kind === "listen" ? '<div class="rvq dim">听完直接在这条里改字点 ✓ 采纳;或写备注说怎么改</div>' : "") +
      (it.note ? '<div class="rvn">' + esc(it.note) + '</div>' : "") +
      '<div class="rva"><button class="btn sm" data-a="p" data-n="' + idx + '">▶ 播放区间</button>' +
      (it.kind !== "info" ? '<button class="btn sm ok' + (it.status === "done" ? " on" : "") + '" data-a="d" data-n="' + idx + '" title="照现在的字(或所选候选)定下">✓ 采纳</button>' +
      '<button class="btn sm nt' + (it.status === "noted" ? " on" : "") + '" data-a="m" data-n="' + idx + '" title="不照现在的字,按备注改(写了备注就自动算)">✎ 备注</button>' +
      '<button class="btn sm' + (it.status === "skipped" ? " on" : "") + '" data-a="s" data-n="' + idx + '" title="不改">✕ 跳过</button>' : "") +
      '<input class="mynote" aria-label="备注" data-n="' + idx + '" placeholder="' + (it.kind === "info" ? "备注(可不填)" : "备注:写了就算「备注」,按你写的改") + '" value="' + esc(it.myNote) + '"></div></div>';
  }).join("") || '<div class="none">这个筛选下没有项目</div>';
}
function initReview(data, file) {
  const r = normReview(data, file || (RVDATA && RVDATA.reviewName));
  if (!r) { if (data) toast("这个 review.json 里没有 items", true); return; }
  RVW = r; rvCurId = null;
  if (RVDATA && RVDATA.prior) for (const p of RVDATA.prior) {     // restore states from a previous editor save
    const it = RVW.items.find(x => x.id === p.id); if (!it) continue;
    it.status = p.status || ""; it.choice = p.choice == null ? null : p.choice; if (p.note) it.myNote = p.note;
    if (p.status === "done" && p.choice != null && it.cands[p.choice] && it.cands[p.choice].text !== it.cur) it.applied = it.cands[p.choice].text;
  }
  restoreRvDraft();
  mapReview(); renderReview(); renderList();
  if (!RVDATA && RVW.data.media_hint && !media.getAttribute("src")) $("needmedia").textContent = "还没有影音(review.json 建议:" + RVW.data.media_hint + ")";
  toast("载入审阅清单:" + RVW.items.length + " 条,待确认 " + pendingCount());
}
function rvState() { return RVW ? RVW.items.map(it => ({ id: it.id, status: it.status, choice: it.choice, applied: it.applied, note: it.myNote })) : null; }
let pendingRvDraft = null;
function restoreRvDraft() {
  const d = pendingRvDraft; pendingRvDraft = null;
  if (!d || !RVW) return;
  for (const p of d) { const it = RVW.items.find(x => x.id === p.id); if (it) { it.status = p.status || ""; it.choice = p.choice; it.applied = p.applied; it.myNote = p.note || ""; } }
}
$("rvhead").addEventListener("click", () => { rvOpen = !rvOpen; renderReview(); });
$("rvbar").addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.f) { rvFilter = b.dataset.f; LS("rvf", rvFilter); }
  if (b.dataset.p) { rvPri = rvPri === b.dataset.p ? "" : b.dataset.p; LS("rvp", rvPri); }
  renderReview();
});
function applySubOpen() { document.body.classList.toggle("subclosed", !subOpen); $("subtog").textContent = subOpen ? "收起 ▴" : "展开 ▾"; }
$("subhead").addEventListener("click", () => { subOpen = !subOpen; LS("subopen", subOpen ? "1" : "0"); applySubOpen(); });
applySubOpen();
// Drag the bar between 待确认 and 字幕全文 to share the height; double-click to reset.
(function () {
  const sp = $("split"), box = $("rvbox"), right = document.querySelector(".right");
  const saved = +LS("rvh"); if (saved > 0) document.body.style.setProperty("--rvh", saved + "px");
  let y0 = 0, h0 = 0, drag = false;
  sp.addEventListener("pointerdown", e => { drag = true; y0 = e.clientY; h0 = box.getBoundingClientRect().height; sp.setPointerCapture(e.pointerId); document.body.classList.add("resizing"); e.preventDefault(); });
  sp.addEventListener("pointermove", e => { if (!drag) return; const max = right.getBoundingClientRect().height - 110; document.body.style.setProperty("--rvh", Math.max(70, Math.min(max, h0 + e.clientY - y0)) + "px"); });
  sp.addEventListener("pointerup", () => { if (!drag) return; drag = false; document.body.classList.remove("resizing"); LS("rvh", String(Math.round(box.getBoundingClientRect().height))); });
  sp.addEventListener("dblclick", () => { document.body.style.removeProperty("--rvh"); LS("rvh", ""); });
})();
// Timing tools fold away (folded by default on review pages and phones, open in the plain editor).
const selKey = "selfold." + (RV ? "rv" : "ed");
let selFold = LS(selKey) == null ? !!RV || SMALL.matches : LS(selKey) === "1";
function applySelFold() { document.body.classList.toggle("selfold", selFold); $("seltog").textContent = selFold ? "调时间 / 拆分合并 ▸" : "收起调时间 ▴"; }
$("seltog").addEventListener("click", () => { selFold = !selFold; LS(selKey, selFold ? "1" : "0"); applySelFold(); });
applySelFold();
let showKeys = LS("keys") === "1";
function applyKeys() { document.body.classList.toggle("showkeys", showKeys); $("bkeys").classList.toggle("on", showKeys); }
$("bkeys").addEventListener("click", () => { showKeys = !showKeys; LS("keys", showKeys ? "1" : "0"); applyKeys(); });
applyKeys();
$("rvlist").addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); const card = e.target.closest(".rv");
  if (!card) return;
  const it = RVW.items[+card.dataset.n];
  if (!b) { if (!e.target.closest("input")) rvGo(it, false); return; }
  const a = b.dataset.a;
  rvCurId = it.id;
  if (a === "c") { if (it.entry >= 0) select(it.entry, { scroll: true }); rvChoose(it, +b.dataset.k); }
  else if (a === "go") rvGo(it, false);
  else if (a === "p") { if (it.entry >= 0) select(it.entry, { scroll: true }); rvPlay(it); renderReview(); }
  else if (a === "d") rvMark(it, "done");
  else if (a === "s") rvMark(it, "skipped");
  else if (a === "m") rvMark(it, "noted");
});
$("rvlist").addEventListener("input", e => { if (e.target.classList.contains("mynote")) { const it = RVW.items[+e.target.dataset.n]; const was = it.status; it.myNote = e.target.value; rvNoteChanged(it); dirty = true; saveDraft(); if (it.status !== was) rvRefreshCard(+e.target.dataset.n); } });
// Update one card's status without re-rendering the list (keeps the caret in the note box).
function rvRefreshCard(idx) {
  const it = RVW.items[idx], card = document.querySelector('.rv[data-n="' + idx + '"]'); if (!card) return renderReview();
  card.classList.remove("done", "noted", "skipped"); if (it.status) card.classList.add(it.status);
  const st = card.querySelector(".st"); if (st) st.textContent = it.status === "done" ? "✓ 采纳" : it.status === "noted" ? "✎ 备注" : it.status === "skipped" ? "✕ 跳过" : "";
  const nb = card.querySelector('[data-a="m"]'); if (nb) nb.classList.toggle("on", it.status === "noted");
  renderRvHead();
  renderList();
}

// ---------- lint ----------
let lintT, inZh = false;
function runLint() {
  const entries = subs.map((e, i) => ({ id: i + 1, start: e.start, end: e.end, lines: e.text.split("\n") }));
  const R = lint(entries, null, []);
  inZh = textLang(entries) === "zh";
  lintBy = new Map();
  let ne = 0, nw = 0;
  for (const r of R) {
    if (!r.n) continue;
    if (!lintBy.has(r.n - 1)) lintBy.set(r.n - 1, []);
    lintBy.get(r.n - 1).push(r);
    if (r.sev === "ERR") ne++; else if (r.sev === "WARN") nw++;
  }
  $("lintsum").innerHTML = '<span class="' + (ne ? "e" : "z") + '">必须修改 ' + ne + '</span> <span class="' + (nw ? "w" : "z") + '">建议查看 ' + nw + '</span>';
}
function lowIn(e) {
  if (!lowMarks.length) return [];
  return lowMarks.filter(m => m.ms >= e.start - 150 && m.ms < e.end + 150);
}

// ---------- rendering ----------
function rowHtml(e, i) {
  const L = lintBy.get(i) || [];
  const sev = L.some(r => r.sev === "ERR") ? "e" : L.some(r => r.sev === "WARN") ? "w" : "";
  const lw = lowIn(e);
  const dur = (e.end - e.start) / 1000;
  const badges = (sev ? '<span class="bd ' + sev + '" title="' + esc(L.filter(r => r.sev !== "INFO").map(r => lintZh(r.msg)).join("\n")) + '">' +
      (sev === "e" ? "必须修改" : "建议查看") + " " + L.filter(r => r.sev !== "INFO").length + '</span>' : "") +
    (lw.length ? '<span class="bd l" title="' + esc(lw.map(m => m.x + "  p=" + m.p.toFixed(2)).join("\n")) + '">低把握 ' + lw.length + '</span>' : "");
  let text = esc(e.text).replace(/\n/g, "<br>");
  for (const m of lw) if (m.x) text = text.split(esc(m.x)).join('<mark>' + esc(m.x) + '</mark>');
  const body = editing === i
    ? '<textarea id="ed" rows="2">' + esc(e.text) + '</textarea><div class="edh"><span class="mouse">Enter 换行 · Ctrl+Enter 或点外面保存 · Esc 取消</span><span class="touch">点外面就保存</span>' + (inZh ? " · 每行最多 26 字" : "") + '</div>'
    : '<div class="tx">' + (text || '<span class="emptytx">(空)</span>') + '</div>';
  const why = i === sel ? L.filter(r => r.sev !== "INFO").map(r => '<div>' + esc(withoutText(lintZh(r.msg), e.text)) + '</div>').join("") : "";
  const fl = flagsFor(i);
  const flag = fl.length ? '<span class="flag' + (fl.every(x => x.status || x.kind === "info") ? " ok" : "") + '" title="' + esc(fl.map(x => x.id + " " + x.q).join("\n")) + '">⚑ ' + esc(fl.map(x => x.id).join(" ")) + '</span>' : "";
  return '<div class="row' + (i === sel ? " sel" : "") + (sev ? " s" + sev : "") + (fl.length ? " flagged" : "") + '" data-i="' + i + '">' +
    '<div class="no">' + (i + 1) + flag + '</div>' +
    '<div class="tm"><span>' + clock(e.start, true) + '</span><span class="ar">→</span><span>' + clock(e.end, true) + '</span>' +
    '<span class="du' + (dur < 1.2 ? " short" : "") + '">' + dur.toFixed(1) + 's</span></div>' +
    '<div class="bdy">' + body + '<div class="bds">' + badges + '</div>' + (why ? '<div class="why">' + why + '</div>' : "") + '</div></div>';
}
function renderList() {
  const list = $("list");
  const idx = subs.map((_, i) => i).filter(i => !onlyIssues || (lintBy.get(i) || []).some(r => r.sev !== "INFO") || lowIn(subs[i]).length || flagsFor(i).length || i === sel);
  list.innerHTML = idx.map(i => rowHtml(subs[i], i)).join("") || '<div class="none">没有符合条件的条目</div>';
  $("subcount").textContent = subs.length ? subs.length + " 条" : "";
  if (editing >= 0) { const t = $("ed"); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); autoGrow(t); } }
  renderSel();
}
function renderSel() {
  const e = subs[sel];
  $("selbar").classList.toggle("off", !e); document.body.classList.toggle("hassel", !!e);
  if (!e) { $("selinfo").textContent = "点选一条字幕来调整时间"; return; }
  $("selinfo").textContent = "#" + (sel + 1);
  $("ss").textContent = clock(e.start); $("se").textContent = clock(e.end);
  $("sd").textContent = ((e.end - e.start) / 1000).toFixed(2) + " 秒";
}
function changed(structural, quiet) {
  if (!quiet) dirty = true;
  if (sel >= subs.length) sel = subs.length - 1;
  clearTimeout(lintT); runLint(); mapReview(); renderList(); renderReview(); drawOverlay(true); if (!quiet) saveDraft();
  $("savestate").textContent = quiet ? "" : "未保存";
}
function autoGrow(t) { t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; }

// ---------- overlay ----------
let lastCue = -2;
function cueAt(ms) {
  let lo = 0, hi = subs.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (subs[m].start <= ms) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans >= 0 && ms < subs[ans].end ? ans : -1;
}
function drawOverlay(force) {
  const ms = media.currentTime * 1000;
  const c = cueAt(ms);
  $("clock").textContent = clock(ms, SMALL.matches) + (media.duration ? " / " + clock(media.duration * 1000, SMALL.matches) : "");
  if (media.duration && !seeking) $("seek").value = Math.round(1000 * media.currentTime / media.duration);
  if (c === lastCue && !force) return;
  lastCue = c;
  $("cue").innerHTML = c >= 0 ? esc(subs[c].text).replace(/\n/g, "<br>") : "";
  $("cue").style.display = c >= 0 && subs[c].text.trim() ? "" : "none";
  document.querySelectorAll(".row.now").forEach(r => r.classList.remove("now"));
  if (c >= 0) {
    const r = document.querySelector('.row[data-i="' + c + '"]');
    if (r) { r.classList.add("now"); if (follow && !media.paused && editing < 0) r.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }
}
let seeking = false;
$("seek").addEventListener("input", () => { seeking = true; if (media.duration) seek($("seek").value / 1000 * media.duration * 1000); });
$("seek").addEventListener("change", () => { seeking = false; });
document.querySelector(".stage").addEventListener("click", () => $("pp").click());
function tick() { drawOverlay(false); if (!media.paused) requestAnimationFrame(tick); }
media.addEventListener("play", () => { $("pp").textContent = "❚❚"; requestAnimationFrame(tick); });
media.addEventListener("pause", () => { $("pp").textContent = "▶"; drawOverlay(true); });
media.addEventListener("seeked", () => drawOverlay(true));
media.addEventListener("loadedmetadata", () => drawOverlay(true));
media.addEventListener("error", () => { if (media.getAttribute("src")) toast("浏览器播放不了这个文件(格式不支持)。可试试转成 mp4/mp3。", true); });

// ---------- actions ----------
function seek(ms) { if (!media.getAttribute("src")) return; media.currentTime = Math.max(0, ms / 1000); drawOverlay(true); }
function select(i, opts) {
  if (i < 0 || i >= subs.length) return;
  if (editing >= 0 && editing !== i) commitEdit();
  sel = i; renderList();
  const r = document.querySelector('.row[data-i="' + i + '"]');
  if (r && opts && opts.scroll) r.scrollIntoView({ block: "center", behavior: "smooth" });
  if (opts && opts.seek) seek(subs[i].start);
}
function startEdit(i) { select(i); editing = i; renderList(); }
function commitEdit() {
  const t = $("ed"); const i = editing; editing = -1;
  if (t && subs[i] && t.value !== subs[i].text) {
    snap();
    subs[i].text = t.value.replace(/\r/g, "").split("\n").map(s => s.replace(/\s+$/, "")).join("\n").replace(/\n{2,}/g, "\n").trim();
    changed();
  } else renderList();
}
function cancelEdit() { editing = -1; renderList(); }
function nudge(which, d) {
  const e = subs[sel]; if (!e) return;
  snap();
  if (which === "s") e.start = Math.max(0, Math.min(e.end - 100, e.start + d));
  else e.end = Math.max(e.start + 100, e.end + d);
  changed();
}
function setHere(which) {
  const e = subs[sel]; if (!e || !media.getAttribute("src")) return;
  const ms = Math.round(media.currentTime * 1000);
  if (which === "s" && ms >= e.end) return toast("开始时间不能晚于结束", true);
  if (which === "e" && ms <= e.start) return toast("结束时间不能早于开始", true);
  snap(); if (which === "s") e.start = ms; else e.end = ms; changed();
}
function splitSel() {
  const e = subs[sel]; if (!e) return;
  const ms = Math.round(media.currentTime * 1000);
  const at = ms > e.start + 200 && ms < e.end - 200 ? ms : Math.round((e.start + e.end) / 2);
  const flat = e.text.replace(/\n/g, "");
  let cut;
  const t = $("ed");
  if (t && editing === sel && t.selectionStart > 0 && t.selectionStart < t.value.length) {
    const a = t.value.slice(0, t.selectionStart).replace(/\n/g, ""); cut = a.length;
  } else cut = Math.max(1, Math.round(flat.length * (at - e.start) / (e.end - e.start)));
  editing = -1; snap();
  const A = flat.slice(0, cut).replace(/[，,\s]+$/, ""), B = flat.slice(cut).replace(/^[，,\s]+/, "");
  subs.splice(sel, 1, { start: e.start, end: at, text: A }, { start: at, end: e.end, text: B });
  changed(); toast("已在 " + clock(at) + " 拆成两条,请检查断句");
}
function mergeNext() {
  const a = subs[sel], b = subs[sel + 1]; if (!a || !b) return;
  editing = -1; snap();
  const joint = /[A-Za-z0-9]$/.test(a.text) && /^[A-Za-z0-9]/.test(b.text) ? " " : "，";
  subs.splice(sel, 2, { start: a.start, end: b.end, text: (a.text + joint + b.text).replace(/\n/g, "") });
  changed(); toast("已与下一条合并");
}
function delSel() { if (!subs[sel]) return; editing = -1; snap(); subs.splice(sel, 1); changed(); }
function insertAfter() {
  const a = subs[sel], b = subs[sel + 1];
  const start = a ? a.end + 80 : Math.round(media.currentTime * 1000);
  const end = b ? Math.max(start + 300, b.start - 80) : start + 2000;
  if (b && end - start < 300) return toast("这两条之间没有空隙可插入", true);
  snap(); subs.splice(sel + 1, 0, { start, end, text: "" }); sel = sel + 1; editing = sel; changed();
}
function shiftAll() {
  const v = parseFloat($("offset").value);
  if (!isFinite(v) || !v) return toast("请输入要整体移动的秒数,例如 -0.5", true);
  const d = Math.round(v * 1000);
  if (subs.length && subs[0].start + d < 0) return toast("移动后第一条会早于 0 秒", true);
  snap(); for (const e of subs) { e.start += d; e.end += d; } changed();
  toast("全部字幕已" + (d > 0 ? "延后 " : "提前 ") + Math.abs(v) + " 秒");
}

// ---------- export / save ----------
function outName() { return srtName.replace(/(\.edited)?\.srt$/i, "") + ".edited.srt"; }
function download() {
  if (!subs.length) return;
  const url = URL.createObjectURL(new Blob(["﻿" + toSrt()], { type: "application/x-subrip" }));
  const a = document.createElement("a"); a.href = url; a.download = outName(); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  if (rvActive()) {
    const dn = srtName.replace(/(\.edited)?\.srt$/i, "") + ".review.decisions.json";
    const u2 = URL.createObjectURL(new Blob([JSON.stringify(buildDecisions(), null, 2)], { type: "application/json" }));
    setTimeout(() => { const b = document.createElement("a"); b.href = u2; b.download = dn; document.body.appendChild(b); b.click(); b.remove(); setTimeout(() => URL.revokeObjectURL(u2), 5000); }, 400);
  }
  if (!JOB) { dirty = false; dropDraft(); $("savestate").textContent = "已另存为 " + outName() + (rvActive() ? " + 确认结果文件" : ""); }
}
// the server's own words for what went wrong, when it answered at all
const why = async (r, or) => (r && (await r.json().catch(() => ({}))).error) || or;
// -> the answer, or null when it was not saved (the person has been told)
let saving = false;
async function send(path, body) {
  if (saving) return null;
  saving = true;
  const now = () => toSrt() + JSON.stringify(rvState()), sent = now();
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, base }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (j.code === "saved_elsewhere") { askClash(j); return null; }
    if (!r || !r.ok) { toast(j.error || "保存失败,请检查网络", true); return null; }
    base = j.rev || ""; $("clash").style.display = "none"; $("draft").style.display = "none";
    if (now() === sent) { dirty = false; dropDraft(); return j; }
    saveDraft(); toast("已保存。保存时你又改了,请再存一次");          // edited while it was being sent
    return null;
  } finally { saving = false; }
}
// Another page or device saved after this one was opened: nothing is written until the person chooses.
function askClash(j) {
  const b = $("clash"); $("toast").style.display = "none";      // an earlier "saved" must not stand next to this
  b.innerHTML = "<b>没有保存</b> · <span>别的页面或设备存过新的一版:</span> " + new Date(j.at).toLocaleString() + " " +
    '<button id="clT">看那一版</button> <button id="clM" class="g">存我的</button> <span class="why">两种都不会丢:看那一版时,你的修改留在这个浏览器里;存我的时,那一版会留备份。</span>';
  b.style.display = "";
  $("clT").onclick = () => {
    saveDraft();
    if (!localStorage.getItem(draftKey())) return toast("这个浏览器存不下你的修改,请先下载", true);
    dirty = false; location.reload();
  };
  $("clM").onclick = () => { base = j.rev; saveToJob(); };
}
async function saveReview() {
  if (!subs.length) return;
  if (!await send("/api/rv/" + RV, { srt: toSrt(), decisions: buildDecisions() })) return;
  $("savestate").textContent = "已保存 " + new Date().toLocaleTimeString() + " → " + RVDATA.outputs.edited;
  toast("已写回字幕所在文件夹:" + RVDATA.outputs.edited + " 和 " + RVDATA.outputs.decisions);
}
async function saveToJob() {
  if (RV) return saveReview();
  if (!JOB || !subs.length) return;
  const j = await send("/api/editor/" + JOB, { srt: toSrt(), name: outName() });
  if (!j) return;
  $("savestate").textContent = "已存回任务 " + new Date().toLocaleTimeString() + (j.backup ? "(上一版已备份)" : "");
  toast("已存为这个任务的校对后的字幕");
}
window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

// ---------- wiring ----------
$("list").addEventListener("click", e => {
  const r = e.target.closest(".row"); if (!r || e.target.closest("textarea")) return;
  const i = +r.dataset.i;
  if (i === sel && e.target.closest(".tx")) return startEdit(i);
  select(i, { seek: true });
});
$("list").addEventListener("dblclick", e => { const r = e.target.closest(".row"); if (r && !e.target.closest("textarea")) startEdit(+r.dataset.i); });
$("list").addEventListener("input", e => { if (e.target.id === "ed") autoGrow(e.target); });
$("list").addEventListener("focusout", e => { if (e.target.id === "ed") setTimeout(() => { if (editing >= 0 && document.activeElement.id !== "ed") commitEdit(); }, 0); });
$("list").addEventListener("keydown", e => {
  if (e.target.id !== "ed") return;
  if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
  else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEdit(); }
  e.stopPropagation();
});
$("pp").onclick = () => { if (!media.getAttribute("src")) return; media.paused ? media.play() : media.pause(); };
$("back2").onclick = () => seek(media.currentTime * 1000 - 2000);
$("fwd2").onclick = () => seek(media.currentTime * 1000 + 2000);
$("rate").onchange = () => { media.playbackRate = +$("rate").value; };
$("follow").onchange = () => { follow = $("follow").checked; };
$("issues").onchange = () => { onlyIssues = $("issues").checked; renderList(); };
$("bss").onclick = () => setHere("s"); $("bse").onclick = () => setHere("e");
$("sm").onclick = () => nudge("s", -100); $("sp").onclick = () => nudge("s", 100);
$("em").onclick = () => nudge("e", -100); $("ep").onclick = () => nudge("e", 100);
$("bsplit").onclick = splitSel; $("bmerge").onclick = mergeNext; $("bdel").onclick = delSel; $("bins").onclick = insertAfter;
$("bedit").onclick = () => { if (subs[sel]) startEdit(sel); };
$("bplay").onclick = () => { const e = subs[sel]; if (!e) return; seek(e.start); media.play(); stopAt = e.end / 1000; };
$("bundo").onclick = undo; $("bredo").onclick = redo;
$("bshift").onclick = shiftAll;
$("bdl").onclick = download;
if ($("bsave")) $("bsave").onclick = saveToJob;
let stopAt = null;
media.addEventListener("timeupdate", () => { if (stopAt != null && media.currentTime >= stopAt) { media.pause(); stopAt = null; } });

document.addEventListener("keydown", e => {
  if (e.target.closest("input,textarea,select")) return;
  const k = e.key, ctl = e.ctrlKey || e.metaKey;
  if (ctl && k.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (ctl && k.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
  if (ctl && k.toLowerCase() === "s") { e.preventDefault(); (JOB || RV) ? saveToJob() : download(); return; }
  if (ctl || e.altKey) return;
  if (k === " ") { e.preventDefault(); $("pp").click(); }
  else if (k === "ArrowLeft") { e.preventDefault(); seek(media.currentTime * 1000 - (e.shiftKey ? 500 : 2000)); }
  else if (k === "ArrowRight") { e.preventDefault(); seek(media.currentTime * 1000 + (e.shiftKey ? 500 : 2000)); }
  else if (k === "ArrowDown" || k === "j") { e.preventDefault(); select(Math.min(subs.length - 1, sel + 1), { scroll: true, seek: true }); }
  else if (k === "ArrowUp" || k === "k") { e.preventDefault(); select(Math.max(0, sel - 1), { scroll: true, seek: true }); }
  else if (k === "Enter" && sel >= 0) { e.preventDefault(); startEdit(sel); }
  else if (k === "[") setHere("s");
  else if (k === "]") setHere("e");
  else if (k === "r" && sel >= 0) $("bplay").click();
  else if (k === "s" || k === "S") slowToggle();
  else if (rvActive() && (k === "n" || k === "N")) { e.preventDefault(); rvStep(e.shiftKey ? -1 : 1); }
  else if (rvActive() && (k === "p" || k === "P")) { const it = RVW.items.find(x => x.id === rvCurId); if (it) rvPlay(it); }
  else if (rvActive() && /^[1-9]$/.test(k)) { const it = RVW.items.find(x => x.id === rvCurId); if (it && it.kind === "choose") rvChoose(it, +k - 1); }
});

// ---------- job mode ----------
async function bootReview() {
  const r = await fetch("/api/rv/" + RV).catch(() => null);
  if (!r || !r.ok) return toast(await why(r, "载入审阅会话失败"), true);
  RVDATA = await r.json();
  base = RVDATA.rev || "";
  if (RVDATA.hasMedia) loadMedia("/rv-media/" + RV, RVDATA.mediaName, RVDATA.isVideo);
  loadSrtText(RVDATA.edited || RVDATA.srt, RVDATA.srtName);
  $("srcnote").textContent = (RVDATA.edited ? "载入的是上次保存的 " + RVDATA.outputs.edited : "载入 " + RVDATA.srtName) +
    (RVDATA.reviewName ? " · 审阅清单 " + RVDATA.reviewName : "") + (RVDATA.hasMedia ? "" : " · 没找到影音,可把视频拖进来");
  if (RVDATA.review) initReview(RVDATA.review, RVDATA.reviewName);
}
async function boot() {
  updateEmpty(); renderSel();
  if (RV) return bootReview();
  if (!JOB) return;
  const r = await fetch("/api/editor/" + JOB).catch(() => null);
  if (!r || !r.ok) return toast(await why(r, "载入任务失败"), true);
  const j = await r.json();
  lowMarks = j.low || []; base = j.rev || "";
  if (j.hasAudio) loadMedia("/audio/" + JOB, "任务音频(可拖入原视频换成画面)", false);
  if (j.srt) loadSrtText(j.srt, j.srtName);
  $("srcnote").textContent = j.srtFrom === "cur" ? "载入的是这个任务的校对后的字幕" : "载入的是原始转写字幕(还没有校对过)";
}
boot();
`;

export function reviewPage(sid, s, lang = "zh") {
  const name = String(s.srt || "").split(/[\\/]/).pop();
  return editorPage(null, { rv: sid, title: localize("审阅 ·", lang) + " " + name, lang });
}

// opt.standalone: a single self-contained HTML file (scripts/build-standalone-editor.mjs) with no
// link back to the server; it already works without one: open/drop files in, download files out.
// opt.lang: "zh" (default) or "en". opt.otherLang: for the standalone file, the file name of the
// other language's copy (its switch is a plain link instead of the cookie switch).
export function editorPage(job, opt = {}) {
  const lang = opt.lang === "en" ? "en" : "zh";
  const t = L(lang);
  const id = job ? job.id : "";
  const rv = opt.rv || "";
  const title = opt.title || (job ? (job.title || job.id) : localize("字幕编辑器", lang));
  const sw = opt.standalone
    ? (opt.otherLang ? `<a class="lang" href="${esc(opt.otherLang)}">${lang === "en" ? "中文" : "EN"}</a>` : "")
    : "";   // the shared top bar has the switch
  return pageShell({ lang, title: job || opt.title ? t`${title} — 字幕编辑` : title + " · Linecue", standalone: !!opt.standalone, bar: job || rv ? "" : "editor",
    attrs: `data-job="${esc(id)}" data-rv="${esc(rv)}"`, css: t`
  html,body{height:100%}
  body{font-size:14.5px;line-height:1.5;padding:0;display:flex;flex-direction:column}
  button{font:inherit}
  .top{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap}
  .top a.back{color:var(--dim);text-decoration:none;font-size:13px}.top a.back:hover{color:var(--acc)}
  .top a.lang{color:var(--dim);text-decoration:none;font-size:12px;border:1px solid var(--line);border-radius:6px;padding:3px 7px}.top a.lang:hover{color:var(--acc);border-color:var(--acc)}
  .top h1{font-size:15px;margin:0;font-weight:600;flex:1;min-width:160px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .top .files{font-size:12px;color:var(--dim);display:flex;gap:12px;flex-wrap:wrap}
  .btn{padding:6px 12px;font-size:13px;line-height:1.5}
  label.pick{cursor:pointer}
  label.pick input{display:none}
  #savestate{font-size:12px;color:var(--dim)}
  .main{flex:1;display:grid;grid-template-columns:minmax(0,1.35fr) minmax(360px,1fr);min-height:0}
  .left{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--line)}
  .stage{position:relative;background:#000;flex:1;min-height:200px;display:flex;align-items:center;justify-content:center;overflow:hidden}
  .stage video{width:100%;height:100%;object-fit:contain;display:block}
  body.audioonly .stage video{opacity:0}
  body.audioonly .stage::before{content:"♪ 仅音频";position:absolute;top:14px;left:16px;color:#ffffff44;font-size:13px}
  #cue{position:absolute;left:50%;bottom:7%;transform:translateX(-50%);max-width:90%;text-align:center;
    font-size:clamp(18px,2.6vw,30px);line-height:1.35;color:#fff;background:#000000a8;padding:6px 14px;border-radius:6px;
    text-shadow:0 1px 2px #000;pointer-events:none;white-space:nowrap}
  body.audioonly #cue{bottom:42%}
  .ctrl{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--line);flex-wrap:wrap;background:var(--card)}
  #pp{width:40px;height:34px}
  #clock{font:13px var(--mono);color:var(--dim);min-width:150px}
  .seekbar{flex:1;min-width:120px;accent-color:var(--acc)}
  .ctrl select{background:var(--field);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px}
  .selbar{padding:10px 12px;border-top:1px solid var(--line2);display:flex;flex-direction:column;gap:8px;background:var(--card)}
  .selbar.off .grp{opacity:.35;pointer-events:none}
  .selbar .hd{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--dim)}
  .selbar .hd b{color:var(--fg)}
  .grp{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
  .tbox{display:inline-flex;align-items:center;gap:4px;background:var(--field);border:1px solid var(--line);border-radius:8px;padding:3px 4px}
  .tbox span.l{font-size:12px;color:var(--dim);padding:0 4px}
  .tbox code{font:13px var(--mono);min-width:92px;text-align:center}
  .tbox .btn{padding:3px 8px}
  .shift{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dim)}
  .shift input{width:70px;background:var(--field);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 6px;font:inherit}
  .right{display:flex;flex-direction:column;min-height:0;background:var(--bar);padding:8px}
  .pnl{border:1px solid var(--line2);border-radius:10px;background:var(--card);display:flex;flex-direction:column;min-height:0;overflow:hidden}
  .phd{display:flex;align-items:baseline;gap:10px;padding:8px 12px;background:var(--head);border-bottom:1px solid var(--line2);font-size:13.5px;cursor:pointer;user-select:none}
  .ptl{font-weight:700;color:var(--fg)}
  .ptog{margin-left:auto;color:var(--dim);font-size:12px}
  #subcount{color:var(--dim);font-size:12px}
  #subpanel{flex:1 1 0}
  body.subclosed #subpanel{flex:0 0 auto}
  body.subclosed #subpanel .lhead,body.subclosed #srcnote,body.subclosed #list{display:none}
  body.subclosed #rvbox{flex:1 1 auto}
  body.rvclosed #rvbox{flex:0 0 auto}
  body.rvclosed #rvbar{display:none}
  body.rvclosed #subpanel,body.subclosed #subpanel{margin-top:8px}
  #split{flex:0 0 12px;cursor:row-resize;display:flex;align-items:center;justify-content:center;touch-action:none}
  #split::before{content:"";width:54px;height:4px;border-radius:2px;background:var(--line2)}
  #split:hover::before,body.resizing #split::before{background:var(--acc)}
  body:not(.hasrv) #split,body.rvclosed #split,body.subclosed #split{display:none}
  body.resizing{cursor:row-resize;user-select:none}
  #rvbar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:7px 10px;border-bottom:1px solid var(--line)}
  .chipf{border:1px solid var(--line);background:transparent;color:var(--dim);border-radius:999px;padding:1px 10px;font-size:12px;cursor:pointer}
  .chipf span{color:var(--faint)}
  .chipf:hover{border-color:var(--line2);color:var(--fg)}
  .chipf.on{border-color:var(--acc);color:var(--acc);background:var(--accsoft)}.chipf.on span{color:var(--acc)}
  #rvbar .sep{width:1px;height:16px;background:var(--line);margin:0 2px}
  .prog{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dim)}
  .prog i{display:block;width:90px;height:6px;border-radius:3px;background:var(--line);overflow:hidden}
  .prog i b{display:block;height:100%;background:var(--ok)}
  body.selfold .selbar .grp,body.selfold .selbar .shift{display:none}
  body:not(.showkeys) .keys{display:none}
  #bkeys.on{border-color:var(--acc);color:var(--acc)}
  .lhead{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid var(--line);font-size:12.5px;color:var(--dim);flex-wrap:wrap}
  .lhead label{display:flex;gap:5px;align-items:center;cursor:pointer}
  #lintsum span{font-weight:700}#lintsum .e{color:var(--err)}#lintsum .w{color:var(--warn)}#lintsum .z{color:var(--faint)}
  #srcnote{font-size:12px;color:var(--faint);padding:0 12px 6px}
  #list{flex:1;overflow:auto;padding:4px 6px 40px}
  .row{display:grid;grid-template-columns:34px 112px 1fr;gap:8px;padding:8px;border-radius:8px;border:1px solid transparent;cursor:pointer;align-items:start}
  .row:hover{background:var(--card2)}
  .row.now{background:var(--sel)}
  .row.sel{border-color:var(--acc);background:var(--sel)}
  .row.se .no{color:var(--err)}.row.sw .no{color:var(--warn)}
  .no{font:12px var(--mono);color:var(--faint);text-align:right;padding-top:2px}
  .tm{font:12px/1.5 var(--mono);color:var(--dim);display:flex;flex-direction:column}
  .tm .ar{display:none}
  .du{color:var(--faint)}.du.short{color:var(--warn)}
  .tx{font-size:15.5px;line-height:1.5;word-break:break-word}
  .tx mark{background:var(--marksoft);color:var(--mark);border-radius:3px;padding:0 1px}
  .emptytx{color:var(--faint)}
  textarea#ed{width:100%;background:var(--field);color:var(--fg);border:1px solid var(--acc);border-radius:6px;padding:6px 8px;font:inherit;font-size:15.5px;line-height:1.5;resize:none;overflow:hidden}
  .edh{font-size:11.5px;color:var(--faint);margin-top:3px}
  .why{font-size:12.5px;color:var(--dim);margin-top:4px}
  .bds{display:flex;gap:6px;margin-top:3px;flex-wrap:wrap}
  .bd{font-size:11px;border-radius:10px;padding:1px 8px;cursor:help}
  .bd.e{color:var(--err);background:var(--errsoft)}.bd.w{color:var(--warn);background:var(--warnsoft)}.bd.l{color:var(--mark);background:var(--warnsoft)}
  .none{color:var(--dim);text-align:center;padding:30px}
  .flag{display:block;margin-top:4px;font:600 10.5px/1.3 var(--sans);color:var(--hot);white-space:normal;word-break:break-all;text-align:right}
  .flag.ok{color:var(--ok)}
  .row.flagged{box-shadow:inset 3px 0 0 var(--hot)}
  #rvbox{flex:0 0 var(--rvh,48%);min-height:44px}
  #rvhead{background:var(--head);padding:8px 12px;font-size:13.5px;color:var(--hot);cursor:pointer;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;border-bottom:1px solid var(--line2);user-select:none}
  #rvhead .ptl{color:var(--hot)}
  #rvhead b{font-size:16px}
  .rvsub{color:var(--dim);font-size:12px}
  .rvtog{margin-left:auto;color:var(--dim);font-size:12px}
  #rvlist{padding:6px 8px;overflow:auto;flex:1;min-height:0}
  .rv{border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin:6px 0;background:var(--card);cursor:pointer}
  .rv.cur{border-color:var(--hot);box-shadow:0 0 0 2px var(--hotsoft)}
  .rv.done{border-left:3px solid var(--ok)}.rv.noted{border-left:3px solid var(--warn)}.rv.skipped{opacity:.6;border-left:3px solid var(--faint)}
  .rv.info{border-style:dashed}
  .rvt{display:flex;gap:8px;align-items:center;font-size:12.5px;flex-wrap:wrap}
  .rvt b{color:var(--hot)}
  .rvt a{color:var(--acc);cursor:pointer;font-family:var(--mono)}
  .rvt .kd{color:var(--dim);border:1px solid var(--line);border-radius:10px;padding:0 7px;font-size:11px}
  .rvt .pr{font-size:11px;border-radius:10px;padding:0 6px}.pr.p1{color:var(--err);background:var(--errsoft)}.pr.p2{color:var(--warn);background:var(--warnsoft)}.pr.p3{color:var(--dim);background:var(--dimsoft)}
  .rvt .st{margin-left:auto;font-weight:700;color:var(--ok)}
  .evs{display:flex;gap:5px;flex-wrap:wrap;margin-top:5px}
  .evd{font-size:11px;border-radius:10px;padding:0 7px;border:1px solid transparent}
  .evd.ok{color:var(--ok);background:var(--oksoft)}.evd.warn{color:var(--warn);background:var(--warnsoft)}.evd.bad{color:var(--err);background:var(--errsoft)}.evd.info{color:var(--dim);border-color:var(--line)}
  .rv.skipped .rvt .st{color:var(--dim)}.rv.noted .rvt .st{color:var(--warn)}
  .rvq{margin-top:5px;font-size:14px}
  .rvq.dim{color:var(--dim);font-size:12.5px}
  .rvc{margin-top:4px;font-size:12.5px;color:var(--dim)}
  .rvc span{color:var(--fg);background:var(--marksoft);border-radius:3px;padding:0 3px;margin-right:6px}
  .rvc .whole{display:block;background:none;color:var(--faint);padding:0;margin-top:2px}
  .cands{display:flex;flex-direction:column;gap:5px;margin-top:7px}
  .cand{display:flex;align-items:center;gap:8px;text-align:left;background:var(--field);border:1px solid var(--line);border-radius:8px;color:var(--fg);padding:7px 10px;cursor:pointer;font-size:14.5px}
  .cand:hover{border-color:var(--line2)}
  .cand.on{border-color:var(--ok);background:var(--oksoft)}
  .cand kbd{font:11px var(--mono);border:1px solid var(--line);border-radius:4px;padding:0 4px;color:var(--dim)}
  .cand .rec{color:var(--mark);font-size:12px;font-weight:600;white-space:nowrap}
  .cand .src{margin-left:auto;color:var(--faint);font-size:11.5px;text-align:right}
  .rvn{margin-top:6px;font-size:12.5px;color:var(--dim);border-left:2px solid var(--line);padding-left:8px}
  .rva{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center}
  .rva .btn.on{border-color:var(--ok);color:var(--ok)}
  .rva .mynote{flex:1;min-width:120px;background:var(--field);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 8px;font:inherit;font-size:12.5px}
  body:not(.hasrv) .rvkeys{display:none}

  .keys{font-size:11.5px;color:var(--faint);padding:6px 12px;border-top:1px solid var(--line)}
  .keys kbd{font:11px var(--mono);border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 4px;color:var(--dim)}
  #drop{position:fixed;inset:64px 24px 24px;border:2px dashed var(--line2);border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;
    background:var(--bg);z-index:5;text-align:center;padding:20px}
  body:not(.ready):not(.hasrv) .main{display:none}      /* nothing to show yet */
  body:not(.ready):not(.hasrv) #drop{position:static;flex:1;margin:16px 24px 24px}
  body.ready #drop{inset:auto 24px 24px auto;width:auto;padding:12px 16px;border-radius:12px;background:var(--card2)}
  body.ready #drop .big,body.ready #drop .sub{display:none}
  #drop .big{font-size:20px;font-weight:700}
  #drop .sub{color:var(--dim);font-size:13.5px;max-width:520px}
  #drop .need{font-size:13px;color:var(--warn)}
  body.dragging #drop{display:flex !important;border-color:var(--acc);inset:64px 24px 24px;width:auto;background:color-mix(in srgb,var(--sel) 93%,transparent)}
  body.dragging #drop .big,body.dragging #drop .sub{display:block}
  #draft,#clash{background:var(--warnbg);border:1px solid var(--warn);color:var(--warn);font-size:13px;padding:8px 12px;margin:8px 12px 0;border-radius:8px}
  #clash .why{display:block;margin-top:6px}
  #draft button,#clash button{background:var(--warn);color:var(--onacc);border:0;border-radius:5px;padding:3px 10px;cursor:pointer;font-weight:600}
  #draft button.g,#clash button.g{background:transparent;color:var(--warn);border:1px solid var(--warn)}
  @media (max-width:860px){
    body{display:block;height:auto}
    .main{display:block}
    .left{display:contents}
    .stage{height:var(--sh);min-height:0;flex:none;position:sticky;top:0;z-index:4}
    .ctrl{position:sticky;top:var(--sh);z-index:4}
    body{--sh:30vh}
    body.audioonly{--sh:72px}
    body.audioonly #cue{bottom:auto;top:50%;transform:translate(-50%,-50%);font-size:15px}
    body.audioonly .stage::before{top:6px;left:10px;font-size:11px}
    .top{gap:8px;padding:10px 12px} .top h1{flex:1 0 100%} .top .btn{flex:1 1 auto}
    .top .files{width:100%;order:5;overflow:hidden} #medianame,#bkeys{display:none} #savestate:empty{display:none}
    .top .files span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
    #cue{white-space:normal;font-size:17px}
    .ctrl{gap:6px;padding:6px 12px} #pp,#back2,#fwd2{width:44px;height:44px;padding:0} #clock{min-width:0;margin-left:auto;font-size:11.5px} .ctrl select{height:40px}
    .seekbar{order:9;flex:1 0 100%;height:30px;margin:0}
    /* the tools of the chosen subtitle stay at hand at the bottom, however far down the list it is */
    .selbar{position:fixed;left:0;right:0;bottom:0;z-index:6;padding:8px 12px calc(8px + env(safe-area-inset-bottom));box-shadow:0 -8px 24px #0008}
    .selbar.off{display:none} body.hassel{padding-bottom:70px} body.hassel #toast{bottom:84px}
    .selbar .hd{gap:8px} .selbar #sd{display:none} .selbar .grp{gap:6px} .selbar .btn.sm{padding:8px 10px}
    .tbox{flex:1 0 100%;justify-content:space-between} .tbox .btn{min-width:48px;min-height:40px}
    .shift .btn,.shift input{min-height:40px}
    .keys{display:none}
    .phd,#rvhead{padding:12px} .lhead{gap:0 14px;padding:4px 12px} .lhead label{min-height:40px}
    .chipf{padding:7px 13px;font-size:13px} .cand{padding:12px} .rva .btn.sm{flex:1 1 auto} .rva .mynote{flex:1 0 100%;min-height:44px}
    #list{overflow:visible}
    .row{grid-template-columns:28px 1fr}
    .flag{text-align:left}
    #rvbox{flex:none}
    .right{display:block;padding:0;background:none}      /* as tall as the list: the player can only stick inside its parent */
    .pnl{border-radius:0;border-left:0;border-right:0;overflow:visible}
    #rvlist{overflow:visible}
    #split{display:none}
    body.rvclosed #subpanel,body.subclosed #subpanel{margin-top:0}
    .tm{grid-column:2;flex-direction:row;gap:6px}.tm .ar{display:inline}
    .bdy{grid-column:1 / -1}
    #drop{inset:120px 12px 12px}
    body:not(.ready):not(.hasrv) #drop{min-height:60vh;margin:16px 12px}
    body.ready #drop{inset:auto 12px 12px;flex-direction:row;justify-content:space-between;text-align:left}
    body.ready.hassel #drop{display:none}
    body.nomedia .stage,body.nomedia .ctrl{display:none} body.ready.nomedia{padding-bottom:110px} body.ready.nomedia #toast{bottom:100px}
    #draft button,#clash button{min-height:40px;padding:6px 14px;margin-top:6px}
  }
`, body: t`<div class="top">
  ${opt.standalone ? t`<span class="back" title="这个文件不连任何服务器:字幕、视频和审阅清单都只在这个浏览器里读,存档是下载新文件">离线版</span>` : ""}
  <h1>${esc(title)}</h1>
  <div class="files"><span id="medianame">未载入视频/音频</span><span id="srtname">未载入字幕</span></div>
  <label class="btn sm pick">打开文件…<input type="file" id="pick" multiple accept="video/*,audio/*,.srt,.txt,.json"></label>
  <span id="savestate"></span>
  ${job ? t`<button class="btn" id="bsave" title="Ctrl+S">存回任务</button>` : ""}
  ${rv ? t`<button class="btn pri" id="bsave" title="Ctrl+S">保存(写回字幕文件夹)</button>` : ""}
  <button class="btn ${job || rv ? "" : "pri"}" id="bdl">↓ 另存 .srt</button>
  ${sw}
</div>
<div id="clash" role="alert" style="display:none"></div>
<div id="draft" style="display:none"></div>
<div class="main">
  <div class="left">
    <div class="stage"><video id="media" playsinline preload="metadata"></video><div id="cue" style="display:none"></div></div>
    <div class="ctrl">
      <button class="btn" id="pp" title="空格" aria-label="播放/暂停">▶</button>
      <button class="btn sm" id="back2" title="←">−2s</button>
      <button class="btn sm" id="fwd2" title="→">+2s</button>
      <input type="range" id="seek" class="seekbar" aria-label="播放位置" min="0" max="1000" step="1" value="0">
      <span id="clock">0:00:00.000</span>
      <select id="rate" title="播放速度"><option value="0.75">0.75×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option></select>
      <button class="btn sm" id="bkeys" title="快捷键">?</button>
    </div>
    <div class="selbar off" id="selbar">
      <div class="hd"><b id="selinfo"></b><span id="sd"></span>
        <button class="btn sm" id="bplay" title="R">▶ 播放这一条</button>
        <button class="btn sm" id="bedit" title="Enter">✎ 改字</button>
        <button class="btn sm" id="seltog" style="margin-left:auto"></button></div>
      <div class="grp">
        <span class="tbox"><span class="l">开始</span><button class="btn" id="sm">−0.1</button><code id="ss">—</code><button class="btn" id="sp">+0.1</button><button class="btn" id="bss" title="[">设为当前</button></span>
        <span class="tbox"><span class="l">结束</span><button class="btn" id="em">−0.1</button><code id="se">—</code><button class="btn" id="ep">+0.1</button><button class="btn" id="bse" title="]">设为当前</button></span>
      </div>
      <div class="grp">
        <button class="btn sm" id="bsplit" title="在播放位置(或编辑光标处)拆开">✂ 拆分</button>
        <button class="btn sm" id="bmerge">⇣ 与下一条合并</button>
        <button class="btn sm" id="bins">＋ 在后面插入</button>
        <button class="btn sm" id="bdel">删除</button>
        <button class="btn sm" id="bundo" title="Ctrl+Z">↶ 撤销</button>
        <button class="btn sm" id="bredo" title="Ctrl+Y">↷ 重做</button>
      </div>
      <div class="shift"><label for="offset">全部字幕整体移动</label> <input id="offset" type="text" inputmode="decimal" placeholder="-0.5"> 秒 <button class="btn sm" id="bshift">应用</button></div>
    </div>
    <div class="keys"><kbd>空格</kbd> 播放/暂停 · <kbd>←</kbd><kbd>→</kbd> ±2 秒(Shift ±0.5) · <kbd>↑</kbd><kbd>↓</kbd> 上下条 · <kbd>Enter</kbd> 改字 · <kbd>[</kbd><kbd>]</kbd> 设开始/结束 · <kbd>R</kbd> 播这一条 · <kbd>S</kbd> 0.75× 慢放 · <span class="rvkeys"><kbd>N</kbd>/<kbd>Shift+N</kbd> 下/上一个待确认 · <kbd>P</kbd> 播放区间 · <kbd>1</kbd>–<kbd>9</kbd> 选候选 · </span><kbd>Ctrl+Z</kbd> 撤销 · <kbd>Ctrl+S</kbd> ${localize(job ? "存回任务" : "另存", lang)}</div>
  </div>
  <div class="right">
    <div id="rvbox" class="pnl" style="display:none"><div id="rvhead"></div><div id="rvbar"></div><div id="rvlist"></div></div>
    <div id="split" title="拖动调整高低,双击还原"></div>
    <div id="subpanel" class="pnl">
    <div class="phd" id="subhead"><span class="ptl">字幕全文</span><span id="subcount"></span><span class="ptog" id="subtog"></span></div>
    <div class="lhead"><span id="lintsum"></span>
      <label><input type="checkbox" id="issues"> 只看有问题的</label>
      <label><input type="checkbox" id="follow" checked> 跟随播放</label></div>
    <div id="srcnote"></div>
    <div id="list"></div>
    </div>
  </div>
</div>
<div id="drop">
  <div class="big"><span class="mouse">把视频(或音频)和 .srt 拖到这里</span><span class="touch">打开视频(或音频)和 .srt</span></div>
  <div class="sub">视频只在你的浏览器里播放,不会上传。支持 mp4 / webm / mp3 / m4a / wav 等浏览器能播的格式。</div>
  <div class="need" id="needmedia">还没有视频/音频</div>
  <div class="need" id="needsrt">还没有字幕</div>
  <label class="btn pri pick">选择文件…<input type="file" id="pick2" multiple accept="video/*,audio/*,.srt,.txt,.json"></label>
</div>
<div id="toast" role="status"></div>
${script(lang, !!opt.standalone)}` });
}
const script = pageScript("editor", ESC_JS + "\n" + SHARED + "\n" + CLIENT);
