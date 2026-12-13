// settings.js — the Settings page: a health checklist, the settings kept in config.json, this
// device's own preferences, and About (version, data folder, MCP).
//
// What may be changed from where:
//   • "common" settings (language, login source, jobs kept, concurrent jobs) from any device that
//     can open the page;
//   • "this PC" settings (folders, network, port) only from the PC running Linecue — see
//     classifyRequest in guard.js: traffic through `tailscale serve` or a tunnel never counts;
//   • the MCP key is shown only locally.
// What exists, the defaults and the checks are in settings-table.json and config.js, which also
// writes config.json. The common settings apply as soon as they are saved; the others ask for a
// restart. Without a watchdog a restart would just stop the server, so then the page says to
// start Linecue again instead of offering the button.
import { readFileSync, statfsSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { classifyRequest, clientAddress } from "./guard.js";
import { L, localize } from "./i18n.js";
import { TABLE } from "./config.js";
import { pageScript, pageShell } from "./webapp.js";
import { esc } from "./ui.js";
import { Problem } from "./errors.js";
import { readJson } from "./limits.js";

// Every address of this machine (refreshed every 30 s: Tailscale or Wi-Fi may come up later).
let ownCache = { at: 0, ips: [] };
function ownAddresses() {
  if (Date.now() - ownCache.at > 30000) {
    const ips = [];
    for (const arr of Object.values(os.networkInterfaces())) for (const a of arr || []) ips.push(a.address.toLowerCase());
    ownCache = { at: Date.now(), ips };
  }
  return ownCache.ips;
}
// "local" | "tailnet" | "other" (see guard.js)
export function requestKind(req, server) {
  let ip = "";
  try { ip = server && server.requestIP ? (server.requestIP(req)?.address || "") : ""; } catch {}
  return classifyRequest({ ip, host: req.headers.get("host"), headers: req.headers, ownIps: ownAddresses(), machine: os.hostname() });
}
export function requestClient(req, server) {
  let ip = "";
  try { ip = server?.requestIP(req)?.address || ""; } catch {}
  return clientAddress({ ip, forwarded: req.headers.get("x-forwarded-for"), ownIps: ownAddresses() });
}
export const isLocalRequest = (req, server) => requestKind(req, server) === "local";

// ctx: { dataDir, appDir, conf, defaultCookies(), applied(keys), cookies: () => [{id,label}], health: async (lang) => [{ok,sev,label,detail}],
//        release: version when this copy came from a GitHub release, else "" (server/update.js),
//        supervised, requestRestart(reason), busy(), mcp: () => ({ url, token }), updateYtdlp: async () => {...} }
export function createSettings(ctx) {
  // A deployed copy records what was copied in DEPLOYED.json; a source folder has deploy-manifest.json.
  const version = () => {
    if (ctx.release) return ctx.release;
    for (const f of ["DEPLOYED.json", "deploy-manifest.json"])
      try { const c = JSON.parse(readFileSync(join(ctx.appDir, f), "utf8")).commit; if (c) return c; } catch {}
    return "";
  };

  function save(changes, local, lang) {
    const r = ctx.conf.save(changes, { local, lang, cookieIds: ctx.cookies().map((c) => c.id) });
    if (r.changed.length) ctx.applied(r.changed);
    return { ok: true, changed: r.changed, backup: local && r.backup ? r.backup : undefined,
      restart: ctx.conf.pending().length > 0, supervised: ctx.supervised };
  }

  function diskFree() {
    try { const s = statfsSync(ctx.dataDir); return s.bavail * s.bsize; } catch { return null; }
  }

  async function healthItems(lang) {
    const items = await ctx.health(lang);
    const free = diskFree();
    if (free !== null) items.push({ sev: free < 5e9 ? "warn" : "ok", label: localize("数据夹剩余空间", lang, true), detail: (free / 1e9).toFixed(1) + " GB" });
    return items;
  }

  async function page(lang, local) {
    const t = L(lang), cfg = ctx.conf.saved(), items = await healthItems(lang);
    const ICON = { ok: "✓", warn: "⚠", bad: "✗" };
    const health = items.map((x) => `<li class="h-${x.sev}"><b>${ICON[x.sev] || "·"}</b><span>${esc(x.label)}</span><em>${esc(x.detail || "")}</em></li>`).join("");
    const opt = (v, cur, label) => `<option value="${esc(v)}"${String(cur ?? "") === v ? " selected" : ""}>${esc(label)}</option>`;
    const dis = local ? "" : " disabled";
    const mcp = ctx.mcp();
    const logins = ctx.cookies(lang), dflt = logins.find((c) => c.id === ctx.defaultCookies());
    const cookieOpts = opt("", cfg.cookieBrowser, localize("不设", lang, true) + (cfg.cookieBrowser || !dflt ? "" : " (" + dflt.label + ")")) + logins.map((c) => opt(c.id, cfg.cookieBrowser, c.label)).join("");
    // limits and default of a number; and a note when an environment variable decides instead
    const num = (k) => `name="${k}" type="number" min="${TABLE[k].min}" max="${TABLE[k].max}" value="${esc(cfg[k] ?? "")}" placeholder="${TABLE[k].default}"`;
    const env = (k) => (ctx.conf.envOf(k) ? `<small class="env">${localize("环境变量", lang, true)} ${ctx.conf.envOf(k)} ${localize("优先,在这里改没有作用。", lang, true)}</small>` : "");
    const waiting = ctx.conf.pending().length > 0;
    return pageShell({ lang, bar: "settings", title: t`设置 · Linecue`, css: `
  h1{font-size:21px;margin:0 0 16px} h2{font-size:15px;margin:0 0 4px} .sub{color:var(--dim);font-size:13px;margin:0 0 12px}
  ul.health{list-style:none;margin:0;padding:0} ul.health li{display:grid;grid-template-columns:22px 1fr auto;gap:8px;padding:6px 0;border-top:1px solid var(--line)}
  ul.health li:first-child{border-top:0} ul.health em{color:var(--dim);font-style:normal;font-size:13px;text-align:right;overflow-wrap:anywhere}
  .h-ok b{color:var(--ok)} .h-warn b{color:var(--warn)} .h-bad b{color:var(--err)}
  label.f{display:grid;grid-template-columns:200px 1fr;gap:12px;align-items:start;padding:8px 0;border-top:1px solid var(--line)}
  label.f:first-of-type{border-top:0} label.f small{display:block;color:var(--faint);font-size:12px;margin-top:2px} label.f small.env{color:var(--warn)}
  input,select,textarea{font:inherit;color:var(--fg);background:var(--field);border:1px solid var(--line);border-radius:7px;padding:6px 9px;width:100%}
  textarea{min-height:70px;font-family:var(--mono);font-size:13px}
  input:disabled,select:disabled,textarea:disabled{opacity:.55}
  input[type=checkbox]{width:auto}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
  .note{color:var(--dim);font-size:13px} .note a{color:var(--acc)} .lock{color:var(--warn);font-size:13px;margin:0 0 6px}
  #msg{font-size:13px} #msg.ok{color:var(--ok)} #msg.wait{color:var(--warn)} #msg.err{color:var(--err)}
  #updnotes{white-space:pre-wrap;max-height:220px;overflow:auto;font-family:inherit;font-size:13px;background:var(--field);border-radius:8px;padding:10px;margin:8px 0}
  code{font-family:var(--mono);font-size:12.5px;background:var(--field);border:1px solid var(--line);border-radius:5px;padding:1px 5px;word-break:break-all}
  @media (max-width:640px){ label.f{grid-template-columns:1fr;gap:4px} }
`, body: t`<div class="wrap">
<h1>设置</h1>

<div class="card">
  <h2>运行环境</h2><p class="sub">转写要用到的程序与模型。</p>
  <ul class="health">${health}</ul>
  <div class="row"><button class="btn" id="ytdlp">更新 yt-dlp</button><span class="note" id="ytdlpmsg"></span></div>
  ${local ? t`<p class="note" style="margin:12px 0 0">缺什么就到<a href="/setup">安装页</a>下载。 <button class="btn sm" type="button" id="app">加到开始菜单</button> <span id="appmsg"></span></p>` : ""}
</div>

${ctx.release ? t`<div class="card" id="update">
  <h2>更新</h2><p class="sub">现在是 <b>${esc(ctx.release)}</b>。更新只换程序,任务、字幕与设置都不动;新版起不来会自动换回旧版。</p>
  <p class="note" id="updsay" role="status"></p><pre id="updnotes" hidden></pre><p class="note" id="updpage" hidden><a target="_blank" rel="noopener">在 GitHub 上看这一版</a></p>
  <div class="row"><button class="btn pri" type="button" id="updgo" hidden></button><button class="btn" type="button" id="updlook">查看有没有新版</button><button class="btn" type="button" id="updback" hidden></button></div>
  ${local ? "" : t`<p class="lock" style="margin:10px 0 0">🔒 只能在运行 Linecue 的电脑上更新或退回。</p>`}
</div>

` : ""}<form id="f">
<div class="card">
  <h2>常用</h2><p class="sub">在任何一台设备上都能改。保存后马上生效。</p>
  <label class="f"><span>界面语言<small>中文/EN 链接只改这台设备的浏览器;这里改的是默认值与 MCP 回答。</small></span>
    <select name="lang">${opt("", cfg.lang, localize("不设(中文)", lang, true))}${opt("zh", cfg.lang, "中文")}${opt("en", cfg.lang, "English")}${opt("auto", cfg.lang, localize("跟浏览器/系统", lang, true))}</select></label>
  <label class="f"><span>默认登录来源<small>新任务预先选中的 YouTube 登录来源。</small>${env("cookieBrowser")}</span><select name="cookieBrowser">${cookieOpts}</select></label>
  <label class="f"><span>保留任务数<small>超过就删掉最旧的任务和它的文件(下次开始新任务时)。</small>${env("keepJobs")}</span><input ${num("keepJobs")}></label>
  <label class="f"><span>同时转写<small>显卡够大才调高。</small>${env("maxConcurrent")}</span><input ${num("maxConcurrent")}></label>
  ${ctx.release ? t`<label class="f"><span>查看新版<small>每天问一次 GitHub 有没有新版。不会自动安装。</small></span>
    <select name="updates">${opt("", cfg.updates === "off" ? "off" : "", localize("每天", lang, true))}${opt("off", cfg.updates, localize("关掉", lang, true))}</select></label>` : ""}
</div>

<div class="card">
  <h2>这台电脑</h2><p class="sub">文件夹与网络。保存后要重启服务才生效。</p>
  ${local ? "" : t`<p class="lock">🔒 这些只能在运行 Linecue 的电脑上改(从别的设备改错了可能连不回来)。</p>`}
  <label class="f"><span>允许的文件夹<small>MCP 与本地文件只能用这些文件夹里的文件。每行一个。</small></span><textarea name="allowedRoots"${dis}>${esc((cfg.allowedRoots || []).join("\n"))}</textarea></label>
  <label class="f"><span>审阅文件夹<small>字幕、审阅清单(review.json)与影音放这里,主页会列出来,编辑器能直接打开。</small></span><input name="inboxRoot" value="${esc(cfg.inboxRoot ?? "")}"${dis}></label>
  <label class="f"><span>模型文件夹<small>不填 = 数据夹里的 models。</small>${env("modelsDir")}</span><input name="modelsDir" value="${esc(cfg.modelsDir ?? "")}"${dis}></label>
  <label class="f"><span>谁能打开<small>想用手机或别的电脑打开时才要改。</small>${env("bind")}</span>
    <select name="bind"${dis}>${opt("", cfg.bind, localize("默认(只有这台电脑)", lang, true))}${opt("local", cfg.bind, localize("只有这台电脑", lang, true))}${opt("tailscale", cfg.bind, localize("我的 Tailscale 设备", lang, true))}${opt("all", cfg.bind, localize("家里网络上的设备", lang, true))}</select></label>
  <label class="f"><span>别的设备<small>别的设备要不要先在「设备」页用 6 位码配对。自动 = 只开给 Tailscale 时不用,开给家里的网络时要。</small></span>
    <select name="devices"${dis}>${opt("", cfg.devices, localize("自动", lang, true))}${opt("trust-tailnet", cfg.devices, localize("Tailscale 设备不用配对", lang, true))}${opt("pair", cfg.devices, localize("每台设备都要配对", lang, true))}</select></label>
  <label class="f"><span>端口<wbr>${env("port")}</span><input ${num("port")}${dis}></label>
  <label class="f"><span>额外的地址名<small>用自己的网址打开时填,空格分开。</small></span><input name="allowedHosts" value="${esc((cfg.allowedHosts || []).join(" "))}"${dis}></label>
</div>

<div class="row"><button class="btn pri" type="submit" id="save">保存</button><span id="msg" class="wait">${waiting ? (ctx.supervised ? t`有改动要重启服务才生效。` : t`有改动要关掉 Linecue 再重新打开才生效。`) : ""}</span>
  <button class="btn" type="button" id="restart"${waiting && ctx.supervised ? "" : " hidden"}>↻ 现在重启</button></div>
</form>

<div class="card" style="margin-top:16px">
  <h2>这台设备</h2><p class="sub">只存在这个浏览器里。</p>
  <label class="f"><span>通知里显示视频标题<small>关掉后通知只说「有一个任务完成」,锁屏上不露标题。</small></span><input type="checkbox" id="titles"></label>
</div>

<div class="card">
  <h2>关于</h2>
  <p class="note">版本 <code>${esc(version() || "?")}</code>${ctx.supervised ? "" : t` · 出错时不会自动重新启动`}</p>
  ${ctx.supervised ? t`<div class="row"><button class="btn" type="button" id="again">重启服务</button><span class="note" id="againmsg" role="status">不对劲时可以试试。</span></div>` : ""}
  ${local ? t`<p class="note">数据夹 <code>${esc(ctx.dataDir)}</code></p>
  <p class="note">MCP 地址 <code>${esc(mcp.url)}</code> · 密钥 <code id="tok" data-t="${esc(mcp.token)}">••••••••</code> <button class="btn" type="button" id="showtok">显示</button></p>` : t`<p class="note">数据夹与 MCP 密钥只在运行 Linecue 的电脑上显示。</p>`}
</div>
</div>
${script(lang)}` });
  }

  // -> Response or null
  async function route(req, p, lang, local) {
    if (p === "/settings" && req.method === "GET")
      return new Response(await page(lang, local), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (p === "/api/settings" && req.method === "POST") {
      const body = await readJson(req);
      try { return Response.json(save(body.changes, local, lang)); }
      catch (e) { throw new Problem("bad_setting", { text: e.message }); }
    }
    if (p === "/api/settings/restart" && req.method === "POST") {
      if (!ctx.supervised) throw new Problem("no_watchdog");
      ctx.requestRestart("settings changed");
      return Response.json({ ok: true, busy: ctx.busy() });
    }
    if (p === "/api/settings/ytdlp" && req.method === "POST") {
      let r;
      try { r = await ctx.updateYtdlp(); } catch (e) { throw new Problem("update_failed", { text: e.message }); }
      if (!r.ok) throw new Problem("update_failed", { text: (r.output || []).join(" ") });
      return Response.json(r);
    }
    return null;
  }
  return { route };
}

const CLIENT = `(() => {
  const $ = (id) => document.getElementById(id);
  const f = $("f"), msg = $("msg");
  const say = (s, ok) => { msg.textContent = s; msg.className = ok ? "ok" : "err"; };
  const initial = {};
  for (const el of f.elements) if (el.name) initial[el.name] = el.value;
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const changes = {};
    for (const el of f.elements) if (el.name && !el.disabled && el.value !== initial[el.name]) changes[el.name] = el.value;
    if (!Object.keys(changes).length) return say("没有改动。", true);
    $("save").disabled = true;
    try {
      const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ changes }) });
      const j = await r.json();
      if (!j.ok) return say(j.error || "保存失败", false);
      for (const k of j.changed) initial[k] = f.elements[k].value;
      if (!j.changed.length) return say("没有改动。", true);
      say(!j.restart ? "已保存,马上生效。" : j.supervised ? "已保存。有改动要重启服务才生效。" : "已保存。有改动要关掉 Linecue 再重新打开才生效。", true);
      $("restart").hidden = !(j.restart && j.supervised);
    } catch (err) { say("保存失败:" + err.message, false); }
    finally { $("save").disabled = false; }
  });
  $("restart").addEventListener("click", async () => {
    $("restart").disabled = true;
    const r = await fetch("/api/settings/restart", { method: "POST" }).then((x) => x.json()).catch(() => ({ ok: false }));
    if (!r.ok) { say(r.error || "重启失败", false); $("restart").disabled = false; return; }
    say(r.busy ? "有任务在跑:跑完后自动重启。" : "正在重启…", true);
    if (!r.busy) setTimeout(function wait() { fetch("/healthz").then(() => location.reload(), () => setTimeout(wait, 1500)); }, 2500);
  });
  if ($("again")) $("again").addEventListener("click", async () => {
    const b = $("again"), tell = (s) => { $("againmsg").textContent = s; };
    b.disabled = true;
    const h = await fetch("/healthz", { cache: "no-store" }).then((x) => x.json()).catch(() => null);
    const now = !(h && h.jobs && (h.jobs.running || h.jobs.queued)) || confirm("还有任务在跑。\\n\\n确定 = 立即重启并中断它\\n取消 = 等它跑完后自动重启");
    const r = await fetch("/api/restart?force=" + (now ? "1" : "0"), { method: "POST" }).then((x) => x.json()).catch(() => ({ ok: false }));
    if (!r.ok) { b.disabled = false; return tell(r.error || "重启失败"); }
    if (!now) return tell("当前任务跑完后会自动重启。");
    tell("正在重启…");
    let n = 0;
    setTimeout(function wait() {
      fetch("/healthz", { cache: "no-store" }).then(() => location.reload(), () => {
        if (++n > 40) { b.disabled = false; return tell("服务没有回来。在运行 Linecue 的电脑上运行:yt-srt.bat logs"); }
        setTimeout(wait, 1500);
      });
    }, 2500);
  });
  $("ytdlp").addEventListener("click", async () => {
    const b = $("ytdlp"), m = $("ytdlpmsg");
    b.disabled = true; m.textContent = "更新中…";
    const r = await fetch("/api/settings/ytdlp", { method: "POST" }).then((x) => x.json()).catch((e) => ({ ok: false, error: e.message }));
    m.textContent = r.ok ? (r.before === r.after ? "已是最新版:" + r.after : "已更新:" + r.before + " → " + r.after) : "更新失败:" + r.error;
    b.disabled = false;
  });
  if ($("app")) $("app").addEventListener("click", async () => {
    $("app").disabled = true; $("appmsg").textContent = "";
    const r = await fetch("/api/setup/app", { method: "POST" }).then((x) => x.json()).catch((e) => ({ ok: false, error: e.message }));
    $("appmsg").textContent = r.ok ? "✓ 已加到开始菜单" : r.error; $("app").disabled = false;
  });
  if ($("update")) {
    const say = (s, bad) => { $("updsay").textContent = s; $("updsay").style.color = bad ? "var(--err)" : ""; };
    const mb = (n) => (n / 1048576).toFixed(1) + " MB", can = !document.querySelector("#update .lock");
    const ask = (u, b) => fetch("/api/update" + u, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : { cache: "no-store" }).then((r) => r.json());
    let was = null, timer = null, left = 0;
    function show(s) {
      was = s;
      const on = ["getting", "waiting", "swapping"].includes(s.phase), l = s.last;
      if (s.phase === "getting") say("正在下载 " + (s.size ? mb(s.got) + " / " + mb(s.size) : "…"));
      else if (s.phase === "waiting") say("等正在跑的任务结束后更换…");
      else if (s.phase === "swapping") say("正在更换到 " + s.to + ",页面会自动回来…");
      else if (s.phase === "ask") say("这些附加模块在 " + s.to + " 里会停用:" + s.off.join(", "), true);
      else if (s.phase === "failed") say("没有更新成功,什么都没改:" + s.problem, true);
      else if (l && l.state === "failed" && l.from === s.version) say(l.to + " 起不来,已换回 " + l.from + "。原因:" + l.why, true);
      else if (s.newer) say("有新版 " + s.newer);
      else say(s.checked ? "已是最新版。上次查看:" + new Date(s.checked).toLocaleString() : "还没查看过。");
      $("updnotes").hidden = !s.notes; $("updnotes").textContent = s.notes;
      $("updpage").hidden = !s.page; if (s.page) $("updpage").firstElementChild.href = s.page;
      $("updgo").hidden = !can || on || !(s.newer || s.phase === "ask"); $("updgo").textContent = s.phase === "ask" ? "仍要更新" : "更新到 " + s.newer;
      $("updback").hidden = !can || on || !s.previous; $("updback").textContent = "退回 " + s.previous;
      $("updlook").hidden = on;
      clearTimeout(timer); if (on) timer = setTimeout(look, 1000);
    }
    async function look() {
      const s = await ask("").catch(() => null);
      if (s && s.ok) { if (was && s.version !== was.version || left && !s.phase) return location.reload(); return show(s); }
      if (was && was.phase === "swapping" || left) { left++; if (left > 150) return say("服务没有回来。在运行 Linecue 的电脑上运行:yt-srt.bat logs", true); }
      timer = setTimeout(look, 1500);
    }
    const act = (id, u, b) => $(id).addEventListener("click", async () => {
      $(id).disabled = true;
      const s = await ask(u, b ? b() : {}).catch((e) => ({ ok: false, error: e.message }));
      $(id).disabled = false;
      if (s.ok) show(s); else say(s.error, true);
    });
    act("updlook", "/check"); act("updgo", "/install", () => ({ anyway: was.phase === "ask" })); act("updback", "/back");
    look();
  }
  const titles = $("titles");
  titles.checked = localStorage.getItem("ytsrt_notify_titles") !== "0";
  titles.addEventListener("change", () => localStorage.setItem("ytsrt_notify_titles", titles.checked ? "1" : "0"));
  const st = $("showtok");
  if (st) st.addEventListener("click", () => { const c = $("tok"); const show = c.textContent.startsWith("•"); c.textContent = show ? c.dataset.t : "••••••••"; st.textContent = show ? "隐藏" : "显示"; });
})();`;
const script = pageScript("settings", CLIENT);
