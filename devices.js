// devices.js — which other devices may use Linecue, pairing new ones, and the Devices page, which
// also holds the settings about that (bind, devices, port, allowedHosts in config.json).
//
// Who is asking (guard.js classifyRequest): this PC, one of your Tailscale devices, or other.
// Two modes (config.json "devices"):
//   • "trust-tailnet": this PC and your Tailscale devices may use it; anything else (the home
//     network, a tunnel, Tailscale Funnel) must be paired. Default when Linecue listens only on this
//     PC or on Tailscale.
//   • "pair": every device other than this PC must be paired. Default for "bind": "all".
//
// Pairing: on a device that is already allowed (normally this PC) the Devices page makes a 6-digit
// code, valid for 5 minutes and once. The new device opens /pair and types it. It then gets a
// random token in an HttpOnly cookie; DATA\devices.json keeps only its SHA-256 hash. A code dies
// after 5 wrong tries, and one address gets at most 10 wrong tries per 10 minutes.
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { writeAtomic } from "./files.js";
import { join } from "node:path";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import os from "node:os";
import { L, localize } from "./i18n.js";
import { pageScript, pageShell } from "./webapp.js";
import { FORM_CSS, formFields, formScript, saveBar } from "./server/settings-form.js";
import { createServe } from "./server/tailscale.js";
import { esc } from "./ui.js";
import { Problem } from "./errors.js";
import { readJson } from "./limits.js";

const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const COOKIE = "ytsrt_dev";
const CODE_MS = 5 * 60 * 1000, CODE_TRIES = 5, IP_TRIES = 10, IP_WINDOW = 10 * 60 * 1000;
const YEAR = 400 * 24 * 3600;
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker/i;      // network cards no other device can reach; nor a VPN, which is a network of one (/32)
// Reachable without being paired: the pairing page itself and what a browser fetches for any page.
const OPEN = new Set(["/pair", "/api/pair", "/manifest.webmanifest", "/sw.js", "/offline", "/favicon.ico", "/healthz"]);

// Only a path on this server: not //host, /\\host or a scheme.
const safeNext = (n) => (/^\/(?![\/\\])[^\s]*$/.test(String(n || "")) ? String(n) : "/");

function cookieOf(req, name) {
  for (const part of String(req.headers.get("cookie") || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) try { return decodeURIComponent(part.slice(i + 1)); } catch { return ""; }
  }
  return "";
}
const isHttps = (req) => req.url.startsWith("https:") || /^https$/i.test(req.headers.get("x-forwarded-proto") || "");
const shortUa = (ua) => {
  ua = String(ua || "");
  const os_ = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [br, os_].filter(Boolean).join(" · ");
};

