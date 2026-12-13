// Copy what may be published to an empty folder, and check it for personal traces.
//   node scripts/export-public.mjs <empty folder outside the repo> [--allow]
// Takes the committed files (HEAD), leaves out private/ and generated files, then searches the
// copy for the patterns below. Any hit is listed and the exit code is 1 (the copy stays, so you
// can look); --allow only marks hits you have checked as acceptable.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";

const git = (...a) => execFileSync("git", a, { maxBuffer: 1 << 28 });
const top = git("rev-parse", "--show-toplevel").toString().trim();
const args = process.argv.slice(2);
const dest = args.find((a) => !a.startsWith("--"));
if (!dest) { console.log("usage: node scripts/export-public.mjs <empty folder> [--allow]"); process.exit(2); }
const out = resolve(dest);
const rel = relative(resolve(top), out);
if (!rel.startsWith("..") && !isAbsolute(rel)) { console.log("the folder must be outside the repo: " + out); process.exit(2); }
if (existsSync(out) && readdirSync(out).length) { console.log("the folder is not empty: " + out); process.exit(2); }

// Personal traces to look for. The real list is private (private/leak-patterns.json:
// [["regex", "why"], ...], never exported); these generic ones always apply.
const PATTERNS = [
  [/\b100\.(?!64\.0\.0\b)(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b/, "Tailscale address"],   // not the range itself (100.64.0.0/10)
  [/[A-Za-z]:[\\/]+Users[\\/]+(?!<)[^\\/\s"'`]+/i, "a user's home folder"],
  [/Bearer\s+[0-9a-f]{24,}/i, "an MCP key"],
];
// Made-up Tailscale addresses the tests use as examples. A line whose Tailscale addresses are all
// in this list is not a trace; any other address in the range (a real one) still is.
const EXAMPLE_TS = new Set(["100.64.0.1", "100.64.0.9", "100.101.102.103", "100.127.255.1"]);
const tsAll = /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b/g;
const onlyExamples = (line) => { const m = line.match(tsAll) || []; return m.length > 0 && m.every((a) => EXAMPLE_TS.has(a)); };
const privList = join(top, "private", "leak-patterns.json");
if (existsSync(privList)) for (const [re, why] of JSON.parse(readFileSync(privList, "utf8"))) PATTERNS.push([new RegExp(re, "i"), why]);
else console.log("(no private/leak-patterns.json: only the generic checks run)");
const SKIP = (f) => f.startsWith("private/") || f === "deploy-manifest.json";

let files = 0;
const hits = [];
for (const f of git("ls-files", "-z").toString().split("\0").filter(Boolean)) {
  if (SKIP(f)) continue;
  const buf = git("show", "HEAD:" + f);
  mkdirSync(dirname(join(out, f)), { recursive: true });
  writeFileSync(join(out, f), buf);
  files++;
  if (buf.includes(0)) continue;                       // binary
  buf.toString("utf8").split(/\r?\n/).forEach((line, i) => {
    for (const [re, why] of PATTERNS) if (re.test(line) && !(why === "Tailscale address" && re === PATTERNS[0][0] && onlyExamples(line))) hits.push(`${f}:${i + 1}  [${why}]  ${line.trim().slice(0, 120)}`);
  });
}
console.log(`copied ${files} files (HEAD ${git("rev-parse", "--short", "HEAD").toString().trim()}) to ${out}`);
if (!hits.length) { console.log("no personal traces found"); process.exit(0); }
console.log(`${hits.length} personal trace(s):`);
for (const h of hits) console.log("  " + h);
process.exit(args.includes("--allow") ? 0 : 1);
