// lowconf.js (v2) — everything the review page / package needs, derived from whisper-cli's
// `-ojf` output (out.json) plus out.srt, plus two optional inputs the user supplies:
//   • the CURRENT (hand-edited) .srt   → numbers/text of every finding are mapped onto it
//   • an ASR error ledger ("wrong=>right" per line) → known-bad words are listed by timecode
// Nothing here modifies an existing file; it only writes new files in the job folder.
// The .srt reader and the subtitle rules are in subtitles.js, the download package in
// server/pack.js, the review page in server/report-page.js.

import { join } from "node:path";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { stamp, writeAtomic } from "./files.js";
import { localize } from "./i18n.js";
import { lint, lintZh, parseSrt } from "./subtitles.js";

// ------------------------------------------------------------------ constants
export const T_CONTENT = 0.5;      // content words below this are flagged
export const T_FUNC = 0.2;         // function words below this are flagged
export const MAX_T = 0.9;          // we keep detail for any word below this
export const MARK_L = "‹‹";        // marker used by .marked.srt (never appears in subtitle text)
export const MARK_R = "››";
export const DEFAULT_FUNC = ["这个", "那个", "那", "的", "了", "是", "也", "就", "一", "然后", "所以", "我们", "他们"];

const SPECIAL = /^\[_.*\]$/;                 // [_BEG_], [_TT_227], [_EOT_] …
const PUNCT_ONLY = /^[\s\p{P}\p{S}]*$/u;
export const isWord = (x) => !SPECIAL.test(x) && !PUNCT_ONLY.test(x);

const r3 = (x) => Math.round(Number(x) * 1000) / 1000;
export const clampT = (t, dflt) => {
  if (t === null || t === undefined || t === "") return dflt;
  const n = Number(t);
  return Number.isFinite(n) ? Math.min(MAX_T, Math.max(0.05, n)) : dflt;
};

export function parseLedger(text) {
  const out = [];
  for (const raw of String(text || "").replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=>");
    if (i < 1) continue;
    out.push([line.slice(0, i).trim(), line.slice(i + 2).trim()]);
  }
  return out.filter(([w]) => w);
}

// ------------------------------------------------------------------ word-level model
const SEGMENTER = (typeof Intl !== "undefined" && Intl.Segmenter) ? new Intl.Segmenter("zh", { granularity: "word" }) : null;

function splitWords(s) {
  if (SEGMENTER) return [...SEGMENTER.segment(s)].map((g) => ({ x: g.segment, i: g.index }));
  const out = []; let i = 0;
  for (const ch of s) { out.push({ x: ch, i }); i += ch.length; }
  return out;
}

const tokMs = (t, k) => {
  const v = t.offsets?.[k];
  return Number.isFinite(v) ? v : 0;
};

// Whisper tokens are sub-word pieces. Re-segment each subtitle into WORDS and give each
// word the LOWEST probability of the tokens that overlap it.
function wordsOfSegment(seg, fromMs, toMs) {
  const tk = (seg.tokens || []).filter((t) => !SPECIAL.test(t.text));
  if (!tk.length) return [];
  const S = tk.map((t) => t.text).join("");
  const clamp = (v) => Math.min(toMs, Math.max(fromMs, v));
  if (S.includes("�")) {                       // broken multi-byte split: fall back to token units
    return tk.map((t) => [t.text, r3(t.p), clamp(tokMs(t, "from")), clamp(tokMs(t, "to"))]);
  }
  const spans = []; let pos = 0;
  for (const t of tk) { spans.push([pos, pos + t.text.length, t]); pos += t.text.length; }
  const out = []; let k = 0;
  for (const w of splitWords(S)) {
    const ws = w.i, we = w.i + w.x.length;
    while (k < spans.length && spans[k][1] <= ws) k++;
    let p = 1, a = Infinity, b = -Infinity, j = k;
    while (j < spans.length && spans[j][0] < we) {
      const t = spans[j][2];
      if (t.p < p) p = t.p;
      a = Math.min(a, tokMs(t, "from")); b = Math.max(b, tokMs(t, "to"));
      j++;
    }
    if (a === Infinity) { a = fromMs; b = toMs; }
    out.push([w.x, r3(p), clamp(a), clamp(Math.max(a, b))]);
  }
  return out;
}

