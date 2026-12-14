// webapp.js — what lets a browser install Linecue as an app (its own window and icon).
// Chrome and Edge offer "Install" for a page that links a web app manifest with 192 and 512 px
// icons, but only on a secure origin: http://localhost, or https (on another device over
// Tailscale: `tailscale serve`, see docs/GUIDE.md). Plain http to a LAN or Tailscale address still works
// as a web page; it is only not installable.
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { L, LANGS, localize, langSwitch } from "./i18n.js";
import { BASE_CSS, COLORS, esc } from "./ui.js";

const THEME = COLORS.bg;
const DIR = join(import.meta.dir, "icons");
const FILES = new Set(["favicon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]);

// Tags for a page's <head>. The manifest carries the language in its address, because browsers
// fetch it without cookies.
export function appHead(lang) {
  const l = lang === "en" ? "en" : "zh";
  return `<link rel="manifest" href="/manifest.webmanifest?lang=${l}">
<meta name="theme-color" content="${THEME}">
<link rel="icon" type="image/png" href="/icons/favicon.png">
<link rel="apple-touch-icon" href="/icons/icon-192.png">`;
}

export function manifest(lang) {
  const l = lang === "en" ? "en" : "zh";
  return {
    id: "/",
    name: "Linecue",
    short_name: "Linecue",
    description: localize("YouTube 或本地影音转字幕,带审阅与字幕编辑器", l, true),
    lang: l === "en" ? "en" : "zh-CN",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME,
    theme_color: THEME,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // "Share -> Linecue" on a phone (Android: Chrome, Edge) once it is installed. The service worker below takes it.
    share_target: { action: "/share", method: "POST", enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "file", accept: ["video/*", "audio/*"] }] } },
    shortcuts: [{ name: localize("字幕编辑器", l, true), url: "/editor", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] }],
  };
}

// ---- page scripts ----
// Every script is a file of its own, /static/<name>.<lang>.js, because the pages' security policy
// (guard.js) lets none run from inside the HTML: text that slips into a page cannot act. Call this
// once per script when the module loads, so all of them are there from the start. `?v=` changes
// with the content, so a browser may keep a file for good and still gets the new one after an update.
// -> a function (lang, inside) giving the tag; inside: the script itself, for the standalone editor.
const SCRIPTS = new Map();     // "settings.en.js" -> { body, v }
export function pageScript(name, source, { punct = false } = {}) {
  for (const lang of LANGS) {
    const body = localize(source, lang, punct);
    SCRIPTS.set(`${name}.${lang}.js`, { body, v: createHash("sha256").update(body).digest("hex").slice(0, 12) });
  }
  return (lang, inside = false) => {
    const file = `${name}.${lang === "en" ? "en" : "zh"}.js`, s = SCRIPTS.get(file);
    return inside ? `<script>${s.body}</script>` : `<script src="/static/${file}?v=${s.v}"></script>`;
  };
}

