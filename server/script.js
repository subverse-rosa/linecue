// script.js — running yt-srt.ps1 from the server, and reading what it says.
import { join } from "node:path";
import { DATA, HERE } from "./env.js";

const script = join(HERE, "yt-srt.ps1");
export const powershell = (args) => Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
  { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, YTSRT_DATA: DATA } });
export async function lines(stream, each) {
  const dec = new TextDecoder(); let buf = "";
  for await (const b of stream) { buf += dec.decode(b, { stream: true }); const l = buf.split(/\r?\n/); buf = l.pop(); l.forEach(each); }
  if (buf) each(buf);
}
