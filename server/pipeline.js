// pipeline.js — one job from link (or file) to subtitles: yt-dlp, ffmpeg, whisper, then the
// confidence report. jobs.js decides when it runs.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { L } from "../i18n.js";
import { T_CONTENT, T_FUNC, buildReport } from "../lowconf.js";
import { writeAtomic } from "../files.js";
import { JOBS_DIR, conf } from "./env.js";
import { YTDLP, cookieArgs, dropCookies, dtwPreset, ffmpegDir, jsRuntimeArgs, modelDir, recommendedLogin, whisperCpuExe, whisperExe } from "./engine.js";
import { threads } from "./hardware.js";
import { changed, saveMeta } from "./jobs.js";
import { log } from "./log.js";
import { UPLOAD_ARGS } from "./uploads.js";

// Be a polite client: YouTube hands out 429s to anything that hammers it.
export const NET_ARGS = [
  "--retries", "10",
  "--extractor-retries", "5",
  "--retry-sleep", "extractor:exp=2:60",
  "--sleep-requests", "1.5",
  "--socket-timeout", "30",
];

function findFile(dir, ext) {
  if (!existsSync(dir)) return null;
  const hit = readdirSync(dir).find((f) => f.toLowerCase().endsWith(ext));
  return hit ? join(dir, hit) : null;
}

function readInfo(dir) {
  const f = findFile(dir, ".info.json");
  if (!f) return {};
  try { return JSON.parse(readFileSync(f, "utf8")); } catch { return {}; }
}

// `--sub-langs all` also pulls YouTube's machine-translated tracks. We want the
// source language, so prefer an exact match on the video's own language.
function pickCaption(dir, info, wantLang) {
  const srts = existsSync(dir) ? readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".srt")) : [];
  if (!srts.length) return null;
  const prefer = [];
  if (wantLang && wantLang !== "auto") prefer.push(wantLang);
  if (info.language) prefer.push(info.language);
  for (const lang of prefer) {
    // cap.en.srt / cap.en-orig.srt / cap.en-US.srt
    const hit = srts.find((f) => new RegExp(`\\.${lang}(-[\\w-]+)?\\.srt$`, "i").test(f));
    if (hit) return { path: join(dir, hit), lang, exact: true };
  }
  return { path: join(dir, srts[0]), lang: srts[0].replace(/^cap\.|\.srt$/g, ""), exact: false };
}

// Whisper starts each line with the space that comes before the word in running text.
const trimLines = (srt) => srt.replace(/^[ \t]+|[ \t]+$/gm, "");

const RE_DL_PCT = /\[download\]\s+([\d.]+)%/;
const RE_W_PCT = /progress\s*=\s*(\d+)\s*%/;

function say(job, line, level = "info") {
  const t = String(line).replace(/\r/g, "").trimEnd();
  if (!t) return;
  const gm = /Device \d+: (.+?), compute capability/.exec(t);
  if (gm) job.gpuName = gm[1];
  // The graphics card version does not fail when it cannot use the card: it says so here and
  // goes on with the processor.
  if (job.gpu && /no GPU found|failed to initialize (CUDA|GPU)\S* backend/i.test(t)) {
    job.gpu = false; job.engine = `Whisper (CPU) · ${job.model}`;
    job.log.push("Whisper could not use the graphics card and goes on with the processor, which is slower. A newer graphics driver may help.");
  }

  // Progress lines update in place instead of flooding the log.
  let isProgress = false;
  const dl = RE_DL_PCT.exec(t);
  const wp = RE_W_PCT.exec(t);
  if (dl) { job.phase = "downloading"; job.progress = parseFloat(dl[1]); isProgress = true; }
  else if (wp) { job.phase = "transcribing"; job.progress = parseInt(wp[1], 10); isProgress = true; }

  if (isProgress && job._lastProgress) job.log[job.log.length - 1] = t;
  else job.log.push(t);
  job._lastProgress = isProgress;

  if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
  if (!isProgress) log[level](`[${job.id}] ${t}`);
  changed(false);
}

