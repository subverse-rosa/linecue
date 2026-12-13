// Write ../mcp.bundle.LICENSES.txt: the licence of every package bundled into ../mcp.bundle.js.
// Run by "bun run build" right after the bundle; reads the bundle's "// node_modules/<pkg>/..."
// markers and each package's own LICENSE file, so the list follows whatever gets bundled.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const bundle = readFileSync("../mcp.bundle.js", "utf8");
const pkgs = [...new Set([...bundle.matchAll(/^\/\/ node_modules\/((?:@[^/]+\/)?[^/]+)\//gm)].map((m) => m[1]))].sort();
let out = "Third-party code bundled into mcp.bundle.js (built from mcp/mcp.js with bun build).\n" +
  "Each package's licence follows, as shipped in the package.\n";
for (const p of pkgs) {
  const dir = join("node_modules", p);
  const meta = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const lic = readdirSync(dir).find((f) => /^licen[cs]e(\.|$)/i.test(f));
  if (!lic) throw new Error(`no licence file in ${dir}`);
  out += `\n${"=".repeat(72)}\n${p} ${meta.version} (${meta.license})\n${"=".repeat(72)}\n\n` +
    readFileSync(join(dir, lic), "utf8").replace(/\r\n/g, "\n").trim() + "\n";
}
writeFileSync("../mcp.bundle.LICENSES.txt", out);
console.log(`mcp.bundle.LICENSES.txt: ${pkgs.length} packages`);
