// The stand-in for yt-dlp, ffmpeg, ffprobe and whisper-cli (stub-tool.mjs) as one .exe: compiled
// once and kept in %TEMP% under the hash of its source. Copy or link it under each tool's name.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function stubTool() {
  const file = join(import.meta.dir, "stub-tool.mjs"), dir = join(tmpdir(), "yt-srt-test-stub");
  const exe = join(dir, createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16) + ".exe");
  if (!existsSync(exe)) {
    mkdirSync(dir, { recursive: true });
    const r = Bun.spawnSync([process.execPath, "build", "--compile", file, "--outfile", exe], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) { console.log("could not build the stub:\n" + r.stderr); process.exit(1); }
  }
  return exe;
}
