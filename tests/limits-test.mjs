// bun tests/limits-test.mjs — limits.js (how much, how often) and whom a request is counted against.
import { createBuckets, readJson, readText } from "../limits.js";
import { clientAddress } from "../guard.js";

let fail = 0;
const ok = (name, cond, extra = "") => { if (!cond) { fail++; console.log("FAIL", name, extra); } };
const req = (body, headers = {}) => new Request("http://x/", { method: "POST", body, headers, duplex: "half" });
const code = async (p) => { try { await p; return "none"; } catch (e) { return e.code || String(e); } };
// a body in pieces, sent without saying how long it is
let pulled = 0;
const pieces = (n, size) => new ReadableStream({ pull(c) { if (pulled++ < n) c.enqueue(new Uint8Array(size).fill(120)); else c.close(); } });

ok("reads up to the limit", (await readText(req("x".repeat(100)), 100)).length === 100);
ok("one byte more is refused", await code(readText(req("x".repeat(101)), 100)) === "too_large");
ok("refused by its header, before reading", await code(readText(req("x", { "content-length": "5000" }), 100)) === "too_large");
ok("refused while reading", await code(readText(req(pieces(1000, 50)), 100)) === "too_large" && pulled < 20, String(pulled));
ok("text split inside a character", (await readText(req(new ReadableStream({ start(c) { const b = new TextEncoder().encode("字幕"); c.enqueue(b.slice(0, 2)); c.enqueue(b.slice(2)); c.close(); } })))) === "字幕");
for (const b of ["", "{", "null", "[1]", "3", '"x"']) ok("not a JSON object: " + b, await code(readJson(req(b))) === "bad_request");
ok("a JSON object", (await readJson(req('\uFEFF{"a":1}'))).a === 1);

const take = createBuckets({ burst: 3, perSecond: 1, maxKeys: 10 });
ok("a burst is fine, then wait", [0, 0, 0, 0].map((t) => take("a", t)).join() === "0,0,0,1");
ok("others are not held up", take("b", 0) === 0);
ok("refills", take("a", 1000) === 0 && take("a", 1000) === 1);
ok("never more than the burst", [1, 2, 3, 4].map(() => take("a", 1e9)).join() === "0,0,0,1");
for (let i = 0; i < 1000; i++) take("k" + i, 1e9);
ok("many addresses do not pile up, and new ones still work", take("new", 1e9) === 0);

const own = ["127.0.0.1", "100.64.0.1", "::1"], who = (ip, forwarded) => clientAddress({ ip, forwarded, ownIps: own });
ok("counted: a direct connection", who("100.64.0.9") === "100.64.0.9" && who("::ffff:100.64.0.9") === "100.64.0.9");
ok("counted: behind tailscale serve", who("127.0.0.1", "203.0.113.7") === "203.0.113.7" && who("100.64.0.1", "203.0.113.7") === "203.0.113.7");
ok("counted: only what our own proxy saw", who("127.0.0.1", "1.1.1.1, 203.0.113.7") === "203.0.113.7");
ok("counted: another device cannot pass as someone else", who("100.64.0.9", "203.0.113.7") === "100.64.0.9");
ok("counted: this PC", who("127.0.0.1", null) === "127.0.0.1");
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
