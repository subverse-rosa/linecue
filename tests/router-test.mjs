// bun tests/router-test.mjs — server/router.js: which handler an address gets.
import { createRouter } from "../server/router.js";

let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const h = (n) => Object.assign(() => n, { n });
const find = createRouter([
  ["GET", "/", h("home")], ["GET", "/editor", h("blank")], ["GET", "/editor/:id", h("edit")], ["POST", "/editor/:id", h("save")],
  ["*", "/mcp", h("mcp")], ["POST", "/api/inbox/open", h("open")], ["GET", "/api/:id", h("short")], ["GET", "/api/inbox/:id", h("long")],
]);
const at = (m, p) => { const r = find(m, p); return r ? r.handler.n + (r.id ? ":" + r.id : "") : null; };
for (const [m, p, want] of [
  ["GET", "/", "home"], ["HEAD", "/", "home"], ["POST", "/", null], ["DELETE", "/", null],
  ["GET", "/editor", "blank"], ["GET", "/editor/a1", "edit:a1"], ["POST", "/editor/a1", "save:a1"], ["GET", "/editor/", "edit"], ["GET", "/editorx", null],
  ["GET", "/editor/a/b", "edit:a/b"], ["GET", "/editor/..%2Fx", "edit:..%2Fx"],                  // passed on as sent
  ["GET", "/mcp", "mcp"], ["DELETE", "/mcp", "mcp"], ["GET", "/mcp/x", null],
  ["POST", "/api/inbox/open", "open"], ["GET", "/api/inbox/open", null], ["GET", "/api/inbox/x", "long:x"], ["GET", "/api/x", "short:x"],
  ["GET", "/constructor", null], ["constructor", "/", null],
]) ok(`${m} ${p}`, at(m, p) === want, `got ${at(m, p)}, want ${want}`);
const sized = createRouter([["POST", "/a/:id", h("a"), 5], ["POST", "/b", h("b")]]);
ok("carries the size limit", sized("POST", "/a/1").max === 5 && sized("POST", "/b").max === undefined);
const throws = (r) => { try { createRouter(r); return false; } catch { return true; } };
ok("a second handler for the same address is refused", throws([["GET", "/a", h("1")], ["GET", "/a", h("2")]]) && throws([["GET", "/a/:id", h("1")], ["GET", "/a/:id", h("2")]]));
ok("typing mistakes are refused", throws([["get", "/a", h("1")]]) && throws([["GET", "a", h("1")]]) && throws([["GET", "/a/:id/b", h("1")]]) && throws([["GET", "/a", undefined]]));
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
