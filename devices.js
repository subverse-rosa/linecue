// devices.js — which other devices may use Linecue, and pairing new ones.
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
import { esc } from "./ui.js";
import { Problem } from "./errors.js";
import { readJson } from "./limits.js";

const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const COOKIE = "ytsrt_dev";
const CODE_MS = 5 * 60 * 1000, CODE_TRIES = 5, IP_TRIES = 10, IP_WINDOW = 10 * 60 * 1000;
const YEAR = 400 * 24 * 3600;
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

// ctx: { dataDir, mode: () => "trust-tailnet" | "pair", port, bindHost, tailscaleIp, kind(req) -> "local"|"tailnet"|"other",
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

  let code = null;                    // { value, until, tries }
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
    const out = [];
    const port = ctx.port;
    if (ctx.bindHost === "127.0.0.1") return out;
    if (ctx.tailscaleIp) out.push(`http://${ctx.tailscaleIp}:${port}/pair`);
    if (ctx.bindHost === "0.0.0.0") {
      for (const arr of Object.values(os.networkInterfaces())) for (const a of arr || [])
        if (a.family === "IPv4" && !a.internal && a.address !== ctx.tailscaleIp) out.push(`http://${a.address}:${port}/pair`);
    }
    return out;
  }

  // `tailscale serve` must forward to where the server listens: a specific address (bind
  // "tailscale" listens only on the Tailscale IP, not on 127.0.0.1) or, for loopback/all, the port.
  const serveTarget = () => (ctx.bindHost === "127.0.0.1" || ctx.bindHost === "0.0.0.0" || ctx.bindHost === "::")
    ? String(ctx.port) : `http://${ctx.bindHost.includes(":") ? "[" + ctx.bindHost + "]" : ctx.bindHost}:${ctx.port}`;

  async function tailscale(args) {
    const exe = ctx.tailscaleExe();
    if (!exe) return { ok: false, out: "" };
    try {
      const p = Bun.spawn([exe, ...args], { stdout: "pipe", stderr: "pipe" });
      const kill = setTimeout(() => p.kill(), 20000);
      const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
      const c = await p.exited; clearTimeout(kill);
      return { ok: c === 0, out: out.trim() };
    } catch (e) { return { ok: false, out: e.message }; }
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
<p>在已经能用 Linecue 的设备上打开「设备」页,点「配对新设备」,把 6 位码输入这里。</p>
<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="······" aria-label="配对码" required>
<input id="name" maxlength="40" placeholder="这台设备的名字(例如:手机)" aria-label="设备名字">
<button class="btn pri">配对</button><div id="msg" role="status">${esc(msg)}</div></form>
${pairScript(lang)}` });
  }

  function devicesPage(lang, w) {
    const t = L(lang), mode = ctx.mode(), canPair = allowed(w);
    const fmt = (ms) => ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "—";
    const rows = list.length ? list.map((d) => `<tr data-id="${esc(d.id)}"><td><b>${esc(d.name)}</b>${w.device && w.device.id === d.id ? t` <span class="me">这台</span>` : ""}<br><small>${esc(d.ua || "")}</small></td>
      <td>${fmt(d.created)}</td><td>${fmt(d.lastSeen)}</td><td class="act"><button class="btn sm ren">${localize("改名", lang, true)}</button> <button class="btn sm del">${localize("移除", lang, true)}</button></td></tr>`).join("")
      : t`<tr><td colspan="4" class="empty">还没有配对的设备。</td></tr>`;
    const addr = addresses();
    const modeText = mode === "pair"
      ? t`<b>要配对</b>:这台电脑以外的设备,要先配对才能用。`
      : ctx.bindHost === "127.0.0.1"
        ? t`<b>只有这台电脑</b>:Linecue 只在这台电脑上监听。要让手机或另一台电脑用,到「设置 → 谁能打开」改。`
        : t`<b>信任 Tailscale</b>:你的 Tailscale 设备直接能用,不用配对;其他来源(家里网络、隧道、Funnel)要先配对。要更严,到「设置 → 别的设备」改。`;
    return pageShell({ lang, bar: "devices", title: t`设备 · Linecue`, css: `
  h1{font-size:21px;margin:0 0 16px} h2{font-size:15px;margin:0 0 6px}
  .note{color:var(--dim);font-size:13.5px;margin:0 0 10px} table{width:100%;border-collapse:collapse;font-size:14px}
  th{color:var(--faint);font-weight:500;text-align:left;font-size:12.5px;padding:4px 6px} td{border-top:1px solid var(--line);padding:8px 6px;vertical-align:top}
  td small{color:var(--faint)} td.act{text-align:right;white-space:nowrap} .empty{color:var(--dim);text-align:center;padding:16px}
  .me{font-size:11.5px;color:var(--acc);border:1px solid var(--acc);border-radius:5px;padding:0 5px;margin-left:4px}
  #code{font:650 34px/1 var(--mono);letter-spacing:.3em;margin:10px 0 4px} #codebox{display:none} #codebox.on{display:block}
  code,pre{font-family:var(--mono);font-size:12.5px;background:var(--field);border:1px solid var(--line);border-radius:6px;padding:1px 5px;word-break:break-all}
  pre{padding:8px 10px;white-space:pre-wrap;max-height:180px;overflow:auto} ul{margin:4px 0 0;padding-left:20px}
  @media (max-width:640px){ th:nth-child(2),td:nth-child(2){display:none} }
`, body: t`<div class="wrap">
<h1>设备</h1>
<div class="card"><h2>谁能用</h2><p class="note">${modeText}</p></div>

<div class="card"><h2>配对新设备</h2>
  ${canPair ? t`<p class="note">点下面的按钮得到 6 位码(5 分钟内有效,只能用一次),在新设备上打开下面的地址输入。</p>
  <button class="btn pri" id="mk">配对新设备</button>
  <div id="codebox"><div id="code"></div><p class="note" id="left"></p></div>
  ${addr.length ? t`<p class="note" style="margin-top:10px">在新设备上打开:</p><ul>${addr.map((a) => `<li><code>${esc(a)}</code></li>`).join("")}</ul>` : ""}`
  : t`<p class="note">这台设备还没配对,不能配对别的设备。</p>`}
</div>

<div class="card"><h2>已配对的设备</h2>
  <table><thead><tr><th>${localize("名字", lang, true)}</th><th>${localize("配对于", lang, true)}</th><th>${localize("最近使用", lang, true)}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
</div>

<div class="card"><h2>Tailscale</h2>
  <p class="note">用 Tailscale 的 https 地址打开,手机和别的电脑才能「安装」Linecue、收到完成通知,安卓手机也才能从别的 app 分享过来。</p>
  ${w.local ? t`<button class="btn" id="tsstat">查看 tailscale serve 状态</button> <button class="btn" id="tson">开启 https 地址</button>
  <p class="note" style="margin-top:8px">按钮会运行 <code>tailscale serve --bg ${esc(serveTarget())}</code>。关掉:在这台电脑运行 <code>tailscale serve --https=443 off</code>。</p><pre id="tsout" hidden></pre>`
  : t`<p class="note">只能在运行 Linecue 的电脑上设定。</p>`}
</div>
</div>
${script(lang)}` });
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
      code = null;
      const token = randomBytes(32).toString("base64url");
      const d = { id: randomBytes(6).toString("hex"), name: String(b.name || "").trim().slice(0, 40) || shortUa(req.headers.get("user-agent")) || t`设备`,
        ua: shortUa(req.headers.get("user-agent")), tokenHash: sha(token), created: Date.now(), lastSeen: Date.now() };
      list.push(d); save();
      ctx.log?.(`paired a device: ${d.name} (${d.ua || "?"}) from ${ip}`);
      const cookie = `${COOKIE}=${token}; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${isHttps(req) ? "; Secure" : ""}`;
      return new Response(JSON.stringify({ ok: true, id: d.id }), { headers: { "content-type": "application/json", "set-cookie": cookie } });
    }
    if (p === "/devices" && req.method === "GET") return html(devicesPage(lang, who(req)));
    if (!p.startsWith("/api/devices")) return null;
    const w = who(req);
    if (!allowed(w)) throw new Problem("not_paired", { pair: "/pair" });
    if (p === "/api/devices/code" && req.method === "POST") {
      code = { value: String(randomInt(0, 1e6)).padStart(6, "0"), until: Date.now() + CODE_MS, tries: 0 };
      return json({ ok: true, code: code.value, until: code.until });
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
    if ((p === "/api/devices/tailscale" || p === "/api/devices/tailscale/on") && req.method === "POST") {
      if (!w.local) throw new Problem("this_pc_only");
      if (!ctx.tailscaleExe()) throw new Problem("no_tailscale");
      const r = p.endsWith("/on") ? await tailscale(["serve", "--bg", serveTarget()]) : await tailscale(["serve", "status"]);
      if (!r.ok) throw new Problem("tailscale_failed", { out: r.out });
      return json({ ok: true, out: r.out });
    }
    return null;
  }

  return { gate, route, deviceOf, serveTarget };
}

const CLIENT = `(() => {
  const $ = (id) => document.getElementById(id);
  const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
  let timer = null;
  if ($("mk")) $("mk").addEventListener("click", async () => {
    const r = await post("/api/devices/code");
    if (!r.ok) return alert(r.error || "失败");
    $("code").textContent = r.code; $("codebox").className = "on";
    clearInterval(timer);
    const tick = () => {
      const s = Math.max(0, Math.round((r.until - Date.now()) / 1000));
      $("left").textContent = s ? "还剩 " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " · 配对成功后刷新这页就会看到新设备" : "已过期,再点一次产生新码";
      if (!s) { clearInterval(timer); $("code").textContent = "——————"; }
    };
    tick(); timer = setInterval(tick, 1000);
  });
  for (const b of document.querySelectorAll("button.ren")) b.addEventListener("click", async () => {
    const tr = b.closest("tr"), name = prompt("新名字:", tr.querySelector("b").textContent);
    if (!name) return;
    const r = await post("/api/devices/" + tr.dataset.id + "/rename", { name });
    r.ok ? location.reload() : alert(r.error || "失败");
  });
  for (const b of document.querySelectorAll("button.del")) b.addEventListener("click", async () => {
    const tr = b.closest("tr");
    if (!confirm("移除「" + tr.querySelector("b").textContent + "」?它要重新配对才能再用。")) return;
    const r = await post("/api/devices/" + tr.dataset.id + "/remove");
    if (!r.ok) return alert(r.error || "失败");
    r.self ? location.replace("/pair") : location.reload();
  });
  const out = $("tsout");
  const ts = async (u) => { out.hidden = false; out.textContent = "…"; const r = await post(u); out.textContent = r.out || r.error || (r.ok ? "OK" : "失败"); };
  if ($("tsstat")) $("tsstat").addEventListener("click", () => ts("/api/devices/tailscale"));
  if ($("tson")) $("tson").addEventListener("click", () => { if (confirm("在这台电脑运行 tailscale serve,让你的 Tailscale 设备能用 https 地址打开 Linecue?")) ts("/api/devices/tailscale/on"); });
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
