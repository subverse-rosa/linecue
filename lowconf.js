// lowconf.js (v2) — everything the review page / package needs, derived from whisper-cli's
// `-ojf` output (out.json) plus out.srt, plus two optional inputs the user supplies:
//   • the CURRENT (hand-edited) .srt   → numbers/text of every finding are mapped onto it
//   • an ASR error ledger ("wrong=>right" per line) → known-bad words are listed by timecode
// Nothing here modifies an existing file; it only writes new files in the job folder.

import { join } from "node:path";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { stamp, writeAtomic } from "./files.js";
import { L, localize, langSwitch } from "./i18n.js";
import { pageScript, pageShell } from "./webapp.js";
import { esc, ESC_JS } from "./ui.js";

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

// h:mm:ss.xx — as in the .lint.txt file
export function T(ms) {
  ms = Math.max(0, Math.round(ms));
  const s = (ms % 60000) / 1000;
  return `${Math.floor(ms / 3600000)}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

// ------------------------------------------------------------------ SRT parsing
export function parseSrt(text) {
  const t = String(text).replace(/^﻿/, "").replace(/\r/g, "");
  const entries = [], bad = [];
  for (const b of t.trim().split(/\n\s*\n/)) {
    const l = b.split("\n");
    const m = l.length > 1 && /(\d+):(\d+):(\d+),(\d+) --> (\d+):(\d+):(\d+),(\d+)/.exec(l[1]);
    if (!m) { if (b.trim()) bad.push(b.slice(0, 40)); continue; }
    const g = m.slice(1, 9).map(Number);
    const f = (h, mi, s, ms) => ((h * 60 + mi) * 60 + s) * 1000 + ms;
    entries.push({ id: parseInt(l[0], 10), start: f(g[0], g[1], g[2], g[3]), end: f(g[4], g[5], g[6], g[7]), lines: l.slice(2) });
  }
  return { entries, bad };
}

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

const segText = (s) => s.w.map((w) => w[0]).join("").trim();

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
  try { return JSON.parse(readFileSync(join(work, "review.json"), "utf8")) || {}; } catch { return {}; }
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

// ------------------------------------------------------------------ lint (the subtitle rules)
const pyRound0 = (x) => { const f = Math.floor(x), d = x - f; return d === 0.5 ? (f % 2 === 0 ? f : f + 1) : Math.round(x); };  // Python's %.0f is round-half-even
const W = (s) => { let n = 0; for (const c of s) n += /[A-Za-z0-9'\-.?: ]/.test(c) ? 0.5 : 1; return n; };
const REPLY = /^(是吗|是的?|对|对对+|很好|谢谢(您)?|好|是,?很好|是,?谢谢|是是+|不是|没有|不不+|没没+|真的吗|原来是这样子?)$/;  // 嗯 is not a reply

// The language the subtitles are written in, as far as the rules care: "zh", "ja", "ko" or "".
export function textLang(entries) {
  let han = 0, kana = 0, hangul = 0, other = 0;
  for (const e of entries) for (const c of e.lines.join("")) {
    if (/[\u3040-\u30ff]/.test(c)) kana++;
    else if (/[\uac00-\ud7af]/.test(c)) hangul++;
    else if (/[\u4e00-\u9fff]/.test(c)) han++;
    else if (/\p{L}/u.test(c)) other++;
  }
  const all = han + kana + hangul + other;
  if (kana > all * 0.1) return "ja";
  if (hangul > all * 0.1) return "ko";
  return han > all * 0.1 ? "zh" : "";           // Chinese with English terms, or both languages, is Chinese
}

// Chinese has rules for width and punctuation. Other languages get only what holds for all of them,
// a shorter least time on screen, and no limit per line: players wrap a long line, so only an entry
// that cannot fit two usual lines is named (42 letters each; Japanese and Korean 18 characters).
export function lint(cur, base, ledger) {
  const R = [], lang = textLang(cur), zh = lang === "zh";
  const wide = lang === "ja" || lang === "ko", most = wide ? 36 : 84, least = zh ? 1200 : 800;
  const add = (sev, e, msg) => R.push({ sev, n: e.id, ms: e.start, t: T(e.start), msg });
  const txt = (e) => e.lines.join("");
  if (cur.some((e, i) => e.id !== i + 1)) R.push({ sev: "ERR", n: 0, ms: null, t: "", msg: "ids not sequential" });
  if (base) {
    const bs = new Set(base.map((e) => e.start)), be = new Set(base.map((e) => e.end));
    for (const e of cur) {
      if (!bs.has(e.start)) add("WARN", e, "start not in baseline (manual timing?)");
      if (!be.has(e.end)) add("WARN", e, "end not in baseline (manual timing?)");
    }
  }
  for (let i = 0; i + 1 < cur.length; i++) {
    const p = cur[i], q = cur[i + 1], g = q.start - p.end;
    if (g < 0) add("ERR", q, `overlap ${-g}ms`);
    else if (g > 0 && g < 70) add("WARN", q, `gap ${g}ms < 70ms`);
    else if (g > 1000) add("INFO", p, `gap ${(g / 1000).toFixed(2)}s after this entry - possible missing speech, check audio`);
  }
  for (const e of cur) {
    const d = e.end - e.start, s = txt(e);
    if (e.lines.length > 2) add("ERR", e, ">2 lines");
    // dash dialogue = exactly 2 lines, both with full-width －; an entry that is only 嗯 says nothing
    const dash = (l) => l.startsWith("－"), um = (x) => /^(嗯+|嗯哼)$/.test(x.replace(/[,，。!！]/g, "").trim());
    if (zh && e.lines.some(dash) && !(e.lines.length === 2 && e.lines.every(dash))) add("ERR", e, "dash dialogue must be exactly 2 lines, both starting with －");
    if (zh && e.lines.some((l) => /^-/.test(l))) add("WARN", e, "half-width - at line start (use 全角 －)");
    if (um(s) || e.lines.some((l) => dash(l) && um(l.slice(1)))) add("WARN", e, "only a filler word (嗯) - consider removing it");
    for (const l of e.lines) {
      if (zh && W(l) > 26) add("ERR", e, `line width ${pyRound0(W(l))}>26: ${l}`);
      if (l !== l.trim()) add("WARN", e, "leading/trailing space");
      if (/^[,，。、？?！!：:；;]/.test(l)) add("WARN", e, "line starts with punctuation");
      if (/ +[（(]/.test(l)) add("WARN", e, "space before bracket");
    }
    const long = zh ? 0 : Math.round(e.lines.reduce((n, l) => n + (wide ? W(l) : [...l].length), 0));
    if (long > most) add("WARN", e, `text length ${long}>${most}: will not fit two lines`);
    if (d < least && !(zh && REPLY.test(s.replace(/[,，。!！]/g, "").trim()))) add("WARN", e, `${(d / 1000).toFixed(2)}s <${least / 1000}s (not a speaker-reply)`);
    else if (d < least) add("INFO", e, `short speaker-reply ${(d / 1000).toFixed(2)}s (exempt)`);
    if (zh) {                                       // punctuation
    if ((/[一-鿿][,?!:]|[,?!:][一-鿿]/.test(s)) && !/《[A-Za-z]/.test(s)) add("WARN", e, "half-width punctuation in Chinese text");
    if (/[“”"]/.test(s)) add("WARN", e, "double/straight quotes (‘ ’ suggested)");
    if (/(^|[^A-Za-z])'/.test(s)) add("WARN", e, "straight single quote");
    if (/[，,]$/.test(s)) add("WARN", e, "entry ends with comma");
    if (s.includes("。")) add("WARN", e, "period inside subtitle");
    if (e.lines.length === 2 && /[A-Za-z]$/.test(e.lines[0].trim()) && /^[A-Za-z]/.test(e.lines[1].trim())) add("WARN", e, "English term split across lines");
    }
    const m = zh || wide ? /(.{4,})[，,](\1)/.exec(s) : /(.{12,}), ?(\1)/i.exec(s);
    if (m) add("WARN", e, "repeated phrase: " + m[1]);
    for (const [w, r] of ledger) if (s.includes(w)) add("WARN", e, `ledger: ${w} => ${r}`);
  }
  for (let i = 0; i + 1 < cur.length; i++) {
    const p = cur[i], q = cur[i + 1];
    const A = txt(p).replace(/[，,\s]/g, ""), B = txt(q).replace(/[，,\s]/g, "");
    if (A.length > (zh || wide ? 6 : 20) && B.length > (zh || wide ? 6 : 20) && (B.includes(A) || A.includes(B)) && A !== B)
      add("WARN", p, `text of #${p.id} contained in #${q.id} (concatenated duplicate stub?)`);
  }
  const key = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  R.sort((a, b) => key(a.n, b.n) || key(a.sev, b.sev));
  return R;
}

