// bun tests/hardware-test.mjs — server/hardware.js: what PCs of many kinds get, and that yt-srt.ps1
// (a setup in the console) says the same about the graphics card.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advise, readCards, threadsFor } from "../server/hardware.js";
import { stubTool } from "./fixtures/stub.mjs";

let fail = 0, pass = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };
const GB = 1024;

// ---- the card: what nvidia-smi says -> usable or why not
const CARDS = [
  ["RTX 5090", "NVIDIA GeForce RTX 5090, 32607, 591.44, 12.0", ""],
  ["RTX 3060", "NVIDIA GeForce RTX 3060, 12288, 551.86, 8.6", ""],
  ["GTX 1050", "NVIDIA GeForce GTX 1050, 2048, 528.02, 6.1", ""],
  ["MX150 with an old driver", "NVIDIA GeForce MX150, 2048, 472.12, 6.1", "driver"],
  ["GT 710", "NVIDIA GeForce GT 710, 2048, 475.14, 3.5", "old"],
  ["1 GB card", "NVIDIA GeForce GTX 750, 1024, 551.86, 5.0", "memory"],
  ["an old driver that does not know compute_cap", "old:NVIDIA GeForce GTX 960, 4096, 456.71", "driver"],
  ["two cards: the one that can", "NVIDIA GeForce GT 730, 4096, 551.86, 3.5|NVIDIA GeForce GTX 1650, 3900, 551.86, 7.5", ""],
  ["two that can: the roomier", "Quadro P400, 2048, 551.86, 6.1|NVIDIA RTX A2000, 6138, 551.86, 8.6", ""],
];
for (const [what, said, why] of CARDS) ok("card: " + what, readCards(said.replace("old:", "").replaceAll("|", "\r\n"))?.why === why, JSON.stringify(readCards(said)));
ok("roomier card picked", readCards(CARDS.at(-1)[1].replace("|", "\n")).mb === 6138);
for (const s of ["", "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.", "No devices were found"]) ok("no card: " + s, readCards(s) === null);

// ---- which model
const PCS = [
  ["24 GB card", { cardMB: 24564, ramMB: 64 * GB, threads: 32 }, "large-v3", []],
  ["6 GB card", { cardMB: 6144, ramMB: 16 * GB, threads: 12 }, "large-v3", []],
  ["4 GB card", { cardMB: 4096, ramMB: 16 * GB, threads: 8 }, "large-v3-turbo", ["large-v3"]],
  ["2 GB card", { cardMB: 2048, ramMB: 8 * GB, threads: 8 }, "small", ["large-v3", "large-v3-turbo"]],
  ["fast laptop, no card", { ramMB: 31 * GB, threads: 16 }, "small", []],
  ["8 GB laptop", { ramMB: 7.8 * GB, threads: 8 }, "small", ["large-v3"]],
  ["4 GB laptop", { ramMB: 3.9 * GB, threads: 4 }, "small", ["large-v3", "large-v3-turbo"]],
  ["2 GB PC", { ramMB: 2 * GB, threads: 2 }, "base", ["large-v3", "large-v3-turbo", "small"]],
];
for (const [what, pc, best, tight] of PCS) {
  const a = advise(pc);
  ok("model: " + what, a.best === best && a.tight.join() === tight.join() && a.offer.includes(best) && !a.tight.includes(a.best), JSON.stringify(a));
}
ok("base only offered to weak PCs", advise(PCS[6][1]).offer.includes("base") && !advise(PCS[4][1]).offer.includes("base") && !advise(PCS[3][1]).offer.includes("base"));

// ---- threads
for (const [n, at, want] of [[1, 1, 1], [2, 1, 2], [4, 1, 4], [6, 1, 4], [8, 1, 4], [12, 1, 6], [16, 1, 8], [32, 1, 16], [64, 1, 16], [32, 4, 4]]) ok(`threads: ${n} / ${at}`, threadsFor(n, at) === want, threadsFor(n, at));

// ---- the console setup agrees (it looks nothing up: no piece is asked for)
if (process.platform === "win32") {
  const T = mkdtempSync(join(tmpdir(), "yt-srt-hardware-")), smi = join(T, "nvidia-smi.exe");
  copyFileSync(stubTool(), smi);
  const ask = (env, ...more) => Bun.spawnSync(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, "..", "yt-srt.ps1"), "setup", "-Public", "-DryRun", "-Only", "nothing", ...more],
    { env: { ...process.env, PSModulePath: "", YTSRT_DATA: T, YTSRT_SMI: smi, ...env }, stdout: "pipe", stderr: "pipe" });
  const SAYS = { "": "will use the CUDA build", old: "too old for CUDA", memory: "less than 2 GB", driver: "driver is too old" };
  for (const [what, said, why] of CARDS) {
    const r = ask({ YTSRT_STUB_SMI: said }), out = r.stdout.toString();
    ok("console: " + what, r.exitCode === 0 && out.includes(SAYS[why]), out + r.stderr);
  }
  ok("console: no answer from the driver", ask({ YTSRT_STUB_SMI: "" }).stdout.toString().includes("none that can be used"));
  ok("console: Windows on ARM", ask({ YTSRT_STUB_SMI: CARDS[0][1], YTSRT_ARCH: "ARM64" }).stdout.toString().includes("none that can be used"));
  try { rmSync(T, { recursive: true, force: true }); } catch {}
}
console.log(fail ? `${fail} failed, ${pass} passed` : `all passed (${pass})`);
process.exit(fail ? 1 : 0);
