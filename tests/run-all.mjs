// bun tests/run-all.mjs — every public test, plus the dictionary check. Exit code 1 if any fails.
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const steps = [
  ["guard", ["tests/guard-test.mjs"]],
  ["trust", ["tests/trust-test.mjs"]],
  ["files", ["tests/files-test.mjs"]],
  ["config", ["tests/config-test.mjs"]],
  ["router", ["tests/router-test.mjs"]],
  ["limits", ["tests/limits-test.mjs"]],
  ["ui", ["tests/ui-test.mjs"]],
  ["rules", ["tests/subtitles-test.mjs"]],
  ["log", ["tests/log-test.mjs"]],
  ["hardware", ["tests/hardware-test.mjs"]],
  ["modules", ["tests/modules-test.mjs"]],
  ["i18n", ["scripts/i18n-check.mjs"]],
  ["setup", ["tests/setup-test.mjs"]],
  ["update", ["tests/update-test.mjs"]],
  ["server", ["tests/server-test.mjs"]],
  ["smoke", ["tests/smoke-test.mjs"]],
];
let failed = [];
for (const [name, args] of steps) {
  const t = Date.now();
  const r = Bun.spawnSync([process.execPath, ...args], { cwd: root, stdout: "pipe", stderr: "pipe", timeout: 600000 });      // one that hangs counts as failed
  const out = (r.stdout.toString() + r.stderr.toString()).trim();
  const last = out.split("\n").filter((l) => l && !l.startsWith("[")).pop() || "";
  console.log(`${r.exitCode === 0 ? "ok  " : "FAIL"} ${name.padEnd(7)} ${((Date.now() - t) / 1000).toFixed(1).padStart(5)} s  ${last}`);
  if (r.exitCode !== 0) { failed.push(name); console.log(out.split("\n").filter((l) => /FAIL|Error|error:/.test(l)).slice(0, 20).join("\n")); }
}
console.log(failed.length ? `failed: ${failed.join(", ")}` : "all passed");
process.exit(failed.length ? 1 : 0);
