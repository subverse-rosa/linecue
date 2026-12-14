// pack.js — what a job gives to download: the .srt with marks, the text files, and all of it in one zip.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { L } from "../i18n.js";
import { DEFAULT_FUNC, MARK_L, MARK_R, T_CONTENT, T_FUNC, getDeck, inLang, isWord, parseLedger, segText } from "../lowconf.js";
import { T, lint, lintText, parseSrt } from "../subtitles.js";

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

const plainText = (rep) => rep.segs.map(segText).join("\n") + "\n";

function lowconfText(deck, tc, tf, lang = "zh") {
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

function listenText(deck, tc, tf, lang = "zh") {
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
function zipStore(files) {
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
function videoId(url) {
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