export function buildReport(work) {
  const jf = join(work, "out.json");
  if (!existsSync(jf)) return null;
  const raw = JSON.parse(readFileSync(jf, "utf8"));
  const segs = [];
  let nWords = 0, sumP = 0, minP = 1, lowN = 0;
  (raw.transcription || []).forEach((s, idx) => {
    const fromMs = Number.isFinite(s.offsets?.from) ? s.offsets.from : 0;
    const toMs = Number.isFinite(s.offsets?.to) ? s.offsets.to : fromMs;
    const w = wordsOfSegment(s, fromMs, toMs);
    segs.push({ n: idx + 1, from: s.timestamps?.from, to: s.timestamps?.to, fromMs, toMs, w });
    for (const [x, p] of w) {
      if (!isWord(x)) continue;
      nWords++; sumP += p; if (p < minP) minP = p;
      if (p < (DEFAULT_FUNC.includes(x.trim()) ? T_FUNC : T_CONTENT)) lowN++;
    }
  });
  const last = segs[segs.length - 1];
  const rep = {
    v: 2, segs,
    stats: { segments: segs.length, words: nWords, avgP: nWords ? r3(sumP / nWords) : null,
             minP: nWords ? r3(minP) : null, lowN, tc: T_CONTENT, tf: T_FUNC,
             audioSec: last ? Math.round(last.toMs / 1000) : 0 },
  };
  writeAtomic(join(work, "lowconf.json"), JSON.stringify(rep));
  return rep.stats;
}

// v1 reports (from the first release) are rebuilt on demand from out.json.
export function loadReport(work) {
  const f = join(work, "lowconf.json");
  let rep = null;
  if (existsSync(f)) { try { rep = JSON.parse(readFileSync(f, "utf8")); } catch {} }
  if (rep && rep.v === 2) return rep;
  if (!existsSync(join(work, "out.json"))) return null;
  try { buildReport(work); return JSON.parse(readFileSync(f, "utf8")); } catch { return null; }
}

export const segText = (s) => s.w.map((w) => w[0]).join("").trim();

// ------------------------------------------------------------------ user inputs (cur srt / ledger)
// Saved as NEW files inside the job folder (cur.srt, ledger.txt). Never touches anything else.
// -> true when there was an earlier version of the subtitles; every one is kept in edits\.
export function saveInputs(work, { cur, ledger, curName }) {
  let had = false;
  if (cur !== undefined) {
    const f = join(work, "cur.srt"), m = join(work, "cur.meta.json");
    if (existsSync(f)) {
      had = true;
      const dir = join(work, "edits"), name = "cur." + stamp();
      mkdirSync(dir, { recursive: true });
      let to = join(dir, name + ".srt");
      for (let i = 2; existsSync(to); i++) to = join(dir, `${name}-${i}.srt`);      // two saves in one second
      copyFileSync(f, to);
    }
    if (cur === null || cur === "") { try { rmSync(f, { force: true }); rmSync(m, { force: true }); } catch {} }
    else {
      writeAtomic(f, String(cur));
      try { writeAtomic(m, JSON.stringify({ name: String(curName || "").slice(0, 200), savedAt: Date.now() })); } catch {}
    }
  }
  if (ledger !== undefined) {
    const f = join(work, "ledger.txt");
    if (ledger === null || ledger === "") { try { rmSync(f, { force: true }); } catch {} }
    else writeAtomic(f, String(ledger));
  }
  return had;
}

// ------------------------------------------------------------------ review progress (shared across computers)
export function loadReview(work) {
  let r = {};
  try { r = JSON.parse(readFileSync(join(work, "review.json"), "utf8")) || {}; } catch {}
  // the same finding had a key of its own in the list of subtitle rules, "L|…", until 2026-12-14
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k.startsWith("L|") ? "l" + k.slice(1) : k, v]));
}
export function setReview(work, key, state) {
  const r = loadReview(work);
  if (state === "done" || state === "skip") r[key] = state; else delete r[key];
  writeAtomic(join(work, "review.json"), JSON.stringify(r));
  return r;
}