// ctx: { dataDir, conf, supervised, mode: () => "trust-tailnet" | "pair", port, bindHost, tailscaleIp, kind(req) -> "local"|"tailnet"|"other",
//        client(req) -> its address, tailscaleExe() }
export function createDevices(ctx) {
  const FILE = join(ctx.dataDir, "devices.json");
  let list = [];
  try { list = JSON.parse(readFileSync(FILE, "utf8")).devices || []; } catch {}
  let dirty = false, flushTimer = null;
  function save() {
    mkdirSync(ctx.dataDir, { recursive: true });
    writeAtomic(FILE, JSON.stringify({ devices: list }, null, 2));
    dirty = false;
  }
  function touch(d) {
    d.lastSeen = Date.now();
    dirty = true;
    if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; if (dirty) try { save(); } catch {} }, 60000);
  }

  const serve = createServe({ exe: ctx.tailscaleExe, port: ctx.port, bindHost: ctx.bindHost });
  let code = null;                    // { id, value, until, tries }
  let used = null;                    // the last code that paired a device: { id, name }
  const fails = new Map();            // ip -> [timestamps]

  function deviceOf(req) {
    const tok = cookieOf(req, COOKIE);
    if (!tok || tok.length < 20) return null;
    const h = Buffer.from(sha(tok));
    return list.find((d) => { const x = Buffer.from(d.tokenHash); return x.length === h.length && timingSafeEqual(x, h); }) || null;
  }
  function who(req) {
    const kind = ctx.kind(req);
    return { local: kind === "local", tailnet: kind === "tailnet", device: deviceOf(req) };
  }
  const allowed = (w) => w.local || !!w.device || (ctx.mode() === "trust-tailnet" && w.tailnet);

  // -> Response when the request must be refused, else null.
  function gate(req, p, lang) {
    if (OPEN.has(p) || p.startsWith("/icons/") || p.startsWith("/static/") || p === "/mcp") return null;   // /mcp has its own key
    const w = who(req);
    if (w.device) touch(w.device);
    if (allowed(w)) return null;
    if (req.method === "GET" && !p.startsWith("/api/") && (req.headers.get("accept") || "").includes("text/html"))
      return new Response(null, { status: 302, headers: { location: "/pair?next=" + encodeURIComponent(p + new URL(req.url).search) } });
    throw new Problem("not_paired", { pair: "/pair" });
  }

  function failed(ip) {
    const now = Date.now(), a = (fails.get(ip) || []).filter((t) => now - t < IP_WINDOW);
    a.push(now); fails.set(ip, a);
  }
  const blocked = (ip) => (fails.get(ip) || []).filter((t) => Date.now() - t < IP_WINDOW).length >= IP_TRIES;

  function addresses() {
    const out = [];                   // [address, over what]
    const port = ctx.port;
    if (ctx.bindHost === "127.0.0.1") return out;
    if (ctx.tailscaleIp) out.push([`http://${ctx.tailscaleIp}:${port}`, "Tailscale"]);
    if (ctx.bindHost === "0.0.0.0") {
      for (const [name, arr] of Object.entries(os.networkInterfaces())) for (const a of arr || [])
        if (a.family === "IPv4" && !a.internal && a.address !== ctx.tailscaleIp && a.netmask !== "255.255.255.255" && !VIRTUAL.test(name)) out.push([`http://${a.address}:${port}`, "home"]);
    }
    return out;
  }

  function pairPage(lang, next, msg = "") {
    const t = L(lang);
    return pageShell({ lang, bar: false, title: t`配对 · Linecue`, css: `
  body{min-height:100vh;display:grid;place-items:center;padding:0}
  .box{width:min(380px,92vw);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px 22px 18px;text-align:center}
  img{width:56px;height:56px;border-radius:12px} h1{font-size:19px;margin:8px 0 4px} p{color:var(--dim);font-size:13.5px;margin:0 0 14px}
  input{font:inherit;color:var(--fg);background:var(--field);border:1px solid var(--line);border-radius:9px;padding:9px 11px;width:100%;margin-bottom:10px}
  #code{font:600 26px/1 var(--mono);letter-spacing:.35em;text-align:center}
  .btn{width:100%;padding:11px;font-size:15px}
  #msg{color:var(--err);font-size:13px;min-height:1.2em;margin:8px 0 0}
`, body: t`<form class="box" id="f" data-next="${esc(safeNext(next))}">
<img src="/icons/icon-192.png" alt=""><h1>配对这台设备</h1>
<p>在已经能用 Linecue 的设备上打开「设备」页,点「拿 6 位码」,再输入这里。</p>
<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="······" aria-label="配对码" required>
<input id="name" maxlength="40" placeholder="这台设备的名字(例如:手机)" aria-label="设备名字">
<button class="btn pri">配对</button><div id="msg" role="status">${esc(msg)}</div></form>
${pairScript(lang)}` });
  }

  async function devicesPage(lang, w) {
    const t = L(lang), pairAll = ctx.mode() === "pair", { cfg, opt, num, env } = formFields(ctx.conf, lang), dis = w.local ? "" : " disabled";
    const word = (s) => localize(s, lang, true), lock = w.local ? "" : t`<p class="lock">🔒 只能在运行 Linecue 的电脑上改。</p>`;
    const copy = (a) => `<code>${esc(a)}</code> <button class="btn sm" type="button" data-copy="${esc(a)}">${word("复制")}</button>`;
    const https = await serve.state(), addr = [...(https.state === "on" ? [[https.url, "Tailscale"]] : []), ...addresses()];

    // Who can open it: three plain choices; an address typed into config.json is a fourth.
    const bind = String(cfg.bind ?? ""), means = { "": "local", localhost: "local", "127.0.0.1": "local", lan: "all", "0.0.0.0": "all" }[bind] || bind;
    const choice = (v, label, note) => `<label class="pick"><input type="radio" name="bind" value="${esc(v === means ? bind : v)}"${v === means ? " checked" : ""}${dis}><span>${esc(label)}${note ? `<small>${esc(note)}</small>` : ""}</span></label>`;
    const choices = choice("local", word("只有这台电脑"), https.state === "on" ? word("你的 Tailscale 设备仍能用下面的 https 地址打开。") : "")
      + choice("tailscale", word("我的 Tailscale 设备"), word("在哪里都能用。两边都要装 Tailscale,登录同一个账号。"))
      + choice("all", word("家里网络上的设备"), word("同一个 Wi-Fi 上的手机和电脑,也包括你的 Tailscale 设备。"))
      + (["local", "tailscale", "all"].includes(means) ? "" : choice(means, means, word("config.json 里写的地址。")));
    const noTailscale = means === "tailscale" && ctx.bindHost === "127.0.0.1" && !ctx.conf.pending().includes("bind");

    const when = (ms) => `<time data-t="${Number(ms) || 0}"></time>`;
    const rows = list.map((d) => `<li data-id="${esc(d.id)}"><div><b>${esc(d.name)}</b>${w.device && w.device.id === d.id ? t` <span class="me">这台</span>` : ""}
      <small>${d.ua ? esc(d.ua) + " · " : ""}${word("配对于")} ${when(d.created)} · ${word("最近使用")} ${when(d.lastSeen)}</small></div>
      <span><button class="btn sm ren" type="button">${word("改名")}</button> <button class="btn sm del" type="button">${word("移除")}</button></span></li>`).join("");

    const button = (id, label) => (w.local ? `<button class="btn" type="button" id="${id}">${esc(label)}</button>` : lock);
    const httpsNow = {
      on: () => t`<p class="note"><b>开着</b> ${copy(https.url)}</p>` + button("tsoff", word("关掉")),
      off: () => t`<p class="note">现在关着。</p>` + button("tson", word("打开")),
      taken: () => t`<p class="note"><b>${esc(https.url)}</b> 现在打开的是这台电脑上的别的东西。</p>` + button("tson", word("改成打开 Linecue")),
      none: () => t`<p class="note">运行 Linecue 的电脑没装 Tailscale。</p>`,
      unknown: () => t`<p class="note">Tailscale 没有回应。看看它有没有打开、有没有登录。</p>`,
    }[https.state]();
    return pageShell({ lang, bar: "devices", title: t`设备 · Linecue`, css: FORM_CSS + `
  .pick{display:flex;gap:10px;align-items:flex-start;padding:7px 0;cursor:pointer} .pick input{margin:4px 0 0;width:16px;height:16px;flex:none}
  .pick small{display:block;color:var(--dim);font-size:12.5px}
  ol{margin:0;padding-left:20px} ol > li{padding:4px 0 10px} ul.plain{list-style:none;margin:6px 0 0;padding:0} ul.plain li{padding:4px 0} ul.plain small{color:var(--dim)}
  #code{font:650 34px/1 var(--mono);letter-spacing:.3em;margin:12px 0 8px} #left{margin:0}
  ul.devs{list-style:none;margin:0;padding:0} ul.devs li{display:flex;gap:10px;justify-content:space-between;align-items:center;flex-wrap:wrap;border-top:1px solid var(--line);padding:10px 0}
  ul.devs li:first-child{border-top:0} ul.devs small{display:block;color:var(--dim);font-size:12.5px}
  .me{font-size:11.5px;color:var(--acc);border:1px solid var(--acc);border-radius:5px;padding:0 5px;margin-left:4px}
  #said{color:var(--ok);font-size:13.5px;margin:0 0 6px} #said:empty{display:none}
  #tsout{font-family:var(--mono);font-size:12.5px;background:var(--field);border:1px solid var(--line);border-radius:6px;padding:8px 10px;white-space:pre-wrap;overflow-wrap:anywhere}
`, body: t`<div class="wrap">
<h1>设备</h1>
<form id="f">
<div class="card" id="who"><h2>谁能打开 Linecue</h2>
  ${lock}${choices}${env("bind")}
  ${noTailscale ? t`<p class="lock">Tailscale 没有打开,所以现在只有这台电脑能用。打开 Tailscale,再重启 Linecue。</p>` : ""}
  <label class="f"><span>要不要 6 位码<small>推荐 = 只开给 Tailscale 设备时不用;开给家里的网络时每台都要。</small></span>
    <select name="devices"${dis}>${opt("", cfg.devices, word("推荐"))}${opt("trust-tailnet", cfg.devices, word("我的 Tailscale 设备不用"))}${opt("pair", cfg.devices, word("每台设备都要"))}</select></label>
</div>

<div class="card" id="add"><h2>加一台设备</h2>
  ${addr.length ? t`<ol><li>在新设备上打开:<ul class="plain">${addr.map(([a, over]) => `<li>${copy(a)} <small>${over === "home" ? word("家里的网络") : over}</small></li>`).join("")}</ul></li>
  <li>${pairAll ? t`在那里输入 6 位码:` : t`你的 Tailscale 设备马上就能用。如果它要 6 位码,在这里拿:`}<div class="row"><button class="btn" type="button" id="mk">拿 6 位码</button></div>
  <div id="codebox" hidden><div id="code"></div><p class="note" id="left" role="status"></p></div></li></ol>`
  : t`<p class="note">现在只有这台电脑能打开 Linecue。要加设备,先在上面选谁能打开,保存,再重启。</p>`}
</div>

<div class="card" id="paired"><h2>已配对的设备</h2><p id="said" role="status"></p>
  ${rows ? `<ul class="devs">${rows}</ul>` : t`<p class="note">还没有。</p>`}
  ${pairAll ? "" : t`<p class="note" style="margin:8px 0 0">不用 6 位码的 Tailscale 设备不会列在这里。</p>`}
</div>

<div class="card" id="https"><h2>装成手机 app 与通知</h2>
  <p class="note">用 Tailscale 的 https 地址打开,别的设备才能「安装」Linecue、收到完成通知,安卓手机也才能从别的 app 分享过来。</p>
  ${httpsNow}
  <pre id="tsout" hidden></pre>
</div>

<details class="card" id="more">
  <summary><h2>进阶</h2><small>端口、自己的网址</small></summary>
  ${lock}
  <label class="f"><span>端口<small>别的程序占用了才要改。</small>${env("port")}</span><input ${num("port")}${dis}></label>
  <label class="f wide"><span>自己的网址<small>用自己的域名打开 Linecue 时,把域名填在这里。空格分开。</small></span><input name="allowedHosts" placeholder="subs.example.com" value="${esc((cfg.allowedHosts || []).join(" "))}"${dis}></label>
</details>

${saveBar(ctx.conf, ctx.supervised, lang)}
</form>
</div>
${formScript(lang)}${script(lang)}` });
  }

  async function route(req, p, lang) {
    const t = L(lang);
    const json = (o, status = 200) => Response.json(o, { status, headers: { "cache-control": "no-store" } });
    const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (p === "/pair" && req.method === "GET") {
      const next = new URL(req.url).searchParams.get("next") || "/";
      return html(pairPage(lang, next));
    }
    if (p === "/api/pair" && req.method === "POST") {
      const ip = ctx.client(req);
      if (blocked(ip)) throw new Problem("pairing_blocked");
      const b = await readJson(req);
      const given = String(b.code || "").replace(/\D/g, "");
      if (!code || Date.now() > code.until) { failed(ip); throw new Problem("no_pairing_code"); }
      if (given.length !== 6 || !timingSafeEqual(Buffer.from(given), Buffer.from(code.value))) {
        failed(ip);
        if (++code.tries >= CODE_TRIES) code = null;
        throw new Problem(code ? "wrong_code" : "wrong_code_ended");
      }
      const codeId = code.id;
      code = null;
      const token = randomBytes(32).toString("base64url");
      const d = { id: randomBytes(6).toString("hex"), name: String(b.name || "").trim().slice(0, 40) || shortUa(req.headers.get("user-agent")) || t`设备`,
        ua: shortUa(req.headers.get("user-agent")), tokenHash: sha(token), created: Date.now(), lastSeen: Date.now() };
      list.push(d); save(); used = { id: codeId, name: d.name };
      ctx.log?.(`paired a device: ${d.name} (${d.ua || "?"}) from ${ip}`);
      const cookie = `${COOKIE}=${token}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${isHttps(req) ? "; Secure" : ""}`;
      return new Response(JSON.stringify({ ok: true, id: d.id }), { headers: { "content-type": "application/json", "set-cookie": cookie } });
    }
    if (p === "/devices" && req.method === "GET") return html(await devicesPage(lang, who(req)));
    if (!p.startsWith("/api/devices")) return null;
    const w = who(req);
    if (!allowed(w)) throw new Problem("not_paired", { pair: "/pair" });
    if (p === "/api/devices/code" && req.method === "POST") {
      code = { id: randomBytes(6).toString("hex"), value: String(randomInt(0, 1e6)).padStart(6, "0"), until: Date.now() + CODE_MS, tries: 0 };
      return json({ ok: true, id: code.id, code: code.value, until: code.until });
    }
    // What became of it: the page showing the code asks every two seconds.
    if (p === "/api/devices/code" && req.method === "GET") {
      const id = new URL(req.url).searchParams.get("id"), mine = !!used && used.id === id;
      return json({ ok: true, state: mine ? "used" : code && code.id === id && Date.now() < code.until ? "waiting" : "ended", name: mine ? used.name : "" });
    }
    const m = /^\/api\/devices\/([0-9a-f]+)\/(rename|remove)$/.exec(p);
    if (m && req.method === "POST") {
      const d = list.find((x) => x.id === m[1]);
      if (!d) throw new Problem("no_device");
      if (m[2] === "remove") {
        list = list.filter((x) => x !== d); save();
        ctx.log?.(`removed a device: ${d.name}`);
        const self = w.device && w.device.id === d.id;
        return new Response(JSON.stringify({ ok: true, self }), { headers: { "content-type": "application/json",
          ...(self ? { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` } : {}) } });
      }
      const b = await readJson(req);
      const name = String(b.name || "").trim().slice(0, 40);
      if (!name) throw new Problem("no_name");
      d.name = name; save();
      return json({ ok: true });
    }
    if (/^\/api\/devices\/tailscale\/(on|off)$/.test(p) && req.method === "POST") {
      if (!w.local) throw new Problem("this_pc_only");
      if (!ctx.tailscaleExe()) throw new Problem("no_tailscale");
      const r = await serve.set(p.endsWith("/on"));
      if (!r.ok) throw new Problem("tailscale_failed", { out: r.out });
      return json({ ok: true, out: r.out });
    }
    return null;
  }

  return { gate, route, deviceOf };
}

const CLIENT = `(() => {
  const $ = (id) => document.getElementById(id), en = document.documentElement.lang === "en";
  const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
  // dates in this device's own time
  function times() {
    const say = new Intl.RelativeTimeFormat(en ? "en" : "zh", { numeric: "auto" });
    for (const el of document.querySelectorAll("time[data-t]")) {
      const d = new Date(+el.dataset.t), s = (Date.now() - d) / 1000;
      el.title = d.toLocaleString();
      el.textContent = !+el.dataset.t ? "—" : s < 60 ? "刚刚" : s < 3600 ? say.format(-Math.floor(s / 60), "minute") : s < 86400 ? say.format(-Math.floor(s / 3600), "hour")
        : d.toLocaleDateString(en ? "en-GB" : "zh-CN", { year: "numeric", month: "short", day: "numeric" });
    }
  }
  times();
  // take these cards again from the server; what was changed elsewhere on the page stays
  async function renew(...ids) {
    const doc = new DOMParser().parseFromString(await fetch("/devices", { cache: "no-store" }).then((r) => r.text()), "text/html");
    for (const id of ids) if (doc.getElementById(id)) $(id).innerHTML = doc.getElementById(id).innerHTML;
    times();
  }
  let tick = null, ask = null;
  const stop = () => { clearInterval(tick); clearInterval(ask); };
  async function getCode() {
    const r = await post("/api/devices/code");
    if (!r.ok) return alert(r.error || "失败");
    stop();
    $("code").textContent = r.code; $("codebox").hidden = false; $("mk").hidden = true;
    const over = () => { stop(); $("code").textContent = "——————"; $("left").textContent = "这个码不能再用了。"; $("mk").hidden = false; };
    const count = () => {
      const s = Math.max(0, Math.round((r.until - Date.now()) / 1000));
      if (!s) return over();
      $("left").textContent = "还剩 " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + ",只能用一次";
    };
    tick = setInterval(count, 1000); count();
    ask = setInterval(async () => {
      const a = await fetch("/api/devices/code?id=" + r.id, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
      if (!a || !a.ok || a.state === "waiting" || !$("codebox") || $("codebox").hidden) return;
      if (a.state === "ended") return over();
      stop(); await renew("add", "paired");
      $("said").textContent = "✓ " + a.name + " 配对好了";
    }, 2000);
  }
  async function https(on, b) {
    b.disabled = true;
    const r = await post("/api/devices/tailscale/" + (on ? "on" : "off"));
    if (r.ok) return renew("add", "https");
    b.disabled = false;
    $("tsout").hidden = false; $("tsout").textContent = [r.error, r.out].filter(Boolean).join("\\n") || "失败";
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("button"), li = b && b.closest("li[data-id]"), name = li && li.querySelector("b").textContent;
    if (!b) return;
    if (b.id === "mk") return getCode();
    if (b.id === "tson") { if (confirm("让你的 Tailscale 设备能用 https 地址打开 Linecue?(运行 tailscale serve)")) https(true, b); return; }
    if (b.id === "tsoff") { if (confirm("关掉 https 地址?用它打开 Linecue 的设备会打不开。")) https(false, b); return; }
    if (b.classList.contains("ren")) {
      const next = prompt("新名字:", name);
      if (!next) return;
      const r = await post("/api/devices/" + li.dataset.id + "/rename", { name: next });
      return r.ok ? renew("paired") : alert(r.error || "失败");
    }
    if (b.classList.contains("del")) {
      if (!confirm("移除「" + name + "」?它要重新配对才能再用。")) return;
      const r = await post("/api/devices/" + li.dataset.id + "/remove");
      if (!r.ok) return alert(r.error || "失败");
      r.self ? location.replace("/pair") : renew("paired");
    }
  });
})();`;
const script = pageScript("devices", CLIENT);

const pairScript = pageScript("pair", `(() => {
  const f = document.getElementById("f"), msg = document.getElementById("msg"), next = f.dataset.next;
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); msg.textContent = "";
    const r = await fetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: document.getElementById("code").value.trim(), name: document.getElementById("name").value.trim() }) })
      .then((x) => x.json()).catch(() => ({ ok: false, error: "连不上服务器" }));
    if (r.ok) location.replace(next);
    else msg.textContent = r.error || "配对失败";
  });
})();`);
