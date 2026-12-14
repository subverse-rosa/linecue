// stub-tool.mjs — a stand-in for yt-dlp, ffmpeg, ffprobe and whisper-cli in tests/server-test.mjs.
// Compiled once into an .exe (bun build --compile) and copied under each tool's name; it acts as
// whichever tool its file name says, writing fixed outputs from YTSRT_STUB_FIXTURES. It never
// touches the network.
import { basename, join } from "node:path";
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";

const name = basename(process.execPath).toLowerCase().replace(/\.exe$/, "");
const args = process.argv.slice(2);
const FIX = process.env.YTSRT_STUB_FIXTURES || ".";
const after = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };

// 1 s of 16 kHz mono silence, a valid wav
function silence(file) {
  const n = 16000, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  writeFileSync(file, b);
}

if (name === "yt-dlp") {
  if (args.includes("--version")) { console.log("2099.01.01"); process.exit(0); }
  if (args.includes("-U")) { console.log("yt-dlp is up to date (2099.01.01)"); process.exit(0); }
  if (args.includes("--flat-playlist")) {
    const url = args.at(-1), v = (id, title, more = {}) => ({ id, title, url: "https://www.youtube.com/watch?v=" + id, duration: 61.4, ...more });
    if (url.includes("gone")) { console.error("ERROR: [youtube:tab] gone: YouTube said: The playlist does not exist."); console.log("null"); process.exit(1); }
    if (url.includes("robot")) { console.error("ERROR: [youtube:tab] x: Sign in to confirm you're not a bot."); process.exit(1); }
    const n = +(/many(\d+)/.exec(url) || [])[1] || 0;
    console.log(JSON.stringify(url.includes("/@") ? { title: "Channel", entries: [{ title: "Channel - Videos", entries: [v("aaaaaaaaaa1", "A talk")] },
        { title: "Channel - Shorts", entries: [v("aaaaaaaaaa2", "A short", { url: "https://www.youtube.com/shorts/aaaaaaaaaa2" })] }] }
      : { title: "讲座 <b>系列</b>", entries: n ? Array.from({ length: n }, (_, i) => v("many" + String(i + 1).padStart(7, "0"), "Part " + (i + 1)))
        : [v("listvideo01", "One"), v("listvideo02", "Two"), v("listvideo01", "One again"), v("listvideo03", "[Private video]", { duration: null }), v("listvideo04", "Soon", { live_status: "is_upcoming" }), null] }));
    process.exit(0);
  }
  const tpl = after("-o");
  if (!tpl) { console.error("stub yt-dlp: no -o"); process.exit(2); }
  const jar = after("--cookies");
  if (jar) {                                   // like the real one: read the cookies, then write them back
    console.log("stub: login " + (readFileSync(jar, "utf8").includes("CANARY_COOKIE") ? "received" : "missing"));
    appendFileSync(jar, "# written back by yt-dlp\n");
  }
  if (args[args.length - 1].includes("slow")) await new Promise((r) => setTimeout(r, 4000));
  if (args[args.length - 1].includes("robot") && !jar) { console.error("ERROR: [youtube] robot: Sign in to confirm you're not a bot."); process.exit(1); }
  if (args[args.length - 1].includes("fail")) { console.error("stub yt-dlp: told to fail"); process.exit(1); }
  writeFileSync(tpl.replace("%(ext)s", "info.json"), JSON.stringify({ id: "test", title: "Test video", language: "en" }));
  if (!args.includes("--skip-download")) {
    for (const p of [25, 50, 100]) console.log(`[download] ${p.toFixed(1)}% of 1.00MiB`);
    silence(tpl.replace("%(ext)s", "wav"));
  }
  process.exit(0);
}
if (name === "ffmpeg") {
  if (args.includes("-version")) { console.log("ffmpeg version stub"); process.exit(0); }
  const out = args[args.length - 1], from = after("-i");
  if (from && readFileSync(from).subarray(0, 7).toString() === "#EXTM3U") { console.error("stub ffmpeg: invalid data"); process.exit(1); }
  if (/source\.\w+$/.test(from) && !args.includes("-format_whitelist")) { console.error("stub ffmpeg: an upload without its whitelist"); process.exit(1); }
  if (/\.(mp3|m4a)$/i.test(out)) copyFileSync(join(FIX, "audio.mp3"), out);
  else silence(out);
  process.exit(0);
}
if (name === "ffprobe") { console.log("5.680000"); process.exit(0); }
if (name === "nvidia-smi") {                   // YTSRT_STUB_SMI: the cards; "old:" an old driver, which does not know compute_cap
  const said = process.env.YTSRT_STUB_SMI || "", old = said.startsWith("old:");
  if (!said || (old && args.join().includes("compute_cap"))) { console.log("Field is not a valid field to query."); process.exit(2); }
  console.log(said.replace("old:", "").replaceAll("|", "\r\n"));
  process.exit(0);
}
if (name === "whisper-cli") {
  if (process.env.YTSRT_STUB_NOGPU && process.execPath.includes("whisper-gpu")) console.error("whisper_backend_init_gpu: no GPU found");
  const base = after("-of");
  if (!base) { console.error("stub whisper: no -of"); process.exit(2); }
  for (const p of [0, 50, 100]) console.error(`whisper_print_progress_callback: progress = ${p}%`);
  copyFileSync(join(FIX, "out.srt"), base + ".srt");
  copyFileSync(join(FIX, "out.json"), base + ".json");
  process.exit(0);
}
console.error("stub-tool: unknown name " + name);
process.exit(3);
