// playlist.js — what is in a YouTube playlist or channel (titles and lengths, nothing is downloaded),
// so that the person can choose which videos become jobs.
import { randomBytes } from "node:crypto";
import { L } from "../i18n.js";
import { Problem } from "../errors.js";
import { MAX_LIST } from "../limits.js";
import { YTDLP, cookieArgs, dropCookies, jsRuntimeArgs } from "./engine.js";
import { NET_ARGS, diagnose, wantsLogin } from "./pipeline.js";
import { log } from "./log.js";

// A link to a whole playlist or channel. The main page's script uses this very function too.
export function isPlaylist(link) {
  let u;
  try { u = new URL(link); } catch { return false; }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
  return (u.pathname === "/playlist" && u.searchParams.has("list")) || /^\/(@[^/]+|(channel|c|user)\/[^/]+)(\/[a-z]*)?$/.test(u.pathname);
}

const SLOW = 120000, AT_ONCE = 2;
let reading = 0;

// -> { title, more, items: [{ id, url, title, sec, off }] }. off: cannot be transcribed (private,
// deleted, or not over yet). more: there are more than MAX_LIST, the rest is left out.
export async function readPlaylist(url, cookies, lang) {
  const t = L(lang);
  if (reading >= AT_ONCE) throw new Problem("too_many", { wait: 10 });
  const job = { id: "list-" + randomBytes(5).toString("hex"), url, cookies, log: [] };
  reading++;
  try {
    const p = Bun.spawn([YTDLP, "--ignore-config", "--flat-playlist", "--yes-playlist", "-J", "--playlist-end", String(MAX_LIST + 1),
      ...jsRuntimeArgs(), ...cookieArgs(job), ...NET_ARGS, url], { stdout: "pipe", stderr: "pipe" });
    let late = false;
    const timer = setTimeout(() => { late = true; p.kill(); }, SLOW);
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    clearTimeout(timer);
    job.log = err.split(/\r?\n/);
    let d = null;
    try { d = JSON.parse(out); } catch {}
    const items = d ? videos(d) : [];
    if (!items.length) {
      log.warn(`could not read the playlist ${url}: ${late ? "too slow" : job.log.filter(Boolean).at(-1) || "no videos in it"}`);
      const usual = t`读不到这个播放清单:可能不存在、是空的,或是私人的。私人的清单要选已登录 YouTube 的来源。`;
      const known = /HTTP Error 429|Too Many Requests/i.test(err) || wantsLogin(job);
      throw new Problem("bad_playlist", { text: late ? t`YouTube 太久没有回应,请再试一次。` : known ? diagnose(job, usual, lang) : usual });
    }
    return { title: String(d.title || "").replace(/ - Videos$/, ""), more: items.length > MAX_LIST, items: items.slice(0, MAX_LIST) };
  } finally { reading--; dropCookies(job); }
}

// A channel is a list of lists (videos, live, Shorts); Shorts are left out of it.
function videos(d) {
  const seen = new Set(), out = [];
  (function walk(list, channel) {
    for (const e of list || []) {
      if (!e) continue;
      if (Array.isArray(e.entries)) { walk(e.entries, true); continue; }
      const link = String(e.url || "");
      if (!/^[\w-]{11}$/.test(e.id || "") || seen.has(e.id) || (channel && link.includes("/shorts/"))) continue;
      seen.add(e.id);
      const title = String(e.title || ""), hidden = /^\[(private|deleted) video\]$/i.test(title) || /^(private|premium_only|subscriber_only)$/.test(e.availability || "");
      out.push({ id: e.id, url: "https://www.youtube.com/watch?v=" + e.id, title: title.slice(0, 300), sec: e.duration > 0 ? Math.round(e.duration) : null,
        off: hidden ? "private" : /^is_(live|upcoming)$/.test(e.live_status || "") ? "live" : "" });
    }
  })(d.entries, false);
  return out;
}
