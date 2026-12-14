// hardware.js — what this PC can do: its graphics card, memory and processor, and which model suits them.
//
// The rules are functions of plain numbers (tests/hardware-test.mjs goes through PCs of many kinds).
// yt-srt.ps1 has the same rule for the card (Get-Card), for a setup in the console; the test compares them.
import { existsSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";

// The graphics card version of Whisper is built with CUDA 12: cards from 2014 on (compute capability
// 5.0), driver 528 or newer. Below 2 GB not even the small model fits beside the screen's own use.
export const CARD = { capability: 5, mb: 1900, driver: 528 };

// "NVIDIA GeForce RTX 3060, 12288, 551.86, 8.6" a card, from nvidia-smi
//   -> the roomiest one: { name, mb, driver, why }; why: "" can be used, else "old" | "memory" | "driver"
export function readCards(text) {
  const cards = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^(.+?),\s*(\d+),\s*(\d+)\.[\d.]+(?:,\s*([\d.]+))?\s*$/.exec(line.trim());
    if (!m) continue;
    const mb = +m[2], driver = +m[3], capability = m[4] ? +m[4] : CARD.capability;
    cards.push({ name: m[1], mb, driver, why: capability < CARD.capability ? "old" : mb < CARD.mb ? "memory" : driver < CARD.driver ? "driver" : "" });
  }
  return cards.sort((a, b) => !a.why - !b.why || a.mb - b.mb).pop() || null;
}

function askCard() {
  if (process.arch !== "x64") return null;               // the version with CUDA is for Intel and AMD processors
  const exe = process.env.YTSRT_SMI || [join(process.env.SystemRoot || "C:\\Windows", "System32", "nvidia-smi.exe"),
    join(process.env.ProgramFiles || "C:\\Program Files", "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")].find((f) => existsSync(f)) || Bun.which("nvidia-smi");
  if (!exe) return null;
  for (const also of [",compute_cap", ""]) {             // an old driver does not know compute_cap
    try {
      const r = Bun.spawnSync([exe, "--query-gpu=name,memory.total,driver_version" + also, "--format=csv,noheader,nounits"], { stdout: "pipe", stderr: "ignore", timeout: 8000, windowsHide: true });
      const card = r.exitCode === 0 && readCards(r.stdout.toString());
      if (card) return card;
    } catch {}
  }
  return null;                                           // no driver, or the card is gone
}
// Asked once; one that cannot be used is asked about again later (a new driver, say).
let seen = null;
export function card(fresh = false) {
  if (!seen || fresh || (!(seen.val && !seen.val.why) && Date.now() - seen.at > 600000)) seen = { at: Date.now(), val: askCard() };
  return seen.val;
}
export const usableCard = () => { const c = card(); return c && !c.why ? c : null; };

// MB of memory below which a model probably does not fit: on the graphics card; in the PC, where
// Windows and the open programs need theirs too.
const NEEDS = { "large-v3": { card: 4500, pc: 10000 }, "large-v3-turbo": { card: 2500, pc: 5000 }, small: { card: 0, pc: 3000 }, base: { card: 0, pc: 0 } };
// -> { offer: [ids], best: id, tight: [ids that probably do not fit] }
export function advise({ cardMB = 0, ramMB, threads }) {
  const tight = Object.keys(NEEDS).filter((m) => (cardMB ? cardMB < NEEDS[m].card : ramMB < NEEDS[m].pc));
  if (cardMB) return { offer: ["large-v3", "large-v3-turbo", "small"], best: cardMB >= 5500 ? "large-v3" : cardMB >= 3500 ? "large-v3-turbo" : "small", tight };
  const weak = threads <= 4 || ramMB < 6000;
  return { offer: [...(weak ? ["base"] : []), "small", "large-v3-turbo", "large-v3"], best: tight.includes("small") ? "base" : "small", tight };
}
// gpu: whether Whisper uses the card here (else the processor does the work)
export const advice = (gpu) => advise({ cardMB: gpu ? usableCard()?.mb || 99999 : 0, ramMB: totalmem() / 1048576, threads: availableParallelism() });

// Whisper uses 4 threads unless told. About one for each core, and the PC stays usable.
export const threadsFor = (n, atOnce = 1) => (n <= 4 ? n : Math.max(4, Math.min(16, Math.floor(n / 2 / Math.max(1, atOnce)))));
export const threads = (atOnce) => threadsFor(availableParallelism(), atOnce);
