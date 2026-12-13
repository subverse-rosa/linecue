// Build the subtitle editor as self-contained HTML files that need no server:
//   bun scripts/build-standalone-editor.mjs [folder]   (default: the repo folder)
// writes editor-standalone.html (Chinese) and editor-standalone.en.html (English), each with a
// link to the other. Open one in a browser, drop in an .srt (plus the video/audio and an
// optional review.json), edit, and the save button downloads <name>.edited.srt (and
// <name>.review.decisions.json when reviewing).
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { editorPage } from "../editor.js";

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2] || join(here, "..");
const FILES = { zh: "editor-standalone.html", en: "editor-standalone.en.html" };
for (const [lang, name] of Object.entries(FILES)) {
  const other = FILES[lang === "en" ? "zh" : "en"];
  const html = editorPage(null, { standalone: true, lang, otherLang: other });
  // Server calls only run in job or review mode (data-job / data-rv set); here both must be empty.
  if (!html.includes('data-job="" data-rv=""') || html.includes('href="/"')) throw new Error("standalone page is tied to the server");
  writeFileSync(join(dir, name), html, "utf8");
  console.log(`wrote ${name} (${(html.length / 1024).toFixed(0)} KB)`);
}
