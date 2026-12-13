// legacy.js — removing the supervisor of an older version.
import { HERE } from "./env.js";

// Before the scripts were merged, the supervisor was a standalone watchdog.ps1.
// One left running from that era competes for this port and kills healthy servers.
// It cannot be reasoned with, so remove it on every boot: any powershell process
// whose command line references this folder but is NOT the current yt-srt.ps1.
export function killLegacySupervisors() {
  if (process.platform !== "win32") return { killed: [], others: 0 };
  const dir = HERE.replace(/'/g, "''");
  const ps = [
    "$ErrorActionPreference='SilentlyContinue';",
    "$all = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe' OR Name='pwsh.exe'\";",
    `$legacy = $all | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${dir}*' -and $_.CommandLine -notlike '*yt-srt.ps1*' };`,
    "foreach ($p in $legacy) { \"KILL=$($p.ProcessId)\"; Stop-Process -Id $p.ProcessId -Force };",
    `$cur = @($all | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${dir}*' -and $_.CommandLine -like '*yt-srt.ps1*' -and $_.CommandLine -like '*watchdog*' });`,
    "\"NEW=$($cur.Count)\";",
  ].join(" ");
  try {
    const r = Bun.spawnSync(
      ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { stdout: "pipe", stderr: "pipe" }
    );
    const out = new TextDecoder().decode(r.stdout || new Uint8Array());
    const killed = [...out.matchAll(/KILL=(\d+)/g)].map((m) => Number(m[1]));
    const others = Number(/NEW=(\d+)/.exec(out)?.[1] || 0);
    return { killed, others };
  } catch { return { killed: [], others: 0 }; }
}
