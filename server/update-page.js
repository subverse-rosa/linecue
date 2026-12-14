// update-page.js — what the main page and Settings both need to update Linecue (server/update.js):
// asking it, and saying how far it is. A piece of page script: no backticks, backslashes twice.
// A version as people read it: 1.2 for 1.2.0. Releases, tags and folders keep all three numbers.
export function plainVersion(v) { return String(v).replace(/^(\d+\.\d+)\.0$/, "$1"); }
export const UPDATE_JS = `
${plainVersion.toString()}
const updAsk = (u, b) => fetch("/api/update" + u, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : { cache: "no-store" }).then((r) => r.json());
const updOn = (s) => ["getting", "waiting", "swapping"].includes(s.phase);
function updSays(s) {                  // -> [text, is it bad] or null: nothing is going on
  const mb = (n) => (n / 1048576).toFixed(1) + " MB", l = s.last;
  if (s.phase === "getting") return ["正在下载 " + (s.size ? mb(s.got) + " / " + mb(s.size) : "…")];
  if (s.phase === "waiting") return ["等正在跑的任务结束后更换…"];
  if (s.phase === "swapping") return ["正在更换到 " + plainVersion(s.to) + ",页面会自动回来…"];
  if (s.phase === "ask") return ["这些附加模块在 " + plainVersion(s.to) + " 里会停用:" + s.off.join(", "), true];
  if (s.phase === "failed") return ["没有更新成功,什么都没改:" + s.problem, true];
  if (l && l.state === "failed" && l.from === s.version) return [plainVersion(l.to) + " 起不来,已换回 " + plainVersion(l.from) + "。原因:" + l.why, true];
  return null;
}
const UPD_LOST = "服务没有回来。在运行 Linecue 的电脑上运行:yt-srt.bat logs";
`;