async function run(job, exe, args, cwd) {
  say(job, `$ ${exe.split(/[\\/]/).pop()} ${args.join(" ")}`);
  const proc = Bun.spawn([exe, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  job.proc = proc;
  const dec = new TextDecoder();
  const pump = async (stream) => {
    let buf = "";
    for await (const chunk of stream) {
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) say(job, l);
    }
    if (buf) say(job, buf);
  };
  await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
  const code = await proc.exited;
  job.proc = null;
  if (job.cancelled) throw new Error("cancelled");
  if (code !== 0) throw new Error(`${exe.split(/[\\/]/).pop()} exited with code ${code}`);
  return code;
}

// Turn yt-dlp's noise into something actionable in the UI.
export function diagnose(job, fallback, lang = "zh") {
  const t = L(lang);
  const log = job.log.join("\n");
  if (job.file && /^ffmpeg\S* exited with code/.test(fallback) && !existsSync(join(JOBS_DIR, job.id, "audio.wav")))
    return t`读不出这个文件里的声音:可能没有声音、已经损坏,或不是影音文件。`;
  if (/HTTP Error 429|Too Many Requests/i.test(log))
    return t`YouTube 暂时限制了这台电脑的下载(HTTP 429)。等 30–60 分钟再重试,一直重试会延长封锁。带上登录 cookies 能大大减少这种情况。`;
  if (/Sign in to confirm/i.test(log))
    return t`YouTube 要求“确认你不是机器人”。把登录来源改成已登录 YouTube 的选项(推荐「` + recommendedLogin(lang) + t`」)后重试。`;
  if (/unable to get key for cookie decryption|failed to decrypt|app-?bound/i.test(log))
    return t`Windows 的加密保护让程序读不到 Edge/Chrome 的登录,这个改设置也没用。请把登录来源改成「` + recommendedLogin(lang) + t`」(或 Firefox、cookie 文件)。`;
  if (/could not (find|copy).*cookie|unable to (open|read).*cookie|cookie database/i.test(log))
    return t`读不到这个浏览器的登录资料:可能浏览器正开着,或被 Windows 加密挡住。请改用「` + recommendedLogin(lang) + t`」或 cookie 文件。`;
  if (/No supported JavaScript runtime/i.test(log))
    return t`找不到解 YouTube 验证用的程序。请确认 bin\\ 里有 bun.exe 或 deno.exe。`;
  if (/Signature solving failed|n challenge/i.test(log))
    return t`解不开 YouTube 的验证,通常是 yt-dlp 太旧。在「设置」里点「更新 yt-dlp」,再重试。`;
  if (/Private video|members-only|age-restricted|unavailable/i.test(log))
    return t`这个视频不公开(私人、会员专属或地区限制),无法下载。`;
  if (/failed to allocate .*buffer|ggml_gallocr_reserve|ggml_backend_cpu_buffer_type_alloc/i.test(log))
    return t`用处理器转写时内存不够。关掉一些程序,或换小一点的模型(在「设置」里的安装页下载)。` + (/GPU build failed|could not use the graphics card/.test(log) ? t`正常应该用显卡,日志里写着为什么没有用上。` : "");
  if (/exited with code (3221225501|-1073741795)/.test(log + fallback))
    return t`这台电脑的处理器太旧,运行不了 Whisper。请在另一台电脑上运行 Linecue。`;
  if (/out of memory|CUDA error|cudaMalloc|cudaErrorMemoryAllocation/i.test(log))
    return t`显卡内存不够。关掉其他占用显卡的程序后重试,或换小一点的模型(在「设置」里的安装页下载)。`;
  if (/exited with code (53|-?107374\d+)/.test(log) && /GPU build failed/.test(log))
    return t`用显卡的 Whisper 启动失败,通常是少了 NVIDIA 的 CUDA 运行库。在运行 Linecue 的电脑上运行 yt-srt.bat setup。`;
  return fallback;
}

// YouTube wants a login, or the one chosen cannot be read: the page offers to choose one there.
export const wantsLogin = (job) => !job.file && /Sign in to confirm|cookie decryption|failed to decrypt|app-?bound|could not (find|copy).*cookie|unable to (open|read).*cookie|cookie database/i.test(job.log.join("\n"));

// Keep a small copy of the audio for the review page. mp3 → m4a → keep the wav.
async function keepAudio(job, work, wav) {
  if (!existsSync(wav)) return;
  const ff = join(ffmpegDir(), "ffmpeg.exe");
  const tries = [
    ["audio.mp3", ["-c:a", "libmp3lame", "-b:a", "48k"]],
    ["audio.m4a", ["-c:a", "aac", "-b:a", "48k"]],
  ];
  if (existsSync(ff)) {
    for (const [name, codec] of tries) {
      try {
        await run(job, ff, ["-y", "-loglevel", "error", "-i", wav, "-ac", "1", ...codec, join(work, name)], work);
        if (existsSync(join(work, name))) { try { rmSync(wav, { force: true }); } catch {} return; }
      } catch (e) {
        if (job.cancelled) throw e;
        try { rmSync(join(work, name), { force: true }); } catch {}
      }
    }
    say(job, "Could not compress the audio — keeping the wav for the review page.");
  }
  // wav stays: audioFile() can still serve it (jobs are purged with their folder).
}

// An uploaded video may be gigabytes, and Whisper only ever hears 16 kHz mono. Keep exactly that,
// without loss, for transcribing again, and let the file itself go.
async function shrinkUpload(job, work) {
  const small = join(work, "source.flac"), was = job.file;
  if (was === small) return;
  try { await run(job, join(ffmpegDir(), "ffmpeg.exe"), ["-y", "-loglevel", "error", "-i", join(work, "audio.wav"), "-c:a", "flac", small + ".tmp.flac"], work); }
  catch (e) {
    try { rmSync(small + ".tmp.flac", { force: true }); } catch {}
    if (job.cancelled) throw e;
    say(job, "Could not make a small copy — keeping the uploaded file.");
    return;
  }
  renameSync(small + ".tmp.flac", small);
  job.file = small;
  saveMeta(job);
  try { rmSync(was, { force: true }); } catch {}
}

export async function runJob(job) {
  const work = join(JOBS_DIR, job.id);
  mkdirSync(work, { recursive: true });

  try {
    job.state = "running";
    job.ran = Date.now();                // "took" counts from here, not from when it began to wait
    saveMeta(job);

    // Shared yt-dlp preamble. --ignore-config keeps any other app's yt-dlp.conf out of the
    // picture, so everything it used to supply has to be passed here explicitly.
    const base = [
      "--ignore-config", "--no-playlist",
      ...jsRuntimeArgs(),
      ...(job.file ? [] : cookieArgs(job)),
      ...NET_ARGS,
      "--write-info-json",
    ];
    if (job.file) {
      // ---- local file: ffmpeg straight to 16 kHz mono wav (ASCII path, so whisper-cli is happy)
      job.phase = "converting";
      job.title = job.title || basename(job.file, extname(job.file));
      say(job, `Local file: ${job.file}`);
      if (!existsSync(job.file)) throw new Error("找不到这个文件:" + job.file);
      await run(job, join(ffmpegDir(), "ffmpeg.exe"), [
        "-hide_banner", "-loglevel", "error", "-y", ...(job.upload ? UPLOAD_ARGS : []), "-i", job.file,
        ...(job.maxSeconds ? ["-t", String(job.maxSeconds)] : []),
        "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", join(work, "audio.wav"),
      ], work);
      if (job.upload) await shrinkUpload(job, work);
    }
    if (!job.file) say(job, `Cookies: ${job.cookieNote} · JS runtime: ${jsRuntimeArgs()[1]?.split(":")[0] || "NONE"}`);

    // ---- 1. optional fast path: YouTube's own captions ----------------
    if (job.captions && !job.file) {
      job.phase = "captions";
      say(job, "Checking for existing YouTube captions…");
      try {
        await run(job, YTDLP, [
          ...base, "--skip-download",
          "--write-subs", "--write-auto-subs",
          "--sub-langs", job.lang === "auto" ? "all,-live_chat" : job.lang,
          "--convert-subs", "srt",
          "--ffmpeg-location", ffmpegDir(),
          "-o", join(work, "cap.%(ext)s"),
          job.url,
        ], work);
      } catch (e) {
        if (job.cancelled) throw e;   // otherwise fall through to Whisper
      }
      const info = readInfo(work);
      job.title = job.title || info.title || null;
      const pick = pickCaption(work, info, job.lang);
      if (pick) {
        job.srt = pick.path;
        job.engine = `YouTube captions (${pick.lang})`;
        job.state = "done";
        job.progress = 100;
        job.finished = Date.now();
        say(job, pick.exact
          ? `Used YouTube's own ${pick.lang} captions — skipped Whisper.`
          : `Used YouTube captions (${pick.lang}) — no exact source-language track was published, ` +
            `so this may be a machine translation. Untick the box to force Whisper.`);
        saveMeta(job);
        return;
      }
      say(job, "No captions published for this video. Falling back to Whisper.");
    }

    // ---- 2. audio ------------------------------------------------------
    if (!job.file) {
    job.phase = "downloading";
    job.progress = 0;
    say(job, "Downloading audio…");
    await run(job, YTDLP, [
      ...base, "--newline",
      "-f", "bestaudio/best",
      "--extract-audio", "--audio-format", "wav",
      "--postprocessor-args", "ExtractAudio:-ar 16000 -ac 1",
      "--ffmpeg-location", ffmpegDir(),
      "-o", join(work, "audio.%(ext)s"),
      job.url,
    ], work);
    dropCookies(job);                    // yt-dlp is finished; transcribing can take an hour
    }
    const info = job.file ? {} : readInfo(work);
    job.title = job.title || info.title || "video";
    say(job, `Title: ${job.title}`);

    const wav = join(work, "audio.wav");
    if (!existsSync(wav)) throw new Error("audio extraction produced no wav file");

    // ---- 3. whisper ----------------------------------------------------
    const w = whisperExe();
    if (!w) throw new Error("Whisper binaries missing — run setup.bat");

    // An .en model can't do language detection; asking it to would fail or garble.
    let lang = job.lang;
    if (/\.en\.bin$/i.test(job.model) && lang !== "en") {
      say(job, `${job.model} is English-only — forcing language to en.`);
      lang = "en";
    }

    job.engine = `Whisper (${w.label}) · ${job.model}`;
    job.phase = "transcribing";
    job.progress = 0;
    say(job, `Transcribing with ${job.engine}…`);

    const wArgs = [
      "-m", join(modelDir(), job.model),
      "-f", wav,
      "-osrt",
      "-ojf",                       // full JSON: per-token probability, for the review page
      "-of", join(work, "out"),
      "-l", lang,
      "-pp",
    ];
    job.dtwPreset = null;
    if (job.dtw) {
      const preset = dtwPreset(job.model);
      if (preset) {
        // -nfa: DTW needs the attention weights, which flash attention doesn't keep.
        wArgs.push("--dtw", preset, "-nfa");
        job.dtwPreset = preset;
        say(job, `DTW token timestamps on (preset ${preset}, flash attention off) — slower.`);
      } else say(job, `DTW requested but ${job.model} has no alignment preset — running without DTW.`);
    }
    // NOTE: -tr is deliberately absent. Source language only.
    const cpuArgs = [...wArgs, "-t", String(threads(conf.get("maxConcurrent")))];
    job.whisperExe = w.exe; job.gpu = w.gpu;
    const tWhisper = Date.now();
    try {
      await run(job, w.exe, w.gpu ? wArgs : cpuArgs, work);
    } catch (e) {
      if (job.cancelled) throw e;
      const cpu = w.gpu ? whisperCpuExe() : null;
      if (cpu) {
        say(job, `GPU build failed (${e.message}); retrying on CPU — this is much slower ` +
                 `and ${job.model} needs several GB of free RAM.`);
        job.engine = `Whisper (CPU) · ${job.model}`;
        job.whisperExe = cpu; job.gpu = false;
        job.progress = 0;
        await run(job, cpu, cpuArgs, work);
      } else throw e;
    }
    job.whisperSec = Math.round((Date.now() - tWhisper) / 1000);
    if (job.dtwPreset) {
      try {
        const J = JSON.parse(readFileSync(join(work, "out.json"), "utf8"));
        let n = 0, k = 0;
        for (const seg of J.transcription || []) for (const t of seg.tokens || []) {
          if (/^\[_/.test(t.text || "")) continue;          // [_BEG_], [_TT_…] special tokens
          n++; if (t.t_dtw != null && t.t_dtw !== -1) k++;
        }
        job.dtwTokens = { total: n, withDtw: k };
        say(job, `DTW: ${k}/${n} tokens have t_dtw.`);
      } catch (e) { say(job, `DTW check skipped: ${e.message}`); }
    }

    const srt = join(work, "out.srt");
    if (!existsSync(srt)) throw new Error("Whisper produced no .srt");
    writeAtomic(srt, trimLines(readFileSync(srt, "utf8")));
    job.srt = srt;

    // ---- 4. confidence report + small audio copy (never fails the job) ----
    try {
      const st = buildReport(work);
      if (st) {
        job.lowN = st.lowN;
        say(job, `Confidence: ${st.words} words, avg ${st.avgP}, ${st.lowN} below the default thresholds (content ${T_CONTENT} / function ${T_FUNC}).`);
      }
    } catch (e) { say(job, `Confidence report skipped: ${e.message}`); }
    await keepAudio(job, work, wav);

    job.state = "done";
    job.progress = 100;
    job.phase = null;
    job.finished = Date.now();
    say(job, "Done.");
    saveMeta(job);
  } catch (err) {
    job.state = job.cancelled ? "cancelled" : "error";
    job.error = job.cancelled ? null : diagnose(job, err.message);
    job.errorEn = job.cancelled ? null : diagnose(job, err.message, "en");
    job.askLogin = !job.cancelled && wantsLogin(job);
    job.phase = null;
    job.finished = Date.now();
    say(job, job.cancelled ? "Cancelled." : `ERROR: ${job.error}`, job.cancelled ? "info" : "warn");
    try { rmSync(join(work, "audio.wav"), { force: true }); } catch {}
    saveMeta(job);
  } finally { dropCookies(job); }
}
