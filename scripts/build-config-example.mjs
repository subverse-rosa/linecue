// bun scripts/build-config-example.mjs — writes config.example.json from settings-table.json.
// tests/config-test.mjs fails when the two no longer match.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TABLE } from "../config.js";

export function exampleText() {
  const out = {
    _comment: "Copy to config.json in the data folder (YTSRT_DATA, else C:\\yt-srt-data if it exists, else %LOCALAPPDATA%\\yt-srt on Windows or ~/.local/share/yt-srt elsewhere). Relative paths are relative to the data folder. Every key is optional. Made from settings-table.json, which lists every setting.",
  };
  for (const [k, f] of Object.entries(TABLE)) if ("example" in f) out[k] = f.example;
  return JSON.stringify(out, null, 2) + "\n";
}
if (import.meta.main) { writeFileSync(join(import.meta.dir, "..", "config.example.json"), exampleText()); console.log("wrote config.example.json"); }
