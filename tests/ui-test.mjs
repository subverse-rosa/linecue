// bun tests/ui-test.mjs — the pages share one look (ui.js): no page brings its own copy of the
// colours, the escaping function or the page shell, and every CSS variable used exists.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BASE_CSS, COLORS, ESC_JS, esc } from "../ui.js";
import { pageShell } from "../webapp.js";

let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const PAGES = ["webapp.js", "yt-srt-server.js", "settings.js", "devices.js", "i18n.js", "lowconf.js", "subtitles.js", "editor.js",
  ...readdirSync(join(import.meta.dir, "..", "server")).map((f) => "server/" + f)];
const defined = new Set([...BASE_CSS.matchAll(/--([\w-]+):/g)].map((m) => m[1]));
const hex = new Map(Object.entries(COLORS).map(([k, v]) => [v.toLowerCase(), k]));

for (const f of PAGES) {
  const text = readFileSync(join(import.meta.dir, "..", f), "utf8");
  text.split(/\r?\n/).forEach((line, i) => {
    const at = `${f}:${i + 1}`;
    for (const m of line.matchAll(/#[0-9a-f]{6}(?:[0-9a-f]{2})?\b/gi)) {
      const k = hex.get(m[0].toLowerCase());
      ok(`${at}: ${m[0]} is in ui.js`, !k, `write var(--${k})`);
    }
    ok(`${at}: no own :root colours`, !/:root\s*\{/.test(line));
    ok(`${at}: no own esc()`, !/(function esc\(|\besc = \()/.test(line));
    // the security policy (guard.js) lets no script run from inside a page
    ok(`${at}: no script inside the page`, !/\son[a-z]+=\\?["']|<script>|javascript:/.test(line.replace(/^\s*\/\/.*/, "").replace("return inside ? `<script>${s.body}</script>`", "")), "use pageScript (webapp.js) and data-... with a listener");
    // "font:600 13px/1 inherit" is not valid CSS: the browser drops the whole rule
    ok(`${at}: font shorthand`, !/font:[^;}"]*\d[^;}"]*\binherit/.test(line));
  });
  ok(`${f}: page shell`, (text.match(/<!doctype html>/gi) || []).length === (f === "webapp.js" ? 2 : 0), "use pageShell (webapp.js)");
  const own = new Set([...text.matchAll(/--([\w-]+)(?=:|"\s*,)/g)].map((m) => m[1]));      // set by the page itself
  for (const m of text.matchAll(/var\(--([\w-]+)/g)) ok(`${f}: --${m[1]} exists`, defined.has(m[1]) || own.has(m[1]));
}

ok("esc", esc(`<a href="x">'&'`) === "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;" && esc(null) === "" && esc(0) === "0");
ok("esc for pages is the same", new Function(ESC_JS + "; return esc(`<\"&'>`)")() === esc(`<"&'>`));
const page = pageShell({ lang: "en", title: "</title><script>", body: "x" });
ok("shell escapes the title", page.includes("<title>&lt;/title&gt;&lt;script&gt;</title>"));
ok("shell has the bar and manifest", page.includes('class="ab"') && page.includes("manifest.webmanifest"));
const alone = pageShell({ lang: "en", title: "x", body: "x", standalone: true });
ok("standalone has neither", !alone.includes('class="ab"') && !alone.includes('href="/'));

console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
