// subtitles.js — reading an .srt, and the subtitle rules. The server, the subtitle editor and the
// editor on its own (editor-standalone.html) use the same code, so it needs nothing else: the
// editor's page gets these functions as source (editor.js), and so must not lean on an import.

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

// What lint says about a subtitle, without the subtitle's own words: for where they are shown anyway.
export function withoutText(said, text) {
  for (const l of text.split("\n")) if (l && said.endsWith(":" + l)) return said.slice(0, -l.length - 1);
  return said;
}
