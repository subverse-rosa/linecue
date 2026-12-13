// Interface language: Chinese (as written in the code) or English (i18n-en.js).
//
// The Chinese text stays in the code. For English, every "run" of fixed text — a stretch with
// Chinese in it and no quote, backtick, < > { } or line break — is looked up in i18n-en.tsv and
// replaced. Only fixed text is touched, never data:
//   • page templates use the tag   L(lang)`...${value}...`  (values pass through as they are)
//   • browser scripts kept as plain strings go through  localize(src, lang)  once per language
//   • runtime messages use the same tag:  L(lang)`找不到这个文件:${p}`
// A run with no entry stays Chinese; scripts/i18n-check.mjs lists those.
// Keys are written as in the source. Where the source has \\ (a backslash inside a JS string),
// the running text has one backslash, so a lookup also tries the doubled form.
// A space at either end of an English entry is written ␣ in the file.
import { readFileSync } from "node:fs";

export const EN = loadTable(readFileSync(new URL("./i18n-en.tsv", import.meta.url), "utf8"));
export function loadTable(text) {
  const t = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    if (!line || line === "#" || line.startsWith("# ")) continue;
    const i = line.indexOf("\t");
    // A space at either end of the English is written ␣ (editors strip trailing spaces); ∅ = nothing.
    if (i > 0) t[line.slice(0, i).trim()] = line.slice(i + 1) === "∅" ? "" : line.slice(i + 1).replace(/^␣|␣$/g, " ");
  }
  return t;
}
function look(core) {
  const v = EN[core];
  if (v !== undefined || !core.includes("\\")) return v;
  const w = EN[core.replace(/\\/g, "\\\\")];
  return w === undefined ? undefined : w.replace(/\\\\/g, "\\");
}

export const LANGS = ["zh", "en"];
const RUN = /[^"'`<>{}\n]*[　-〿一-鿿＀-￯][^"'`<>{}\n]*/g;

// punct: also translate runs that are only punctuation (、。，「」). The template tag sets it, since
// its static text is page text; whole scripts leave them alone, because there "。" and "，" are
// often data (a lint looking for 。, the comma used to join two subtitles). 「」 are always translated.
const caches = [new Map(), new Map()];
export function localize(src, lang, punct = false) {
  if (lang !== "en" || !src) return src;
  const cache = caches[punct ? 1 : 0];
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  // Bun writes non-ASCII as \uXXXX when it turns a function back into source (fn.toString()),
  // so put the characters back first; an escaped backslash before the u is left alone.
  const plain = String(src).replace(/(?<!\\)((?:\\\\)*)\\u([0-9A-Fa-f]{4})(?:\\u(d[c-f][0-9a-f]{2}))?/gi, (m, bs, h, lo) => {
    const c = parseInt(h, 16);
    if (c >= 0xd800 && c <= 0xdbff && lo) return bs + String.fromCharCode(c, parseInt(lo, 16));   // a surrogate pair (emoji)
    const ok = c >= 0xa0 && c !== 0x2028 && c !== 0x2029 && (c < 0xd800 || c > 0xdfff);
    return ok ? bs + String.fromCharCode(c) + (lo ? "\\u" + lo : "") : m;
  }).replace(/(?<!\\)((?:\\\\)*)\\u\{([0-9A-Fa-f]{1,6})\}/g, (m, bs, h) => {   // \u{1f389}
    const c = parseInt(h, 16);
    return c >= 0xa0 && c <= 0x10ffff && c !== 0x2028 && c !== 0x2029 ? bs + String.fromCodePoint(c) : m;
  });
  const out = plain.replace(RUN, (run) => {
    const core = run.trim();
    if (!punct && !/[一-鿿「」]/.test(core)) return run;   // 「」 are only ever display quotes
    const v = look(core);
    if (v === undefined) return run;
    const lead = run.slice(0, run.indexOf(core)), trail = run.slice(run.indexOf(core) + core.length);
    // Chinese needs no spaces, English does; don't double one the source already has.
    let e = v;
    if (lead && e.startsWith(" ")) e = e.trimStart();
    if (trail && e.endsWith(" ")) e = e.trimEnd();
    return (/^[).,;:!?]/.test(e) ? "" : lead) + e + trail;
  });
  if (cache.size < 5000) cache.set(src, out);
  return out;
}

// Template tag. A static piece followed by ${...} is looked up with a trailing "$" first (in a
// template the run reaches up to the "{", and that is how such keys were taken), then without it
// (for text first written as "..." + value).
const tags = new Map();
export function L(lang) {
  if (lang !== "en") return plain;
  return (strings, ...vals) => {
    let parts = tags.get(strings);
    if (!parts) {
      parts = strings.map((s, i) => {
        if (i === strings.length - 1) return localize(s, "en", true);
        const x = localize(s + "$", "en", true);
        return localize(x.endsWith("$") ? x.slice(0, -1) : x, "en", true);
      });
      tags.set(strings, parts);
    }
    let out = parts[0];
    for (let i = 0; i < vals.length; i++) out += String(vals[i]) + parts[i + 1];
    return out;
  };
}
function plain(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += String(vals[i]) + strings[i + 1];
  return out;
}

// config "lang": "zh" or "en" fixes the language; "auto" follows the browser (pages) and the
// system locale (MCP answers, console). New installs get "auto"; no setting = an install from
// before there was a choice = "zh".
// Request language: the 中文/EN switch's cookie, then config "lang".
export function pickLang(req, cfgLang) {
  const m = /(?:^|;\s*)ytsrt_lang=(zh|en)\b/.exec(req.headers.get("cookie") || "");
  if (m) return m[1];
  if (LANGS.includes(cfgLang)) return cfgLang;
  return cfgLang === "auto" ? defaultLang(req.headers.get("accept-language") || "") : "zh";
}
export function defaultLang(acceptLanguage) {
  const first = String(acceptLanguage).split(",")[0].trim().toLowerCase();
  return first.startsWith("zh") ? "zh" : "en";
}
// Language for things with no request (MCP, console): config "lang"; "auto" = the system locale.
export function systemLang(cfgLang) {
  if (LANGS.includes(cfgLang)) return cfgLang;
  if (cfgLang !== "auto") return "zh";
  let loc = "";
  try { loc = Intl.DateTimeFormat().resolvedOptions().locale || ""; } catch {}
  return defaultLang(process.env.LANG || loc);
}

// The 中文 / EN switch in the top bar, whose script sets the cookie and reloads.
export function langSwitch(lang, cls = "lang") {
  const other = lang === "en" ? "zh" : "en";
  return `<a class="${cls}" href="#" data-lang="${other}" title="${lang === "en" ? "切换到中文" : "Switch to English"}">` +
    `${lang === "en" ? "中文" : "EN"}</a>`;
}

// For browser code that shows messages coming from the server (job errors, hints): the same
// lookup, done in the browser on those strings only.
export function clientLocalizer(lang) {
  if (lang !== "en") return "const tx = (s) => s;";
  return "const TX = " + JSON.stringify(EN) + ";\n" +
    "const txLook = " + look.toString().replace(/\bEN\b/g, "TX") + ";\n" +
    "const tx = (s) => String(s == null ? '' : s).replace(" + RUN.toString() + ", (r) => { const c = r.trim(); const v = txLook(c); " +
    "return v === undefined ? r : r.slice(0, r.indexOf(c)) + v + r.slice(r.indexOf(c) + c.length); });";
}
