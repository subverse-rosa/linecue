// bun tests/files-test.mjs — files.js: a save is all or nothing, also when the program dies in the
// middle, when the target is briefly locked, and when another program keeps it open.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { writeAtomic } from "../files.js";

let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = mkdtempSync(join(tmpdir(), "yt-srt-files-"));
const read = (f) => readFileSync(join(D, f), "utf8");
const temps = () => readdirSync(D).filter((f) => f.endsWith(".tmp"));

// Holds a file open from another process the way a Windows program would, until killed.
async function hold(f, access, share) {
  const p = spawn("powershell.exe", ["-NoProfile", "-Command",
    `$h=[IO.File]::Open('${join(D, f)}','Open','${access}','${share}'); 'held'; Start-Sleep 60`], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => p.stdout.once("data", r));
  return p;
}

try {
  writeAtomic(join(D, "a.txt"), "one");
  ok("creates", read("a.txt") === "one");
  writeAtomic(join(D, "a.txt"), "字幕");
  ok("replaces, UTF-8", read("a.txt") === "字幕");
  writeAtomic(join(D, "b.bin"), Buffer.from([0, 255, 10]));
  ok("bytes", readFileSync(join(D, "b.bin")).equals(Buffer.from([0, 255, 10])));

  mkdirSync(join(D, "dir")); writeFileSync(join(D, "dir", "x"), "x");
  let threw = false;
  try { writeAtomic(join(D, "dir"), "no"); } catch { threw = true; }
  ok("failure is reported", threw);
  threw = false;
  try { writeAtomic(join(D, "missing", "x"), "no"); } catch { threw = true; }
  ok("missing folder is reported", threw);
  ok("no temporary files left", temps().length === 0, temps().join());

  // another process saves over and over, then is killed: every read in between must find one
  // complete version (with plain overwriting, reads see empty or cut-off files)
  const big = join(D, "big.json");
  const code = `import { writeAtomic } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "files.js")).href)};
    for (let n = 0; ; n++) { writeAtomic(${JSON.stringify(big)}, JSON.stringify({ n, pad: "x".repeat(4e6), end: n })); if (!n) console.log("go"); }`;
  writeFileSync(join(D, "loop.mjs"), code);
  const seen = new Set(); let reads = 0, broken = 0;
  const look = () => { reads++; try { const v = JSON.parse(readFileSync(big, "utf8")); if (v.n !== v.end) throw 0; seen.add(v.n); } catch { broken++; } };
  for (let i = 0; i < 4; i++) {
    const p = spawn(process.execPath, [join(D, "loop.mjs")], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((r) => p.stdout.once("data", r));
    for (const t0 = Date.now(); Date.now() - t0 < 500;) { look(); await sleep(1); }
    const gone = new Promise((r) => p.once("exit", r));
    p.kill("SIGKILL"); await gone;
    look();
  }
  ok("never half a file", broken === 0, `${broken} of ${reads} reads`);
  ok("the check saw the file change", reads > 20 && seen.size > 5, `${reads} reads, ${seen.size} versions`);
  for (const t of temps()) rmSync(join(D, t));            // a kill may leave its own temporary file

  if (process.platform === "win32") {
    let h = await hold("a.txt", "Read", "ReadWrite");     // a player: others may write, not replace
    writeAtomic(join(D, "a.txt"), "saved while open");
    ok("saved although another program has it open", read("a.txt") === "saved while open");
    h.kill();
    writeFileSync(join(D, "c.txt"), "before");
    h = await hold("c.txt", "Read", "Read");              // others may not write at all
    threw = false;
    try { writeAtomic(join(D, "c.txt"), "after"); } catch { threw = true; }
    ok("locked: reported, old text kept", threw && read("c.txt") === "before");
    h.kill(); await sleep(300);
    writeAtomic(join(D, "c.txt"), "after");
    ok("works once released", read("c.txt") === "after");
    ok("no temporary files left after locks", temps().length === 0, temps().join());
  }
} finally { await sleep(200); try { rmSync(D, { recursive: true, force: true }); } catch {} }
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
