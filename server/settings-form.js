// settings-form.js — what the Settings and Devices pages share: fields for settings in config.json,
// and the bar that saves them. The bar stays at the bottom of the window; it shows only when there is
// something to save, to say, or to restart for. Both pages have one <form id="f"> holding every field
// with the name of a setting, and post to /api/settings (settings.js).
import { L, localize } from "../i18n.js";
import { TABLE } from "../config.js";
import { pageScript } from "../webapp.js";
import { esc } from "../ui.js";

export const FORM_CSS = `
  h1{font-size:21px;margin:0 0 16px} h2{font-size:15px;margin:0 0 6px} h3{font-size:13.5px;margin:22px 0 2px}
  .note{color:var(--dim);font-size:13.5px;margin:0 0 10px} .note a{color:var(--acc)} .lock{color:var(--warn);font-size:13px;margin:6px 0}
  .f{display:grid;grid-template-columns:1fr minmax(0,260px);gap:6px 20px;align-items:start;padding:10px 0;border-top:1px solid var(--line)}
  h2 + .f,h3 + .f{border-top:0} .f.wide{grid-template-columns:1fr} .f.side{grid-template-columns:1fr auto;align-items:center}
  .f small{display:block;color:var(--dim);font-size:12.5px;margin-top:1px} .card small.env{display:block;color:var(--warn)}
  .f input,.f select,.f textarea{font:inherit;color:var(--fg);background:var(--field);border:1px solid var(--line);border-radius:7px;padding:6px 9px;width:100%}
  .f textarea{min-height:64px;font-family:var(--mono);font-size:13px}
  .f input[type=checkbox]{width:18px;height:18px;margin:0} input:disabled,select:disabled,textarea:disabled{opacity:.55}
  details > summary{cursor:pointer;list-style:none;display:flex;align-items:baseline;gap:9px}
  details > summary::-webkit-details-marker{display:none} details > summary h2{margin:0}
  details > summary::after{content:"›";margin-left:auto;color:var(--dim);font-size:18px;line-height:1} details[open] > summary::after{transform:rotate(90deg)}
  details > summary small{color:var(--dim);font-size:13px} details[open] > summary{margin-bottom:10px}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px}
  code{font-family:var(--mono);font-size:12.5px;background:var(--field);border:1px solid var(--line);border-radius:5px;padding:1px 5px;overflow-wrap:anywhere}
  .savebar{position:sticky;bottom:12px;z-index:5;display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--head);border:1px solid var(--line2);border-radius:12px;padding:10px 14px}
  #msg{flex:1;min-width:180px;font-size:13.5px} #msg.ok{color:var(--ok)} #msg.wait{color:var(--warn)} #msg.err{color:var(--err)}
  @media (max-width:640px){ .f:not(.side){grid-template-columns:1fr} details > summary{padding:11px 0;margin:-11px 0} details[open] > summary{margin-bottom:0} .f input,.f select{min-height:44px} .f input[type=checkbox]{min-height:0} }
`;

// opt: one choice of a <select>; num: the attributes of a number field; env: a note when an
// environment variable decides instead.
export function formFields(conf, lang) {
  const cfg = conf.saved();
  return {
    cfg,
    opt: (v, cur, label) => `<option value="${esc(v)}"${String(cur ?? "") === v ? " selected" : ""}>${esc(label)}</option>`,
    num: (k) => `name="${k}" type="number" required min="${TABLE[k].min}" max="${TABLE[k].max}" value="${esc(cfg[k] ?? TABLE[k].default)}"`,
    env: (k) => (conf.envOf(k) ? `<small class="env">${localize("环境变量", lang, true)} ${conf.envOf(k)} ${localize("优先,在这里改没有作用。", lang, true)}</small>` : ""),
  };
}

export function saveBar(conf, supervised, lang) {
  const t = L(lang), waiting = conf.pending().length > 0;
  return t`<div class="savebar" id="savebar"${waiting ? "" : " hidden"}><span id="msg" class="wait">${waiting ? (supervised ? t`有改动要重启服务才生效。` : t`有改动要关掉 Linecue 再重新打开才生效。`) : ""}</span>
  <button class="btn" type="button" id="undo" hidden>不改了</button><button class="btn pri" type="submit" id="save" hidden>保存</button>
  <button class="btn pri" type="button" id="restart"${waiting && supervised ? "" : " hidden"}>↻ 现在重启</button></div>`;
}