export function lintText(R, nEntries) {
  const cnt = (k) => R.filter((r) => r.sev === k).length;
  const lines = R.map((r) => `${r.sev.padEnd(4)} #${String(r.n).padEnd(4)} ${r.t}  ${r.msg}`);
  lines.push("", `${nEntries} entries | ERR ${cnt("ERR")} | WARN ${cnt("WARN")} | INFO ${cnt("INFO")}`);
  return lines.join("\n");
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
    return { ...r, pl: e ? win(e.start, e.end) : null };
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
// Chinese labels for the messages of lint (the .lint.txt file has the messages as they are).
export function lintZh(m) {
  const R = [
    [/^start not in baseline.*/, "开始时间与原始转写不同(手动调过时间)"],
    [/^end not in baseline.*/, "结束时间与原始转写不同(手动调过时间)"],
    [/^overlap (\d+)ms/, "与上一条重叠 $1 毫秒"],
    [/^gap (\d+)ms < 70ms/, "与上一条间隔仅 $1 毫秒(< 70)"],
    [/^gap ([\d.]+)s after this entry.*/, "这条之后 $1 秒无字幕,可能漏话"],
    [/^>2 lines/, "超过 2 行"],
    [/^dash dialogue must be.*/, "「－」对话必须正好两行,且两行都以全角「－」开头"],
    [/^half-width - at line start.*/, "行首是半角 -(应改全角「－」)"],
    [/^only a filler word.*/, "只有应声词(嗯),可以考虑删掉"],
    [/^line width (\d+)>26: (.*)/, "行宽 $1 > 26:$2"],
    [/^text length (\d+)>(\d+).*/, "共 $1 个字符,超过 $2,两行放不下"],
    [/^leading\/trailing space/, "行首或行尾有空格"],
    [/^line starts with punctuation/, "行首是标点"],
    [/^space before bracket/, "括号前有空格"],
    [/^([\d.]+)s <([\d.]+)s.*/, "只显示 $1 秒(< $2 秒)"],
    [/^short speaker-reply ([\d.]+)s.*/, "简短应答 $1 秒(豁免)"],
    [/^half-width punctuation.*/, "中文里用了半角标点"],
    [/^double\/straight quotes.*/, "用了双引号或直引号(建议用 ‘ ’)"],
    [/^straight single quote/, "用了直单引号"],
    [/^entry ends with comma/, "句末是逗号"],
    [/^period inside subtitle/, "字幕里有句号"],
    [/^English term split across lines/, "英文词被拆到两行"],
    [/^repeated phrase: (.*)/, "重复短语:$1"],
    [/^ledger: (.*) => (.*)/, "常见错字:$1 → $2"],
    [/^text of #(\d+) contained in #(\d+).*/, "#$1 的文字包含在 #$2 里(疑似重复残句)"],
    [/^ids not sequential/, "编号不连续"],
  ];
  for (const [re, zh] of R) if (re.test(m)) return m.replace(re, zh);
  return m;
}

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
    rows.push({ key: "l|" + r.n + "|" + r.msg, ms: r.ms, type: "字幕规范", pl: r.pl, content: "#" + r.n + " " + lintZh(r.msg),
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

// ------------------------------------------------------------------ text outputs
export function markedSrt(rep, tc = T_CONTENT, tf = T_FUNC, funcWords = DEFAULT_FUNC) {
  const FUNC = new Set(funcWords);
  return rep.segs.map((s) => {
    let out = "", open = false;
    for (const [x, p] of s.w) {
      const flag = isWord(x) && p < (FUNC.has(x.trim()) ? tf : tc);
      if (flag && !open) { out += MARK_L; open = true; }
      else if (!flag && open) { out += MARK_R; open = false; }
      out += x;
    }
    if (open) out += MARK_R;
    return `${s.n}\n${s.from} --> ${s.to}\n${out.trim()}\n`;
  }).join("\n") + "\n";
}

export const stripMarks = (text) => String(text).split(MARK_L).join("").split(MARK_R).join("");

export const plainText = (rep) => rep.segs.map(segText).join("\n") + "\n";

export function lowconfText(deck, tc, tf, lang = "zh") {
  const t = L(lang);
  const low = deck.words.filter((w) => w.p < (w.f ? tf : tc)).sort((a, b) => a.p - b.p || a.ms - b.ms);
  const curTag = (c) => !c ? "" : c.s === "changed" ? t`  [当前:已变动]` : c.s === "edited" ? t`  [当前#${c.n}:该词已不在]` : t`  [当前#${c.n}]`;
  const out = [
    t`Linecue 低把握报告`,
    t`阈值:实词 < ${tc},虚词 < ${tf}(按「词」聚合,词的把握度 = 其中最低的 token)`,
    t`校对后的字幕:${deck.hasCur ? t`已提供(${deck.curCount} 条)——编号为校对后的字幕编号` : t`未提供——编号为原始转写编号`}`,
    t`常见错字表:${deck.ledgerCount} 条`,
    t`说明:置信度来自同一次转写(.srt 与 .whisper.json 同源),不是独立的第二遍结果;模型「很确定」的错字它抓不到,见 B 节。`,
    "",
    t`===== A. 低把握字词(按概率从低到高,共 ${low.length} 条)=====`,
  ];
  low.forEach((w, i) => out.push(t`${String(i + 1).padStart(3)}. ${T(w.ms)}  p=${w.p.toFixed(2)}  「${w.x}」${w.f ? t`(虚词)` : ""}  …${w.pre}[${w.x}]${w.post}…${curTag(w.c)}`));
  out.push("", t`===== B. 常见错字(不依赖置信度,共 ${deck.hits.length + deck.curHits.length} 处)=====`);
  if (!deck.ledgerCount) out.push(t`(未提供常见错字表)`);
  for (const h of deck.hits) {
    const st = h.c ? (h.c.s === "still" ? t`  [当前#${h.c.n} 仍是错误写法]` : h.c.s === "fixed" ? t`  [当前#${h.c.n} 已不含该写法]` : t`  [当前:已变动]`) : "";
    out.push(t`${T(h.ms)}  ${h.wrong} => ${h.right}  …${h.pre}[${h.wrong}]${h.post}…${st}`);
  }
  for (const h of deck.curHits) out.push(t`${T(h.ms)}  ${h.wrong} => ${h.right}  [当前#${h.n} 仍含] ${h.text}`);
  out.push("", t`===== C. 空隙与过短间隔(${deck.hasCur ? t`按校对后的字幕` : t`按原始转写`})=====`);
  for (const g of deck.gaps) out.push(t`${T(g.ms)}  ${g.kind === "long" ? t`空隙 ${(g.len / 1000).toFixed(2)} 秒` : t`间隔仅 ${g.len} 毫秒`}  (#${g.a} → #${g.b};前一条起于 ${T(g.aStart)})`);
  if (!deck.gaps.length) out.push(t`(无)`);
  const s = deck.lintSummary;
  out.push("", t`===== D. 字幕规范 =====`, t`${s.entries} 条 | 必须修改 ${s.ERR} | 建议查看 ${s.WARN} | 提示 ${s.INFO}  —— 明细见 .lint.txt`, "");
  return out.join("\n");
}

export function listenText(deck, tc, tf, lang = "zh") {
  const t = L(lang);
  const rows = inLang(lang).buildListen(deck, tc, tf);
  const out = [t`该听的时间点(按时间排序,共 ${rows.length} 条)`, t`实词 < ${tc},虚词 < ${tf};格式:时间码 | 类型 | 内容 | 建议`, ""];
  for (const r of rows) out.push(t`${T(r.ms)} | ${r.type} | ${r.content} | ${r.sug}`);
  return out.join("\n") + "\n";
}

// ------------------------------------------------------------------ zip (store only)
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tbl[n] = c >>> 0; }
  return tbl;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zipStore(files) {
  const enc = new TextEncoder(), d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const chunks = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

// ------------------------------------------------------------------ package
export function videoId(url) {
  const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/.exec(String(url || ""));
  return m ? m[1] : null;
}
const safe = (s) => String(s || "").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
export function packBase(job) {
  const vid = videoId(job.url);
  const title = safe(job.title).slice(0, 40);
  return [vid || job.id, title].filter(Boolean).join("_");
}

export function buildPack(job, work, { tc, tf, runDir, appDir, lang = "zh" }) {
  const t = L(lang);
  const g = getDeck(job, work, { runDir, appDir });
  if (!g) return null;
  const { rep, deck, inputs: inp, rawSrt } = g;
  const base = packBase(job);
  const base_ = rawSrt ? parseSrt(rawSrt).entries : [];
  const lintEntries = inp.cur ? parseSrt(inp.cur).entries : base_;
  const R = lintEntries.length ? lint(lintEntries, inp.cur ? base_ : null, parseLedger(inp.ledger)) : [];

  // info.txt
  let exeVer = null, exeDate = null;
  if (job.whisperExe) {
    exeVer = (/[\\/]bin[\\/](\d+\.\d+\.\d+)[\\/]/.exec(job.whisperExe) || [])[1] || null;
    try { exeDate = statSync(job.whisperExe).mtime.toISOString().slice(0, 10); } catch {}
  }
  const fmtDur = (s) => (s == null ? "?" : t`${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`);
  const info = [
    t`标题:    ${job.title || ""}`, t`来源:    ${job.url || job.upload || job.file || ""}${job.maxSeconds ? t`(只取开头 ${job.maxSeconds} 秒)` : ""}`, t`视频 ID: ${videoId(job.url) || t`(无)`}`,
    t`语言:    ${job.lang || ""}`, t`模型:    ${job.model || ""}`,
    t`引擎:    ${job.engine || ""}`,
    t`whisper.cpp 版本: ${exeVer || t`未知(该程序不报告版本号)`}${exeDate ? t`;程序文件日期 ${exeDate}` : ""}`,
    t`程序路径: ${job.whisperExe || t`(未记录)`}`,
    t`GPU:     ${job.gpu == null ? t`未记录` : job.gpu ? t`是${job.gpuName ? t`(${job.gpuName})` : ""}` : t`否(CPU)`}`,
    t`音频时长: ${fmtDur(rep.stats.audioSec)}`,
    t`转写用时: ${fmtDur(job.whisperSec)}(不含下载;含载入模型)`,
    t`DTW 逐字对齐: ${job.dtwPreset ? t`是(预设 ${job.dtwPreset},关闭 flash attention)${job.dtwTokens ? t`;${job.dtwTokens.withDtw}/${job.dtwTokens.total} 个 token 有 t_dtw` : ""}` : job.dtw ? t`已勾选,但此模型没有 DTW 预设,未使用` : t`否(.whisper.json 里 t_dtw 为 -1)`}`,
    t`任务总用时: ${job.finished && job.started ? fmtDur((job.finished - job.started) / 1000) : "?"}`,
    t`完成时间: ${job.finished ? new Date(job.finished).toISOString() : ""}`,
    "",
    t`低把握阈值: 实词 < ${tc},虚词 < ${tf};虚词表: ${inp.funcWords.join(t`、`)}`,
    t`校对后的字幕: ${inp.cur ? t`已提供(${deck.curCount} 条),报告里的编号为校对后的字幕编号` : t`未提供,报告里的编号为原始转写编号`}`,
    t`常见错字表: ${deck.ledgerCount} 条${inp.ledgerFrom ? t`(来源:${{ job: t`本任务上传`, default: t`默认错字表`, file: t`程序文件夹` }[inp.ledgerFrom]})` : ""}`,
    "",
    t`重要:.whisper.json 与 .srt 是同一次转写的产物,置信度来自同一次解码,`,
    t`      不是独立的第二遍结果;模型「很确定」的错字(如常见错字)置信度抓不到,所以另外按常见错字表查一遍。`,
    "",
    t`文件说明(文件名前缀 = ${base}):`,
    t`  .srt           干净字幕(原始转写,无标记)`,
    t`  .marked.srt    同一份字幕,低把握词用 ${MARK_L} ${MARK_R} 括起;校订完用复查页的「清除标记」`,
    t`  .txt           纯文本,一条字幕一行`,
    t`  .lowconf.txt   A 低把握词 · B 常见错字 · C 空隙 · D 字幕规范汇总`,
    t`  .listen.txt    以上合并、按时间排序的「该听的时间点」${inp.cur ? t`(含字幕规范问题)` : t`(未提供校对后的字幕,不含字幕规范问题)`}`,
    t`  .lint.txt      字幕规范检查:${inp.cur ? t`校对后的字幕` : t`原始转写 .srt`}(ERR = 必须修改,WARN = 建议查看)`,
    t`  .whisper.json  whisper.cpp 完整 JSON(每个 token 的概率)`,
    "",
  ].join("\n");

  const wj = join(work, "out.json");
  const files = [];
  if (rawSrt) files.push({ name: t`${base}.srt`, data: readFileSync(job.srt) });
  files.push(
    { name: t`${base}.marked.srt`, data: markedSrt(rep, tc, tf, inp.funcWords) },
    { name: t`${base}.txt`, data: plainText(rep) },
    { name: t`${base}.lowconf.txt`, data: lowconfText(deck, tc, tf, lang) },
    { name: t`${base}.listen.txt`, data: listenText(deck, tc, tf, lang) },
    { name: t`${base}.lint.txt`, data: lintText(R, lintEntries.length) + "\n" },
  );
  if (existsSync(wj)) files.push({ name: t`${base}.whisper.json`, data: readFileSync(wj) });
  files.push({ name: "info.txt", data: info });
  return { zip: zipStore(files), base, files };
}

// ------------------------------------------------------------------ audio
export function audioFile(work) {
  for (const [name, type] of [["audio.mp3", "audio/mpeg"], ["audio.m4a", "audio/mp4"], ["audio.wav", "audio/wav"]]) {
    const path = join(work, name);
    if (existsSync(path)) return { path, type };
  }
  return null;
}

export function serveRange(req, path, type) {
  const file = Bun.file(path);
  const size = file.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  const base = { "content-type": type, "accept-ranges": "bytes" };
  if (!m || (m[1] === "" && m[2] === "")) return new Response(file, { headers: base });
  let start, end;
  if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), { status: 206, headers: { ...base, "content-range": `bytes ${start}-${end}/${size}` } });
}

// ------------------------------------------------------------------ review page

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
function currentRows(all) {
  let r;
  if (tab === "all") r = all;
  else if (tab === "words") r = all.filter(x => x.type.indexOf("低把握") === 0).sort((x, y) => x.p - y.p || x.ms - y.ms);
  else if (tab === "known") r = all.filter(x => x.type === "常见错字");
  else if (tab === "gaps") r = all.filter(x => x.type === "空隙" || x.type === "间隙过短");
  else r = deck.lint.map(x => ({ key: "L|" + x.n + "|" + x.msg, ms: x.ms == null ? 0 : x.ms, type: x.sev, pl: x.pl,
    content: (x.n ? "#" + x.n + "  " : "") + lintZh(x.msg), sug: "" }));
  return hideDone ? r.filter(x => !review[x.key]) : r;
}
const SEV = {ERR: "必须修改", WARN: "建议查看", INFO: "提示"};
const TYPE_CLS = {"低把握实词":"t1","低把握虚词":"t2","常见错字":"t3","空隙":"t4","间隙过短":"t4","字幕规范":"t5","ERR":"t3","WARN":"t5","INFO":"t6"};

function chip(cls, html) { return '<span class="chip ' + cls + '">' + html + '</span>'; }
function drawStatus(all) {
  const done = all.filter(x => review[x.key]).length;
  const pct = all.length ? Math.round(100 * done / all.length) : 100;
  let h = "";
  if (deck.hasCur) {
    h += chip("ok", "校对后的字幕 " + esc(inputs.curName || "已提供") + " · " + deck.curCount + " 条" +
      (inputs.curSavedAt ? " · " + new Date(inputs.curSavedAt).toLocaleString() : ""));
  } else {
    h += chip("warn", "未提供校对后的字幕 · 编号是原始转写的编号");
  }
  if (deck.ledgerCount) h += chip("ok", "常见错字表 " + deck.ledgerCount + " 条" +
    (inputs.ledgerFrom ? "(" + ({job:"本任务",default:"默认",file:"程序文件夹"})[inputs.ledgerFrom] + ")" : ""));
  h += chip("dim", "实词 &lt; " + tcv().toFixed(2) + " · 虚词 &lt; " + tfv().toFixed(2));
  h += chip(deck.lintSummary.ERR ? "bad" : "dim", "必须修改 " + deck.lintSummary.ERR + " · 建议查看 " + deck.lintSummary.WARN);
  $("chips").innerHTML = h;
  $("pgt").textContent = "已处理 " + done + " / " + all.length + "(" + pct + "%)";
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
    words: all.filter(r => r.type.indexOf("低把握") === 0).length,
    known: all.filter(r => r.type === "常见错字").length,
    gaps: all.filter(r => r.type === "空隙" || r.type === "间隙过短").length,
    lint: deck.lint.length
  };
  document.querySelectorAll(".tab").forEach(b => {
    b.textContent = b.dataset.l + " " + c[b.dataset.t];
    b.classList.toggle("on", b.dataset.t === tab);
    b.style.display = (c[b.dataset.t] || b.dataset.t === tab || b.dataset.t === "all") ? "" : "none";
  });
  $("tcv").textContent = tcv().toFixed(2);
  $("tfv").textContent = tfv().toFixed(2);
  $("mk").href = "/dl/" + ID + "?mark=1&" + q();
  $("pk").href = "/pack/" + ID + "?" + q();
  drawStatus(all);
  rows = currentRows(all);
  $("list").innerHTML = rows.length ? rows.map((r, i) => {
    const st = review[r.key] || "";
    return '<div class="r ' + st + (i === sel ? " sel" : "") + '" data-i="' + i + '"><button class="pl" data-i="' + i + '" title="播放这一段(前后各多 1.5 秒)">▶</button>' +
    '<a class="tcl" data-i="' + i + '" title="从这里开始连续播放">' + clock(r.ms) + '</a>' +
    '<span class="ty ' + (TYPE_CLS[r.type] || "") + '">' + esc(SEV[r.type] || r.type) + '</span>' +
    '<div class="ct">' + body(r) + '</div>' +
    '<div class="mk"><button class="m ok' + (st === "done" ? " on" : "") + '" data-i="' + i + '" data-s="done" title="已处理">✓</button>' +
    '<button class="m sk' + (st === "skip" ? " on" : "") + '" data-i="' + i + '" data-s="skip" title="忽略(没问题)">✕</button></div></div>';
  }).join("") : '<div class="empty">' + (hideDone && all.length ? "这一类已全部处理 🎉" : "这一类没有条目。") + '</div>';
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
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => { tab = b.dataset.t; draw(); }));
$("hd").addEventListener("change", () => { hideDone = $("hd").checked; draw(); });
function onT() { touchedT = true; $("svt").style.display = ""; draw(); }
$("tc").addEventListener("input", onT);
$("tf").addEventListener("input", onT);
$("svt").addEventListener("click", async () => {
  await post({ tc: tcv(), tf: tfv() });
  $("svt").style.display = "none"; toast("已设为此任务的默认把握度");
});
document.addEventListener("click", e => { const d = $("more"); if (d && d.open && !d.contains(e.target)) d.open = false; });