// ledger precedence: this job's ledger.txt → run/ledger.default.txt → <app>/ASR_Error_Ledger.txt
export function loadInputs(work, { runDir, appDir } = {}) {
  const rd = (f) => { try { return existsSync(f) ? readFileSync(f, "utf8") : null; } catch { return null; } };
  const cur = rd(join(work, "cur.srt"));
  let curMeta = {};
  try { curMeta = JSON.parse(rd(join(work, "cur.meta.json")) || "{}"); } catch {}
  let ledger = rd(join(work, "ledger.txt")), ledgerFrom = ledger != null ? "job" : null;
  if (ledger == null && runDir) { ledger = rd(join(runDir, "ledger.default.txt")); if (ledger != null) ledgerFrom = "default"; }
  if (ledger == null && appDir) { ledger = rd(join(appDir, "ASR_Error_Ledger.txt")); if (ledger != null) ledgerFrom = "file"; }
  const fw = appDir ? rd(join(appDir, "funcwords.txt")) : null;
  const funcWords = fw ? fw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")) : DEFAULT_FUNC;
  return { cur, curName: curMeta.name || "", curSavedAt: curMeta.savedAt || null, ledger: ledger || "", ledgerFrom, funcWords };
}

// ------------------------------------------------------------------ the "deck": every finding, with timecodes
function flatten(rep) {
  let G = "";
  const items = [];                       // {x,p,a,b,n,gs,ge,isW}
  for (const s of rep.segs) for (const [x, p, a, b] of s.w) {
    items.push({ x, p, a, b, n: s.n, gs: G.length, ge: G.length + x.length, seg: s, isW: isWord(x) });
    G += x;
  }
  const charMs = new Float64Array(G.length), charItem = new Int32Array(G.length);
  items.forEach((it, i) => {
    const len = it.x.length || 1;
    for (let k = 0; k < it.x.length; k++) { charMs[it.gs + k] = it.a + (it.b - it.a) * (k / len); charItem[it.gs + k] = i; }
  });
  return { G, items, charMs, charItem };
}

function context(G, s, e, k = 6) {
  let i = s, n = 0;
  while (i > 0 && n < k) { i--; if (!PUNCT_ONLY.test(G[i])) n++; }
  let j = e; n = 0;
  while (j < G.length && n < k) { if (!PUNCT_ONLY.test(G[j])) n++; j++; }
  return [G.slice(i, s), G.slice(e, j)];
}

// state: ok = found, word still there · edited = found but word no longer there · changed = nothing there any more
function mapCur(entries, ms, needle) {
  let idx = entries.findIndex((e) => ms >= e.start && ms < e.end);
  if (idx < 0) idx = entries.findIndex((e) => ms >= e.start - 250 && ms < e.end + 250);
  if (idx < 0) return { state: "changed" };
  // word timestamps are approximate: if the neighbouring subtitle holds the word, that is the match
  for (const j of [idx, idx - 1, idx + 1]) {
    const e = entries[j];
    if (!e) continue;
    if (j !== idx && Math.abs(ms - (j < idx ? e.end : e.start)) > 1500) continue;
    const t = e.lines.join("");
    if (!needle || t.includes(needle)) return { n: e.id, state: "ok", text: t };
  }
  return { n: entries[idx].id, state: "edited", text: entries[idx].lines.join("") };
}