// ---- the top bar every page shares ----
// Links to the app's pages, a running-jobs counter, the notification bell and the language switch.
// Its script also registers the service worker (offline page, notifications) and, while any
// Linecue page is open, notifies once per job when it finishes or fails, and puts the number of
// running + queued jobs on the app icon. Notifications and the worker need a secure origin
// (localhost or https); elsewhere the bell stays hidden.
//
// News comes over one connection to /api/events (server/events.js). Browsers allow only six
// connections to one http address, shared by all tabs, so a tab that is not being looked at
// closes its own; if notifications are on (or it is the installed app), one hidden tab keeps it.
// The main page shares the connection: <nav data-jobs> asks for the job list too, and the page
// receives it through ytsrtOn("jobs", fn) and ytsrtOn("health", fn).
const BAR_CSS = `
  .ab{display:flex;align-items:center;gap:2px;padding:0 12px;height:42px;border-bottom:1px solid var(--line);background:var(--bar);
    font:13px/1 var(--sans);overflow-x:auto;scrollbar-width:none;white-space:nowrap;flex:none}
  .ab a,.ab button{color:var(--dim);text-decoration:none;padding:7px 10px;border-radius:7px;border:0;background:none;font:inherit;cursor:pointer}
  .ab a:hover,.ab button:hover{color:var(--fg);background:var(--card)}
  .ab a.on{color:var(--fg);background:var(--card2)}
  .ab .ab-brand{display:flex;align-items:center;gap:7px;color:var(--fg);font-weight:650;margin-right:6px;padding-left:4px}
  .ab .ab-brand img{width:18px;height:18px;border-radius:4px}
  .ab .ab-sp{flex:1}
  .ab #ab-run{color:var(--acc);font-variant-numeric:tabular-nums;padding:0 8px}
  .ab #ab-off{display:none;color:var(--err);padding:0 8px}
  html.ab-off .ab #ab-off{display:inline}
  .ab a.ab-lang{border:1px solid var(--line);padding:5px 8px;margin-left:4px}
  @media (max-width:480px){.ab{padding:0 6px;gap:0}.ab .ab-brand{font-size:0;gap:0;margin:0}.ab a,.ab button{padding:7px 8px}}   /* icon only */
  @media (max-width:640px),(hover:none){.ab{height:50px}.ab a,.ab button{display:inline-flex;align-items:center;justify-content:center;flex:none;min-height:44px;min-width:40px;padding:7px 6px}.ab a.ab-lang{min-height:36px}}
  @media print{.ab{display:none}}`;

const BAR_JS = `(() => {
  document.querySelector(".ab-lang").addEventListener("click", (e) => {
    e.preventDefault();
    document.cookie = "ytsrt_lang=" + e.currentTarget.dataset.lang + "; path=/; max-age=31536000; samesite=lax";
    location.reload();
  });
  const NK = "ytsrt_notify", SK = "ytsrt_seen";
  const bell = document.getElementById("ab-bell"), run = document.getElementById("ab-run");
  const can = "Notification" in window && window.isSecureContext;
  let reg = null;
  if ("serviceWorker" in navigator && window.isSecureContext)
    navigator.serviceWorker.register("/sw.js").then((r) => { reg = r; }).catch(() => {});
  const on = () => can && Notification.permission === "granted" && localStorage.getItem(NK) !== "0";
  function bellState() {
    if (!bell) return;
    bell.hidden = !can;
    if (!can) return;
    bell.textContent = on() ? "🔔" : "🔕";
    bell.title = on() ? "完成通知:开(点一下关掉)"
      : Notification.permission === "denied" ? "通知被浏览器挡住了:在这个网站的设置里允许通知"
      : "完成通知:关(点一下打开)";
    bell.setAttribute("aria-label", bell.title);
  }
  if (bell) bell.addEventListener("click", async () => {
    if (Notification.permission === "default") { await Notification.requestPermission(); localStorage.setItem(NK, "1"); }
    else if (Notification.permission === "granted") localStorage.setItem(NK, localStorage.getItem(NK) === "0" ? "1" : "0");
    bellState(); follow();
  });
  bellState();
  async function notify(j) {
    if (!on()) return;
    const ok = j.state === "done", b = j.batch, hide = localStorage.getItem("ytsrt_notify_titles") === "0";
    if (b && b.left) return;                              // videos added together: one message, at the end
    const body = b ? (hide || !b.title ? "一批视频" : b.title) + " — " + "完成 " + b.done + (b.failed ? " · 失败 " + b.failed : "")
      : (hide ? "一个任务" : (j.title || j.id)) + (ok ? " — 转写完成" : " — 转写失败");
    const opt = { body, icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png", tag: "job-" + (b ? b.id : j.id), data: { url: ok && !b && j.report ? "/report/" + j.id : "/" } };
    try { if (reg && reg.showNotification) await reg.showNotification("Linecue", opt); else new Notification("Linecue", opt); } catch (e) {}
  }
  let seen = null;
  try { seen = JSON.parse(localStorage.getItem(SK) || "null"); } catch (e) {}
  function status(s) {
    const n = s.running + s.queued;
    if (run) { run.hidden = !n; run.textContent = (s.running ? "● " : "◌ ") + n; run.title = "处理中:" + s.running + " · 排队:" + s.queued; }
    if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
    try { seen = JSON.parse(localStorage.getItem(SK) || "null") || seen; } catch (e) {}
    const now = {};
    for (const j of s.jobs) {
      now[j.id] = j.state;
      const was = seen && seen[j.id];
      if (was && (was === "running" || was === "queued") && (j.state === "done" || j.state === "error")) notify(j);
    }
    seen = now;
    localStorage.setItem(SK, JSON.stringify(now));
  }

  // ---- the connection
  const off = (x) => document.documentElement.classList.toggle("ab-off", x);
  const full = !!document.querySelector(".ab[data-jobs]"), subs = {}, early = {};
  window.ytsrtOn = (name, fn) => { subs[name] = fn; for (const d of early[name] || []) fn(d); delete early[name]; };
  let es = null, heard = 0, fails = 0, again = null;
  function open() {
    clearTimeout(again);
    if (es) return;
    heard = Date.now();
    es = new EventSource("/api/events" + (full ? "?jobs=1" : ""));
    const got = (name, fn) => es.addEventListener(name, (e) => { heard = Date.now(); fails = 0; off(false); fn(JSON.parse(e.data)); });
    got("status", status);
    got("beat", () => {});
    if (full) for (const name of ["jobs", "health"])
      got(name, (d) => { if (subs[name]) subs[name](d); else (early[name] = early[name] || []).push(d); });
    es.onerror = lost;
  }
  function shut() { clearTimeout(again); if (es) es.close(); es = null; }
  function lost() {                          // a restart takes a second or two: say so only if it lasts
    shut();
    if (++fails > 2) off(true);
    again = setTimeout(open, Math.min(30000, 500 * 2 ** fails));
  }
  let gone = false, hold = null, letGo = null;
  function follow() {
    if (hold) { hold.abort(); hold = null; }
    if (letGo) { letGo(); letGo = null; }
    if (gone) return shut();
    if (!document.hidden) return open();
    shut();
    const app = window.matchMedia("(display-mode: standalone)").matches;
    if (!(window.isSecureContext && navigator.locks && (on() || app))) return;
    const mine = hold = new AbortController();
    navigator.locks.request("ytsrt-events", { signal: mine.signal }, () => new Promise((free) => {
      if (hold !== mine) return free();
      letGo = free; open();
    })).catch(() => {});
  }
  document.addEventListener("visibilitychange", () => { fails = 0; follow(); });
  window.addEventListener("online", () => { if (es || !document.hidden) { shut(); fails = 0; open(); } });
  window.addEventListener("pagehide", () => { gone = true; follow(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) { gone = false; follow(); } });
  setInterval(() => { if (es && Date.now() - heard > 40000) lost(); }, 10000);   // the beat stopped
  follow();
})();`;
const barScript = pageScript("bar", BAR_JS);

