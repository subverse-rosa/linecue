// bun tests/subtitles-test.mjs — the subtitle rules (lint in subtitles.js): which hold for which language.
import { lint, lintZh, parseSrt, textLang } from "../subtitles.js";
import { inLang, loadReview } from "../lowconf.js";
import { localize } from "../i18n.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
// one entry per text, 3 s each unless a length is given
const cues = (...texts) => { let at = 0; return texts.map((x, i) => { const [t, ms = 3000] = [].concat(x), e = { id: i + 1, start: at, end: at + ms, lines: t.split("\n") }; at = e.end; return e; }); };
const says = (...texts) => lint(cues(...texts), null, []).map((r) => r.sev + " " + r.msg);
const lang = (t) => textLang(cues(t));

ok("language", lang("Hello there") === "" && lang("Привет, как дела") === "" && lang("你好,世界") === "zh" && lang("こんにちは世界") === "ja" && lang("안녕하세요") === "ko" && lang("") === "");
ok("language: Chinese with English terms, or with both", lang("这个 Transformer 架构用的是 attention") === "zh" && lang("我们今天要谈的是记忆\nToday we will talk about memory") === "zh");
ok("language: English with a Chinese word", lang("The word 道 is hard to translate, and it has been translated in many ways") === "");

const line = "So, what is it \"good\" for? It's a question, isn't it, that we ask every day.";
ok("English: ordinary lines are fine", says(line, "Yes.", "- Who's there?\n- It's me,").length === 0, says(line, "Yes.", "- Who's there?\n- It's me,").join(" | "));
ok("English: too long for two lines", says("word ".repeat(17).trim()).length === 0 && /^WARN text length 99>84/.test(says("word ".repeat(20).trim())[0]));
ok("English: too short", /0\.70s <0\.8s/.test(says([line, 700])[0]) && says([line, 900]).length === 0);
ok("Japanese: 36 characters", says("これは長い".repeat(7)).length === 0 && /^WARN text length 40>36/.test(says("これは長い".repeat(8))[0]));
ok("every language: three lines, overlap, spaces", says("a b\nc d\ne f")[0] === "ERR >2 lines" && says(" hello there").includes("WARN leading/trailing space")
  && lint([{ id: 1, start: 0, end: 3000, lines: ["hello"] }, { id: 2, start: 2000, end: 5000, lines: ["there"] }], null, []).some((r) => r.msg === "overlap 1000ms"));

const zh = says("这是一条很长很长很长很长很长很长很长很长很长很长很长的字幕", "好的。", "今天天气不错,", ["今天天气不错", 900], ["谢谢", 900]);
for (const want of [/^ERR line width 29>26/, /^WARN period inside/, /^WARN half-width punct|^WARN entry ends with comma/, /^WARN 0\.90s <1\.2s/, /^INFO short speaker-reply 0\.90s/])
  ok("Chinese: " + want, zh.some((m) => want.test(m)), zh.join(" | "));

// every finding has its words on the page, in both languages
for (const m of [...zh, ...says("word ".repeat(20).trim(), [line, 700])].map((x) => x.replace(/^\w+ /, ""))) {
  const z = lintZh(m);
  ok("in Chinese: " + m, /[\u4e00-\u9fff]/.test(z) && !/\$\d/.test(z), z);
}
const en = new Function("return (" + localize(lintZh.toString(), "en") + ")")();
ok("in English", en("text length 99>84: will not fit two lines") === "99 characters, more than 84: too long for two lines" && en("0.70s <0.8s (not a speaker-reply)") === "shown for only 0.70 s (< 0.8 s)", en("0.70s <0.8s (not a speaker-reply)"));
ok("a file", parseSrt("1\n00:00:00,000 --> 00:00:01,000\nHi\n").entries.length === 1);

// the Review page tells its lists apart by the first letter of a finding's key, in either language
for (const l of ["zh", "en"]) {
  const deck = { hasCur: true, words: [{ ms: 1, x: "a", p: 0.1, pre: "", post: "" }], hits: [{ ms: 2, wrong: "a", right: "b", pre: "", post: "" }], curHits: [{ ms: 3, n: 1, wrong: "a", right: "b", text: "a" }],
    gaps: [{ ms: 4, kind: "long", len: 2000, a: 1, b: 2, aStart: 0 }], lint: [{ n: 1, ms: 5, sev: "ERR", msg: ">2 lines", text: "a" }] };
  const keys = inLang(l).buildListen(deck, 0.5, 0.2).map((r) => r.key[0]).join("");
  ok("findings keep their letter: " + l, keys === "wkcgl", keys);
}
const dir = mkdtempSync(join(tmpdir(), "yt-srt-marks-"));
writeFileSync(join(dir, "review.json"), '{"L|1|>2 lines":"done","w|1|a":"skip"}');
ok("marks from before 2026-12-14 still count", JSON.stringify(loadReview(dir)) === '{"l|1|>2 lines":"done","w|1|a":"skip"}', JSON.stringify(loadReview(dir)));
rmSync(dir, { recursive: true, force: true });

console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