export function makeDeck(rep, { rawSrt, curSrt, ledger = [], funcWords = DEFAULT_FUNC } = {}) {
  const FUNC = new Set(funcWords);
  const { G, items, charMs, charItem } = flatten(rep);
  const raw = rawSrt ? parseSrt(rawSrt).entries : [];
  const cur = curSrt ? parseSrt(curSrt).entries : null;
  const win = (a, b) => [Math.max(0, a - 1500) / 1000, (b + 1500) / 1000];

  const words = [];
  for (const it of items) {
    if (!it.isW || it.p >= MAX_T) continue;
    const [pre, post] = context(G, it.gs, it.ge);
    const w = { ms: it.a, n: it.n, x: it.x.trim(), p: it.p, f: FUNC.has(it.x.trim()), pre, post, pl: win(it.seg.fromMs, it.seg.toMs) };
    if (cur) { const c = mapCur(cur, it.a, w.x); w.c = { n: c.n ?? null, s: c.state }; }
    words.push(w);
  }

  const hits = [];
  for (const [wrong, right] of ledger) {
    for (let from = 0, i; (i = G.indexOf(wrong, from)) >= 0; from = i + 1) {
      const it = items[charItem[i]];
      const [pre, post] = context(G, i, i + wrong.length);
      const h = { ms: Math.round(charMs[i]), n: it.n, wrong, right, pre, post, pl: win(it.seg.fromMs, it.seg.toMs) };
      if (cur) { const c = mapCur(cur, h.ms, wrong); h.c = { n: c.n ?? null, s: c.state === "ok" ? "still" : c.state === "edited" ? "fixed" : "changed" }; }
      hits.push(h);
    }
  }
  const curHits = [];
  if (cur) {
    for (const e of cur) {
      const t = e.lines.join("");
      for (const [wrong, right] of ledger) {
        if (!t.includes(wrong)) continue;
        if (hits.some((h) => h.wrong === wrong && h.c?.n === e.id && h.c.s === "still")) continue;
        curHits.push({ ms: e.start, n: e.id, wrong, right, text: t, pl: win(e.start, e.end) });
      }
    }
  }

  const base = cur || raw;
  const gaps = [];
  for (let i = 0; i + 1 < base.length; i++) {
    const p = base[i], q = base[i + 1], g = q.start - p.end;
    if (g > 1000) gaps.push({ kind: "long", ms: p.end, len: g, a: p.id, b: q.id, aStart: p.start, pl: [Math.max(0, p.end - 2000) / 1000, (q.start + 2000) / 1000] });
    else if (g > 0 && g < 70) gaps.push({ kind: "short", ms: p.end, len: g, a: p.id, b: q.id, aStart: p.start, pl: [Math.max(0, p.end - 2000) / 1000, (q.start + 2000) / 1000] });
  }

  const R = base.length ? lint(base, cur ? raw : null, ledger) : [];
  const lintRows = R.map((r) => {
    const e = base.find((x) => x.id === r.n);
    return { ...r, pl: e ? win(e.start, e.end) : null, text: e ? e.lines.join("\n") : "" };
  });

  return {
    v: 2, hasCur: !!cur, curCount: cur ? cur.length : 0, ledgerCount: ledger.length,
    rawCount: raw.length, stats: rep.stats, words, hits, curHits, gaps, lint: lintRows,
    lintSummary: { entries: base.length, ERR: R.filter((r) => r.sev === "ERR").length,
                   WARN: R.filter((r) => r.sev === "WARN").length, INFO: R.filter((r) => r.sev === "INFO").length },
  };
}

export function getDeck(job, work, { runDir, appDir } = {}) {
  const rep = loadReport(work);
  if (!rep) return null;
  const inputs = loadInputs(work, { runDir, appDir });
  const rawSrt = job.srt && existsSync(job.srt) ? readFileSync(job.srt, "utf8") : "";
  const deck = makeDeck(rep, { rawSrt, curSrt: inputs.cur, ledger: parseLedger(inputs.ledger), funcWords: inputs.funcWords });
  return { rep, deck, inputs, rawSrt };
}

