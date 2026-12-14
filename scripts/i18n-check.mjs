// Check the English interface table (i18n-en.tsv) against the code:
//   bun scripts/i18n-check.mjs
// Lists Chinese text in the code with no English entry, entries no code uses, duplicate entries,
// and English that would break the page (quotes, backticks, < > { }). Exit code 1 if any.
// Chinese that is data, not interface text (word lists, regexes, lint codes), is in KEEP.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["yt-srt-server.js", "editor.js", "lowconf.js", "subtitles.js", "mcp/mcp.js", "webapp.js", "settings.js", "config.js", "devices.js", "ui.js", "errors.js",
  ...readdirSync(join(ROOT, "server")).map((f) => "server/" + f)];
const RUN = /[^"'`<>{}\n]*[　-〿一-鿿＀-￯][^"'`<>{}\n]*/g;
const CJK = /[　-〿一-鿿＀-￯]/;
// Runs that are code or data and must stay as they are.
const KEEP = [
  /REPLY = \//, /\.test\(|\.replace\(|\.exec\(/, /^(dash dialogue|half-width|only a filler)/,
  /^(这个|那个|那|的|了|是|也|就|一|然后|所以|我们|他们)$/,          // DEFAULT_FUNC, the function-word list
  /^－$/, /^(job_id|ok: |说明:|低把握词: sum|\)\), 说明:)/,         // object keys of MCP answers
  /^\$\{/, /^中文$/,                                                   // the language switch label
  /^连不上 Linecue$/, /^运行 Linecue 的电脑可能/, /^重试 · Retry$/,              // webapp.js offline page: both languages at once
];

const raw = readFileSync(join(ROOT, "i18n-en.tsv"), "utf8").split(/\r?\n/);
const table = new Map(), problems = [];
raw.forEach((line, i) => {
  if (!line || line === "#" || line.startsWith("# ")) return;
  const k = line.indexOf("\t");
  if (k <= 0) { problems.push(`i18n-en.tsv:${i + 1}: no tab`); return; }
  const zh = line.slice(0, k).trim(), en = line.slice(k + 1);
  if (table.has(zh)) problems.push(`i18n-en.tsv:${i + 1}: duplicate entry ${zh}`);
  if (/['"`<>{}]/.test(en.replace(/&lt;|&gt;/g, ""))) problems.push(`i18n-en.tsv:${i + 1}: English contains ' " \` < > { }: ${en}`);
  if (/\s$/.test(en) || /^\s/.test(en)) problems.push(`i18n-en.tsv:${i + 1}: write edge spaces as ␣`);
  table.set(zh, en);
});

const used = new Set(), missing = [];
for (const f of FILES) {
  readFileSync(join(ROOT, f), "utf8").split(/\r?\n/).forEach((line, i) => {
    const s = line.trimStart();
    if (s.startsWith("//") || s.startsWith("*")) return;
    const code = line.replace(/\s\/\/\s.*$/, "");
    for (const m of code.matchAll(RUN)) {
      const run = m[0].trim();
      if (!CJK.test(run)) continue;
      if (table.has(run)) { used.add(run); continue; }
      if (KEEP.some((re) => re.test(run))) continue;
      missing.push(`${f}:${i + 1}: ${run}`);
    }
  });
}
const unused = [...table.keys()].filter((k) => !used.has(k));

const show = (title, list) => { if (list.length) { console.log(`${title} (${list.length}):`); for (const x of list) console.log("  " + x); } };
show("problems in i18n-en.tsv", problems);
show("Chinese with no English entry", missing);
show("entries no code uses", unused);
console.log(`${table.size} entries, ${used.size} used`);
process.exit(problems.length || missing.length ? 1 : 0);
