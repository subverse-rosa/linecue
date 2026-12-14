// Make the zip for a GitHub release. Publishes nothing: it prints the commands that would.
//   bun scripts/build-release.mjs <version> --repo <owner/name> <empty folder outside the repo>
// Takes the committed files (HEAD) through export-public.mjs, which stops at any personal trace, and
// tries the finished zip with tests/smoke-test.mjs: one that fails is deleted.
// Makes in the folder:
//   public\                     what belongs in the public repo
//   Linecue-<version>.zip       the same without tests and tools, with RELEASE.json: the repo, the
//                               version and the SHA-256 of every file (read by server\update.js and
//                               yt-srt.ps1; the "Source code" zip GitHub adds by itself has none)
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { plainVersion } from "../server/update-page.js";

// dir: the public files. -> { zip, files }
export function pack(dir, { version, repo, out }) {
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)) throw new Error("the version must look like 1.2.3");
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo || "")) throw new Error("the repo must look like owner/name");
  const names = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(resolve(dir).length + 1).replaceAll("\\", "/"))
    .filter((f) => !/^(tests|scripts)\//.test(f) && !/(^|\/)\./.test(f) && f !== "RELEASE.json").sort();
  const odd = names.filter((f) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(f));
  if (odd.length) throw new Error("yt-srt.ps1 would not accept these names: " + odd.join(", "));
  const top = join(out, "zip-" + version), box = join(top, "Linecue"), files = {};
  for (const f of names) {
    cpSync(join(dir, f), join(box, f));
    files[f] = createHash("sha256").update(readFileSync(join(box, f))).digest("hex");
  }
  writeFileSync(join(box, "RELEASE.json"), JSON.stringify({ version, repo, files }, null, 1) + "\n");
  const zip = join(out, `Linecue-${version}.zip`), tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  const r = Bun.spawnSync([tar, "-a", "-c", "-f", zip, "-C", top, "Linecue"], { stderr: "pipe" });
  rmSync(top, { recursive: true, force: true });
  if (r.exitCode) throw new Error("tar: " + r.stderr);
  return { zip, files: names.length };
}

if (import.meta.main) {
  const a = process.argv.slice(2), k = a.indexOf("--repo"), repo = k >= 0 ? a.splice(k, 2)[1] : "", [version, dest] = a;
  if (!version || !dest || !repo) { console.log("usage: bun scripts/build-release.mjs <version> --repo <owner/name> <empty folder>"); process.exit(2); }
  const out = resolve(dest), pub = join(out, "public");
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) { console.log("the folder is not empty: " + out); process.exit(2); }
  const e = Bun.spawnSync([process.execPath, join(import.meta.dir, "export-public.mjs"), pub], { stdout: "inherit", stderr: "inherit" });
  if (e.exitCode) process.exit(e.exitCode);
  const { zip, files } = pack(pub, { version, repo, out });
  const t = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "tests", "smoke-test.mjs"), zip], { stdout: "inherit", stderr: "inherit" });
  if (t.exitCode) { rmSync(zip); console.log("the zip does not work as it should; deleted"); process.exit(1); }
  console.log(`${zip}  (${files} files)`);
  console.log(`To publish, once public\\ is what ${repo} has on its main branch:`);
  console.log(`  gh release create v${version} "${zip}" --repo ${repo} --title "Linecue ${plainVersion(version)}" --notes-file <what is new.md>`);
}