export const formScript = pageScript("form", `(() => {
  const $ = (id) => document.getElementById(id), f = $("f"), msg = $("msg"), bar = $("savebar"), again = $("restart");
  const now = () => Object.fromEntries(new FormData(f));                    // what is disabled is left out
  f.reset();                                                                // a browser may bring back what was typed before a reload
  let initial = now(), hide = null, waiting = msg.textContent, leaving = false;
  const changes = () => { const a = now(), c = {}; for (const k in a) if (a[k] !== initial[k]) c[k] = a[k]; return c; };
  const dirty = () => Object.keys(changes()).length > 0;
  function show(text, kind) {
    clearTimeout(hide);
    const d = dirty();
    msg.textContent = text || (d ? "有改动还没保存。" : waiting); msg.className = kind || (d ? "" : "wait");
    $("save").hidden = $("undo").hidden = !d; again.hidden = d || !again.dataset.on;
    bar.hidden = !msg.textContent;
    if (kind === "ok" && !d && !waiting) hide = setTimeout(() => { bar.hidden = true; }, 4000);
  }
  if (!again.hidden) again.dataset.on = "1";
  f.addEventListener("input", () => show());
  f.addEventListener("invalid", (e) => { const d = e.target.closest("details"); if (d) d.open = true; }, true);   // or the browser has nowhere to point at
  $("undo").addEventListener("click", () => { f.reset(); show(); });
  window.addEventListener("beforeunload", (e) => { if (!leaving && dirty()) e.preventDefault(); });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = changes(), sent = now();
    if (!Object.keys(c).length) return show();
    $("save").disabled = true;
    try {
      const j = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ changes: c }) }).then((r) => r.json());
      if (!j.ok) return show(j.error || "保存失败", "err");
      initial = sent;
      for (const el of f.elements) {                                        // what "undo" goes back to from now on
        if (!el.name) continue;
        if (el.type === "radio") el.defaultChecked = el.value === sent[el.name];
        else if (el.options) for (const o of el.options) o.defaultSelected = o.value === sent[el.name];
        else if (el.name in sent) el.defaultValue = sent[el.name];
      }
      if (j.restart && j.supervised) again.dataset.on = "1"; else delete again.dataset.on;
      waiting = !j.restart ? "" : j.supervised ? "有改动要重启服务才生效。" : "有改动要关掉 Linecue 再重新打开才生效。";
      show(!j.restart ? "已保存,马上生效。" : j.supervised ? "已保存。有改动要重启服务才生效。" : "已保存。有改动要关掉 Linecue 再重新打开才生效。", j.restart ? "wait" : "ok");
    } catch (err) { show("保存失败:" + err.message, "err"); }
    finally { $("save").disabled = false; }
  });
  again.addEventListener("click", async () => {
    again.disabled = true;
    const r = await fetch("/api/settings/restart", { method: "POST" }).then((x) => x.json()).catch(() => ({ ok: false }));
    if (!r.ok) { show(r.error || "重启失败", "err"); again.disabled = false; return; }
    show(r.busy ? "有任务在跑:跑完后自动重启。" : "正在重启…", "ok"); clearTimeout(hide);
    if (r.busy) return;
    leaving = true;
    if (r.port && location.port === String(r.was)) { setTimeout(() => { location.port = r.port; }, 6000); return; }   // it comes back at another address
    let n = 0;
    setTimeout(function wait() {
      fetch("/healthz", { cache: "no-store" }).then(() => location.reload(), () => {
        if (++n > 40) return show("服务没有在这个地址回来。在运行 Linecue 的电脑上从开始菜单打开 Linecue。", "err");
        setTimeout(wait, 1500);
      });
    }, 2500);
  });
  // data-copy: the text to copy, on a button of either page
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy]");
    if (!b) return;
    let ok = false;
    try { await navigator.clipboard.writeText(b.dataset.copy); ok = true; }
    catch {                                                                 // plain http from another device has no clipboard
      const x = document.createElement("textarea"); x.value = b.dataset.copy; x.style.cssText = "position:fixed;opacity:0"; document.body.append(x); x.select();
      try { ok = document.execCommand("copy"); } catch {}
      x.remove();
    }
    const was = b.dataset.was || (b.dataset.was = b.textContent);
    b.textContent = ok ? "✓ 已复制" : "没有复制成"; setTimeout(() => { b.textContent = was; }, 1500);
  });
})();`);
