// settings.js — the Settings page: whether it can transcribe, how it transcribes, language and
// notifications, updates, and Advanced (folders, connecting Claude, restart). Who may open Linecue
// is on the Devices page (devices.js). The fields and the save bar are in server/settings-form.js.
//
// What may be changed from where:
//   • "common" settings (language, login source, jobs kept, concurrent jobs) from any device that
//     can open the page;
//   • "this PC" settings (folders; on the Devices page: network, port) only from the PC running Linecue — see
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
import { FORM_CSS, formFields, formScript, saveBar } from "./server/settings-form.js";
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
    if (free !== null) items.push({ key: "space", sev: free < 5e9 ? "warn" : "ok", label: localize("磁盘空间", lang, true), detail: L(lang)`${(free / 1e9).toFixed(1)} GB 可用` });
    return items;
  }

  async function page(lang, local) {
    const t = L(lang), { cfg, opt, num, env } = formFields(ctx.conf, lang);      // reads config.json again, so before its health
    const items = await healthItems(lang);
    const ICON = { ok: "✓", warn: "⚠", bad: "✗" }, worst = ["bad", "warn"].find((s) => items.some((x) => x.sev === s)) || "ok";
    const health = items.map((x) => `<li class="h-${x.sev}"><b>${ICON[x.sev] || "·"}</b><span>${esc(x.label)}</span><em>${esc(x.detail || "")}</em></li>`).join("");
    const find = (key) => items.find((x) => x.key === key)?.detail || "", word = (s) => localize(s, lang, true);
    const dis = local ? "" : " disabled", mcp = ctx.mcp(), usual = cfg.cookieBrowser || ctx.defaultCookies();
    // What applies when nothing is saved is shown as the choice it amounts to, not as "not set".
    const cookieOpts = ctx.cookies(lang).map((c) => opt(c.id === usual ? cfg.cookieBrowser || "" : c.id, cfg.cookieBrowser, c.label)).join("");
    return pageShell({ lang, bar: "settings", title: t`设置 · Linecue`, css: FORM_CSS + `
  ul.health{list-style:none;margin:0;padding:0} ul.health li{display:grid;grid-template-columns:22px minmax(90px,auto) 1fr;gap:8px;padding:6px 0;border-top:1px solid var(--line)}
  ul.health em{color:var(--dim);font-style:normal;font-size:13px;text-align:right;overflow-wrap:anywhere}
  .h-ok b,b.h-ok{color:var(--ok)} .h-warn b,b.h-warn{color:var(--warn)} .h-bad b,b.h-bad{color:var(--err)}
  #updnotes{white-space:pre-wrap;max-height:220px;overflow:auto;font-family:inherit;font-size:13px;background:var(--field);border-radius:8px;padding:10px;margin:8px 0}
`, body: t`<div class="wrap">
<h1>设置</h1>
<form id="f">

<details class="card" id="ready"${worst === "ok" ? "" : " open"}>
  <summary><b class="h-${worst}">${ICON[worst]}</b><h2>${worst === "ok" ? t`可以转写了` : worst === "warn" ? t`可以转写,有一处要看看` : t`有东西要处理`}</h2><small>${esc([find("whisper"), find("space")].filter(Boolean).join(" · "))}</small></summary>
  <ul class="health">${health}</ul>
  ${local ? t`<p class="note" style="margin:10px 0 0">缺什么就到<a href="/setup">安装页</a>下载。</p>` : ""}
</details>

<div class="card">
  <h2>转写任务</h2>
  <label class="f"><span>新任务的 YouTube 登录来源<small>每个任务还可以另外选。</small>${env("cookieBrowser")}</span><select name="cookieBrowser">${cookieOpts}</select></label>
  <label class="f"><span>保留几个任务<small>超过就删掉最旧的任务和它的文件(下次开始新任务时)。标了「保留」的不删,也不算在内。</small>${env("keepJobs")}</span><input ${num("keepJobs")}></label>
  <label class="f"><span>同时转写几个<small>显卡够大才调高。</small>${env("maxConcurrent")}</span><input ${num("maxConcurrent")}></label>
</div>

<div class="card">
  <h2>语言与通知</h2>
  <label class="f"><span>语言<small>给每台设备用,也是回答 Claude 时用的语言。右上角的按钮只改这个浏览器。</small></span>
    <select name="lang">${opt("auto", cfg.lang, word("跟浏览器一样"))}${opt(cfg.lang ? "zh" : "", cfg.lang, "中文")}${opt("en", cfg.lang, "English")}</select></label>
  <label class="f side"><span>通知里显示视频标题<small>关掉后锁屏上不露标题。只改这个浏览器。</small></span><input type="checkbox" id="titles"></label>
</div>

<div class="card"${ctx.release ? ` id="update"` : ""}>
  <h2>更新</h2>
  ${ctx.release ? t`<p class="note">现在是 <b>${esc(ctx.release)}</b>。更新只换程序,任务、字幕与设置都不动;新版起不来会自动换回旧版。</p>
  <p class="note" id="updsay" role="status"></p><pre id="updnotes" hidden></pre><p class="note" id="updpage" hidden><a target="_blank" rel="noopener">在 GitHub 上看这一版</a></p>
  <div class="row" style="margin:0 0 10px"><button class="btn pri" type="button" id="updgo" hidden></button><button class="btn" type="button" id="updlook">查看有没有新版</button><button class="btn" type="button" id="updback" hidden></button></div>
  ${local ? "" : t`<p class="lock">🔒 只能在运行 Linecue 的电脑上更新或退回。</p>`}
  <label class="f"><span>自动查看新版<small>每天问一次 GitHub 有没有新版。不会自动安装。</small></span>
    <select name="updates">${opt("", cfg.updates === "off" ? "off" : "", word("每天"))}${opt("off", cfg.updates, word("关掉"))}</select></label>`
  : t`<p class="note">版本 <code>${esc(version() || "?")}</code></p>`}
  <div class="f side"><span>yt-dlp ${esc(find("ytdlp"))}<small>从 YouTube 下载用的程序。下载失败时先更新它。</small><small id="ytdlpmsg" role="status"></small></span><button class="btn" type="button" id="ytdlp">更新 yt-dlp</button></div>
</div>

<details class="card" id="more">
  <summary><h2>进阶</h2><small>文件夹、连接 Claude、重启</small></summary>
  <h3>文件夹</h3>
  ${local ? "" : t`<p class="lock">🔒 只能在运行 Linecue 的电脑上改。</p>`}
  <label class="f wide"><span>Claude 可以用的文件夹<small>Claude 经 Linecue 只能用这些文件夹里的文件。每行一个。</small></span><textarea name="allowedRoots"${dis}>${esc((cfg.allowedRoots || []).join("\n"))}</textarea></label>
  <label class="f wide"><span>审阅文件夹<small>字幕、审阅清单(review.json)与影音放这里,主页会列出来,编辑器能直接打开。</small></span><input name="inboxRoot" value="${esc(cfg.inboxRoot ?? "")}"${dis}></label>
  <label class="f wide"><span>模型文件夹<small>不填 = 数据夹里的 models。</small>${env("modelsDir")}</span><input name="modelsDir" value="${esc(cfg.modelsDir ?? "")}"${dis}></label>
  <h3>连接 Claude(MCP)</h3>
  ${local ? t`<div class="f side"><span>地址<small><code>${esc(mcp.url)}</code></small></span><button class="btn sm" type="button" data-copy="${esc(mcp.url)}">复制</button></div>
  <div class="f side"><span>密钥<small><code id="tok" data-t="${esc(mcp.token)}">••••••••</code></small></span><span><button class="btn sm" type="button" id="showtok">显示</button> <button class="btn sm" type="button" data-copy="${esc(mcp.token)}">复制</button></span></div>`
  : t`<p class="lock">🔒 地址与密钥只在运行 Linecue 的电脑上显示。</p>`}
  ${local || ctx.supervised ? t`<h3>程序</h3>` : ""}
  ${local ? t`<div class="f side"><span>数据夹<small><code>${esc(ctx.dataDir)}</code></small></span><button class="btn sm" type="button" data-copy="${esc(ctx.dataDir)}">复制</button></div>
  <div class="f side"><span>开始菜单的图标<small id="appmsg" role="status"></small></span><button class="btn" type="button" id="app">加到开始菜单</button></div>` : ""}
  ${ctx.supervised ? t`<div class="f side"><span>重启服务<small id="againmsg" role="status">不对劲时可以试试。</small></span><button class="btn" type="button" id="again">重启服务</button></div>` : ""}
</details>

${saveBar(ctx.conf, ctx.supervised, lang)}
</form>
</div>
${formScript(lang)}${script(lang)}` });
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
      const port = ctx.conf.pending().includes("port") ? ctx.conf.saved().port ?? TABLE.port.default : undefined;   // the page must look for us there
      return Response.json({ ok: true, busy: ctx.busy(), port, was: ctx.conf.get("port") });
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