// ------------------------------------------------------------------ the merged "listen here" list
// Self-contained on purpose: the review page embeds this function's source, so the page and the
// text files are guaranteed to apply identical rules.
export function buildListen(deck, tc, tf) {
  const t2 = (ms) => {
    ms = Math.max(0, Math.round(ms));
    const s = (ms % 60000) / 1000;
    return Math.floor(ms / 3600000) + ":" + String(Math.floor(ms / 60000) % 60).padStart(2, "0") + ":" + s.toFixed(2).padStart(5, "0");
  };
  const curTag = (c) => !c ? "" : c.s === "changed" ? "  [当前:已变动]" : c.s === "edited" ? "  [当前#" + c.n + ":该词已不在]" : "  [当前#" + c.n + "]";
  const rows = [];
  for (const w of deck.words) {
    if (w.p >= (w.f ? tf : tc)) continue;
    rows.push({
      key: "w|" + w.ms + "|" + w.x, ms: w.ms, type: w.f ? "低把握虚词" : "低把握实词", p: w.p, pl: w.pl,
      ctx: { pre: w.pre, x: w.x, post: w.post, cur: curTag(w.c).trim().replace(/^\[|\]$/g, "") },
      content: "「" + w.x + "」 p=" + w.p.toFixed(2) + "  …" + w.pre + "[" + w.x + "]" + w.post + "…" + curTag(w.c),
      sug: w.f ? "听一下:有无多字/漏字" : "听该词,必要时改字",
    });
  }
  for (const h of deck.hits) {
    const st = h.c ? (h.c.s === "still" ? "  [当前#" + h.c.n + " 仍是错误写法]" : h.c.s === "fixed" ? "  [当前#" + h.c.n + " 已不含该写法]" : "  [当前:已变动]") : "";
    rows.push({
      key: "k|" + h.ms + "|" + h.wrong, ms: h.ms, type: "常见错字", pl: h.pl,
      ctx: { pre: h.pre, x: h.wrong, post: h.post, fix: h.right, cur: st.trim().replace(/^\[|\]$/g, "") },
      content: h.wrong + " => " + h.right + "  …" + h.pre + "[" + h.wrong + "]" + h.post + "…" + st,
      sug: h.c && h.c.s === "fixed" ? "已修正,可略过" : "按错字表应为「" + h.right + "」",
    });
  }
  for (const h of deck.curHits) {
    rows.push({ key: "c|" + h.n + "|" + h.wrong, ms: h.ms, type: "常见错字", pl: h.pl,
      content: h.wrong + " => " + h.right + "  [当前#" + h.n + " 仍含] " + h.text, sug: "按错字表应为「" + h.right + "」" });
  }
  for (const g of deck.gaps) {
    rows.push({
      key: "g|" + g.ms, ms: g.ms, type: g.kind === "long" ? "空隙" : "间隙过短", pl: g.pl,
      content: g.kind === "long"
        ? "#" + g.a + " → #" + g.b + " 之间无字幕 " + (g.len / 1000).toFixed(2) + " 秒(前一条起于 " + t2(g.aStart) + ")"
        : "#" + g.a + " → #" + g.b + " 间隔仅 " + g.len + " 毫秒",
      sug: g.kind === "long" ? "听这一段,看有无漏话" : "拉开或合并时间轴",
    });
  }
  // Raw whisper output is not expected to satisfy the subtitle rules (half-width commas, long
  // lines …), so lint findings only join the merged list once a CURRENT .srt has been supplied.
  for (const r of deck.hasCur ? deck.lint : []) {
    if (r.sev === "INFO" || r.ms == null) continue;
    if (/^gap /.test(r.msg) || /^ledger:/.test(r.msg)) continue;      // already listed above
    if (/not in baseline/.test(r.msg)) continue;                      // manual retiming is normal, not a problem
    rows.push({ key: "l|" + r.n + "|" + r.msg, ms: r.ms, type: "字幕规范", pl: r.pl, text: r.text, content: "#" + r.n + " " + lintZh(r.msg),
      sug: r.sev === "ERR" ? "必须修改" : "建议查看" });
  }
  rows.sort((a, b) => a.ms - b.ms);
  return rows;
}

// buildListen and lintZh also run in the browser (shipped as source), so their Chinese is
// translated at the source level; this makes the same translated copies for use on the server.
const LANG_FNS = new Map();
export function inLang(lang) {
  if (lang !== "en") return { buildListen, lintZh };
  if (!LANG_FNS.has(lang)) {
    const lz = new Function("return (" + localize(lintZh.toString(), lang) + ")")();
    const bl = new Function("lintZh", "return (" + localize(buildListen.toString(), lang) + ")")(lz);
    LANG_FNS.set(lang, { buildListen: bl, lintZh: lz });
  }
  return LANG_FNS.get(lang);
}

// One-line summary for the job list (cheap: the server caches it until an input file changes).
export function summarize(job, work, { runDir, appDir } = {}) {
  const g = getDeck(job, work, { runDir, appDir });
  if (!g) return null;
  const tc = job.tc ?? T_CONTENT, tf = job.tf ?? T_FUNC;
  const rows = buildListen(g.deck, tc, tf);
  const review = loadReview(work);
  const keys = new Set(rows.map((r) => r.key));
  return {
    low: rows.filter((r) => r.type.startsWith("低把握")).length,
    known: rows.filter((r) => r.type === "常见错字").length,
    gaps: rows.filter((r) => r.type === "空隙" || r.type === "间隙过短").length,
    total: rows.length,
    done: Object.keys(review).filter((k) => keys.has(k)).length,
    hasCur: g.deck.hasCur, curName: g.inputs.curName, curCount: g.deck.curCount,
    ledgerCount: g.deck.ledgerCount, tc, tf,
    lint: { ERR: g.deck.lintSummary.ERR, WARN: g.deck.lintSummary.WARN },
  };
}