async function load(first) {
  const r = await fetch("/api/deck/" + ID);
  if (!r.ok) { $("list").innerHTML = '<div class="empty">无法载入数据。</div>'; return; }
  const j = await r.json();
  deck = j.deck; inputs = j.inputs || {}; review = j.review || {};
  if (!touchedT && j.defaults) { $("tc").value = j.defaults.tc; $("tf").value = j.defaults.tf; }
  if (!$("ledger").dataset.touched) $("ledger").value = inputs.ledger || "";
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
  h1{font-size:17px;margin:2px 0 2px;font-weight:600;word-break:break-word}
  .sub{color:var(--dim);font-size:12px}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
  .chip{font-size:12px;border:1px solid var(--line);border-radius:12px;padding:2px 9px;color:var(--dim)}
  .chip.ok{color:var(--ok);border-color:var(--ok)}.chip.warn{color:var(--warn);border-color:var(--warn)}.chip.bad{color:var(--err);border-color:var(--err)}
  .pg{display:flex;align-items:center;gap:10px;margin-top:8px;font-size:12px;color:var(--dim)}
  .pgbar{flex:1;height:5px;background:var(--field);border-radius:3px;overflow:hidden}
  .pgbar i{display:block;height:100%;width:0;background:var(--ok);transition:width .3s}
  .abar{margin-top:8px}
  audio{width:100%;height:34px;display:block}
  .noaud{margin-top:8px;font-size:12px;color:var(--warn)}
  .ctl{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:13px;color:var(--dim)}
  .ctl input[type=range]{width:120px;accent-color:var(--acc);vertical-align:middle}
  .ctl .sv{background:transparent;border:1px solid var(--acc);color:var(--acc);border-radius:12px;padding:2px 9px;font:inherit;font-size:12px;cursor:pointer}
  .ctl label.hd{display:flex;gap:5px;align-items:center;cursor:pointer}
  .dl{display:flex;gap:8px;align-items:center;margin-left:auto}
  .pri{background:var(--acc);color:var(--onacc);text-decoration:none;font-weight:600;border-radius:7px;padding:7px 14px;font-size:13px}
  details.more{position:relative}
  details.more>summary{list-style:none;cursor:pointer;border:1px solid var(--line);border-radius:7px;padding:6px 10px;color:var(--fg);font-size:13px}
  details.more>summary::-webkit-details-marker{display:none}
  .menu{position:absolute;right:0;top:34px;z-index:9;background:var(--card);border:1px solid var(--line);border-radius:8px;min-width:170px;padding:4px;box-shadow:0 6px 24px #0008}
  .menu a{display:block;padding:9px 12px;color:var(--fg);text-decoration:none;font-size:13px;border-radius:5px}
  .menu a:hover{background:var(--hover)}
  .tabs{display:flex;gap:6px;margin-top:10px;overflow-x:auto;padding-bottom:2px}
  .tab{background:transparent;border:1px solid var(--line);color:var(--dim);border-radius:18px;padding:5px 12px;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
  .tab.on{border-color:var(--acc);color:var(--acc);background:var(--sel)}
  details.sec{max-width:980px;margin:12px auto 0;padding:0 20px}
  details.sec>summary{cursor:pointer;color:var(--acc);font-size:13px;font-weight:600}
  .box{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;margin-top:8px;font-size:13px;color:var(--dim)}
  .box textarea{width:100%;min-height:90px;background:var(--field);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:8px;font:13px/1.5 var(--mono)}
  .box button{background:var(--acc);color:var(--onacc);border:0;border-radius:6px;padding:8px 14px;font:600 13px/1 var(--sans);cursor:pointer;margin-top:8px}
  .box button.g{background:transparent;color:var(--dim);border:1px solid var(--line)}
  .box .row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:6px}
  .wrap{max-width:980px;margin:0 auto;padding:4px 20px}
  .r{display:grid;grid-template-columns:34px 82px ${lang === "en" ? 132 : 84}px 1fr auto;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);align-items:start}
  .r.done .ct,.r.skip .ct{opacity:.45}
  .r.done .ct{text-decoration:line-through;text-decoration-color:var(--ok)}
  .pl{width:30px;height:30px;border-radius:50%;border:1px solid var(--acc);background:transparent;color:var(--acc);font-size:12px;cursor:pointer;padding:0}
  .pl:hover{background:var(--acc);color:var(--onacc)}
  .tcl{color:var(--acc);font:13px var(--mono);cursor:pointer;padding-top:4px}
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
  .m.ok.on{background:var(--ok);border-color:var(--ok);color:var(--onacc)}
  .m.sk.on{background:var(--dim);border-color:var(--dim);color:var(--onacc)}
  .empty{color:var(--dim);padding:30px 0;text-align:center}
  #toast{bottom:84px}
  @media (max-width:640px){
    .keys{display:none}
    .top{position:static;padding:10px 14px}
    .wrap,details.sec{padding-left:14px;padding-right:14px}
    body{padding-bottom:96px}
    .abar{position:fixed;left:0;right:0;bottom:0;z-index:10;background:var(--card);border-top:1px solid var(--line);padding:8px 10px;margin:0}
    .tabs{position:sticky;top:0;z-index:6;background:var(--bg);padding:8px 0;margin-top:8px}
    .r{grid-template-columns:44px 1fr auto;gap:6px 10px}
    .r .pl{width:44px;height:44px;font-size:15px;grid-row:1 / span 2}
    .r .tcl{grid-column:2;padding-top:2px;font-size:14px}
    .r .ty{grid-column:3;grid-row:1;margin-top:0}
    .r .ct{grid-column:2 / -1}
    .r .mk{grid-column:2 / -1;gap:10px}
    .m{width:48px;height:40px;font-size:17px}
    .dl{margin-left:0;width:100%}
    .pri{flex:1;text-align:center;padding:11px}
    .ctl input[type=range]{width:100px}
    #toast{bottom:110px}
  }
`, body: t`<div class="top"><div class="in">
  <span class="sub">${esc(job.engine || "")}</span>
  <h1>${esc(job.title || job.id)}</h1>
  <div class="head">
    <div class="chips" id="chips" style="margin-top:0"><span class="chip dim">载入中…</span></div>
    <div class="pg"><span id="pgt"></span><div class="pgbar"><i id="pgb"></i></div></div>
  </div>
  <div class="abar">${hasAudio ? t`<audio id="a" controls preload="metadata" src="/audio/${esc(job.id)}"></audio>`
             : t`<div class="noaud">没有保留音频,无法在这里试听;请按时间码到原视频里听。</div>`}</div>
  <div class="ctl">
    <label>实词 <input id="tc" type="range" min="0.1" max="${MAX_T}" step="0.05" value="${T_CONTENT}"> <b id="tcv"></b></label>
    <label>虚词 <input id="tf" type="range" min="0.05" max="${MAX_T}" step="0.05" value="${T_FUNC}"> <b id="tfv"></b></label>
    <button class="sv" id="svt" type="button" style="display:none">设为此任务默认</button>
    <label class="hd"><input type="checkbox" id="hd"> 隐藏已处理</label>
    <span class="keys" title="键盘快捷键"><kbd>J</kbd>/<kbd>K</kbd> 上下 · <kbd>空格</kbd> 播放 · <kbd>D</kbd> 已处理 · <kbd>X</kbd> 忽略</span>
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
  <div class="tabs">
    <button class="tab" data-t="all" data-l="总清单"></button>
    <button class="tab" data-t="words" data-l="低把握词"></button>
    <button class="tab" data-t="known" data-l="常见错字"></button>
    <button class="tab" data-t="gaps" data-l="空隙/间隔"></button>
    <button class="tab" data-t="lint" data-l="字幕规范"></button>
  </div>
</div></div>
<details class="sec"><summary>补充文件:校对后的字幕 / 常见错字表</summary>
  <div class="box">
    <div><b>校对后的字幕(.srt)</b>:上传后,所有条目会按<b>开始时间</b>映射到当前编号和当前文字;映射不到的标「已变动」。
      <div class="row"><input type="file" id="curf" accept=".srt,.txt"> <span id="curname"></span>
      <button class="g" id="nocur" type="button">移除校对后的字幕</button></div></div>
    <div style="margin-top:12px"><b>常见错字表</b>:每行 <code>错误=&gt;正确</code>,<code>#</code> 开头为注释。
      <textarea id="ledger" placeholder="在见=>再见"></textarea>
      <div class="row"><label><input type="checkbox" id="dflt"> 同时设为所有任务的默认常见错字表</label></div></div>
    <button id="apply" type="button">应用</button>
    <div style="margin-top:6px">只保存到这个任务里,不会改动任何已有的字幕文件。</div>
  </div>
</details>
<details class="sec"><summary>清除标记</summary>
  <div class="box">选择带 ‹‹ ›› 标记的 .srt,一键去掉标记并另存(在你自己的浏览器里完成,不上传)。
    <div class="row"><input type="file" id="stripf" accept=".srt,.txt"> <span id="stripmsg"></span></div></div>
</details>
<div class="wrap" id="list"></div>
<div id="toast"></div>
${script(lang)}` });
}
const script = pageScript("report", lintZh.toString() + "\n" + buildListen.toString() + "\n" + ESC_JS + "\n" + CLIENT_BODY);