const PAGES = [["jobs", "/", "任务"], ["editor", "/editor", "编辑器"], ["settings", "/settings", "设置"], ["devices", "/devices", "设备"]];
// active: "jobs" | "editor" | "settings" | "devices" | "" (a job's report or editor)
export function appBar(lang, active = "") {
  const t = L(lang);
  const links = PAGES.map(([k, href, label]) => `<a href="${href}"${k === active ? ' class="on"' : ""}>${localize(label, lang, true)}</a>`).join("");
  return `<style>${BAR_CSS}</style>
<nav class="ab"${active === "jobs" ? " data-jobs" : ""}><a class="ab-brand" href="/"><img src="/icons/favicon.png" alt="">Linecue</a>${links}<span class="ab-sp"></span>` +
    t`<span id="ab-off">连不上服务器</span><span id="ab-run" hidden></span><button id="ab-bell" hidden></button>` +
    `${langSwitch(lang, "ab-lang")}</nav>
${barScript(lang)}`;
}

// ---- the shell every page shares ----
// title: plain text (escaped here). css: the page's own rules, after BASE_CSS. attrs: more <body>
// attributes, as HTML. bar: which page the top bar marks ("" = none), or false for no bar.
// standalone: a file that works without the server (no manifest, icons or bar).
export function pageShell({ lang, title, css = "", attrs = "", bar = "", standalone = false, body }) {
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${standalone ? "" : appHead(lang) + "\n"}<title>${esc(title)}</title>
<style>${BASE_CSS}${css}</style></head>
<body${attrs ? " " + attrs : ""}>
${standalone || bar === false ? "" : appBar(lang, bar)}${body}
</body></html>`;
}

// ---- service worker: an offline page, opening the right page from a notification, and Share ----
// What another app shares is kept in this browser's "yt-srt-shared" store until the main page has
// taken it (home.js): a video may be gigabytes, and the page sends it in parts with progress.
const SW_JS = `const PAGE = "/offline";
self.addEventListener("install", (e) => { e.waitUntil(caches.open("yt-srt-4").then((c) => c.addAll([PAGE, "/icons/icon-192.png"]))); self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k !== "yt-srt-4" && k !== "yt-srt-shared").map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
async function keepShared(req) {
  try {
    const f = await req.formData();
    await caches.delete("yt-srt-shared");
    const c = await caches.open("yt-srt-shared");
    const text = ["url", "text", "title"].map((k) => f.get(k)).filter((x) => typeof x === "string").join("\\n");
    await c.put("/shared/text", new Response(text));
    let n = 0;
    for (const x of f.getAll("file")) if (typeof x !== "string" && x.size)
      await c.put("/shared/" + n++, new Response(x, { headers: { "content-type": x.type || "application/octet-stream", "x-name": encodeURIComponent(x.name || "shared"), "x-date": String(x.lastModified || 0) } }));
    return Response.redirect("/", 303);
  } catch (e) { await caches.delete("yt-srt-shared").catch(() => {}); return Response.redirect("/?share=failed", 303); }
}
self.addEventListener("fetch", (e) => {
  if (e.request.method === "POST" && new URL(e.request.url).pathname === "/share") { e.respondWith(keepShared(e.request)); return; }
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => caches.match(PAGE)));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((list) => {
    for (const c of list) if ("focus" in c) { c.navigate(url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});`;
// Both languages: the worker caches one page for every visitor. "Retry" is a link to the address the
// browser shows, so it needs no script (which could not be fetched now anyway).
const OFFLINE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="${THEME}"><title>Linecue</title>
<style>${BASE_CSS}body{min-height:100vh;display:grid;place-items:center;text-align:center;padding:0}
img{width:72px;height:72px;border-radius:16px}p{color:var(--dim);margin:6px 0}.btn{margin-top:14px}</style></head>
<body><div><img src="/icons/icon-192.png" alt=""><h2>连不上 Linecue</h2><p>Can’t reach Linecue</p>
<p>运行 Linecue 的电脑可能关机、断网,或服务没在运行。<br>The PC running it may be off or offline, or the server is not running.</p>
<a class="btn" href="">重试 · Retry</a></div></body></html>`;

// GET /static/<name>.<lang>.js, /manifest.webmanifest, /icons/<name>, /favicon.ico, /sw.js, /offline -> a Response, or null.
export function appRoute(path, searchParams) {
  if (path.startsWith("/static/")) {
    const s = SCRIPTS.get(path.slice(8));
    if (!s) return new Response("not found", { status: 404 });
    // a page from before an update asks with the old v: it gets the new script, but must not keep it as the old one
    return new Response(s.body, { headers: { "content-type": "text/javascript; charset=utf-8",
      "cache-control": searchParams.get("v") === s.v ? "max-age=31536000, immutable" : "no-store" } });
  }
  if (path === "/sw.js")
    return new Response(SW_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
  if (path === "/offline")
    return new Response(OFFLINE_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
  if (path === "/manifest.webmanifest")
    return new Response(JSON.stringify(manifest(searchParams.get("lang")), null, 2), {
      headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" } });
  const name = path === "/favicon.ico" ? "favicon.png" : path.startsWith("/icons/") ? path.slice(7) : null;
  if (name === null) return null;
  if (!FILES.has(name) || !existsSync(join(DIR, name))) return new Response("not found", { status: 404 });
  return new Response(readFileSync(join(DIR, name)), { headers: { "content-type": "image/png", "cache-control": "max-age=86400" } });
}
