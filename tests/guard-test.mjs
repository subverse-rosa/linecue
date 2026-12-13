// node tests/guard-test.mjs — checks guard.js (no server needed)
import { bindAddress, hostAllowed, checkRequest, hostOnly } from "../guard.js";

let fail = 0;
const eq = (name, got, want) => { if (got !== want) { fail++; console.log("FAIL", name, "got", got, "want", want); } };

// bind
eq("bind default", bindAddress(undefined, "192.0.2.10"), "127.0.0.1");
eq("bind local", bindAddress("local", "192.0.2.10"), "127.0.0.1");
eq("bind tailscale", bindAddress("tailscale", "192.0.2.10"), "192.0.2.10");
eq("bind tailscale missing", bindAddress("tailscale", null), "127.0.0.1");
eq("bind all", bindAddress("all", null), "0.0.0.0");
eq("bind ip", bindAddress("192.168.1.5", null), "192.168.1.5");

eq("hostOnly ipv4", hostOnly("192.0.2.10:8756"), "192.0.2.10");
eq("hostOnly ipv6", hostOnly("[::1]:8756"), "[::1]");

const TS = { bound: "192.0.2.10", tailscaleIp: "192.0.2.10", machine: "Studio-PC", extra: ["subs.example.org"] };
const LOCAL = { bound: "127.0.0.1", tailscaleIp: "192.0.2.10", machine: "Studio-PC" };
for (const [h, want] of [
  ["192.0.2.10:8756", true], ["localhost:8756", true], ["127.0.0.1:8756", true], ["[::1]:8756", true],
  ["studio-pc:8756", true], ["STUDIO-PC:8756", true], ["studio-pc.tail1234.ts.net:8756", true], ["subs.example.org", true],
  ["evil.com:8756", false], ["192.0.2.10.nip.io:8756", false], ["192.168.1.9:8756", false], ["", false],
  ["attacker.example.org:8756", false],
]) eq("host " + h, hostAllowed(h, TS), want);
eq("all-interfaces ip", hostAllowed("192.168.1.9:8756", { bound: "0.0.0.0" }), true);

const H = (o) => new Headers(o);
const req = (method, path, h) => checkRequest({ method, path, headers: H(h) }, TS);
const ok = (name, r) => eq(name, r, null);
const no = (name, r) => { if (r === null) { fail++; console.log("FAIL", name, "was allowed"); } };

// our own pages
ok("page GET", req("GET", "/review/abc", { host: "192.0.2.10:8756", "sec-fetch-site": "none" }));
ok("page GET linked from another site", req("GET", "/review/abc", { host: "192.0.2.10:8756", "sec-fetch-site": "cross-site" }));
ok("api GET same-origin", req("GET", "/api/jobs", { host: "192.0.2.10:8756", "sec-fetch-site": "same-origin" }));
ok("api POST same-origin", req("POST", "/api/review/abc", { host: "192.0.2.10:8756", origin: "http://192.0.2.10:8756", "sec-fetch-site": "same-origin" }));
ok("POST by name", req("POST", "/api/review/abc", { host: "studio-pc:8756", origin: "http://studio-pc:8756", "sec-fetch-site": "same-origin" }));
// programs (curl, MCP client): no Origin, no Sec-Fetch-Site
ok("mcp POST", req("POST", "/mcp", { host: "192.0.2.10:8756" }));
ok("curl api", req("POST", "/api/restart", { host: "127.0.0.1:8756" }));
ok("healthz", req("GET", "/healthz", { host: "192.0.2.10:8756" }));

// attacks
no("CSRF POST from evil page", req("POST", "/api/delete/x", { host: "192.0.2.10:8756", origin: "https://evil.com", "sec-fetch-site": "cross-site" }));
no("CSRF POST, Origin only", req("POST", "/api/delete/x", { host: "192.0.2.10:8756", origin: "https://evil.com" }));
no("CSRF POST, Sec-Fetch-Site only", req("POST", "/api/delete/x", { host: "192.0.2.10:8756", "sec-fetch-site": "cross-site" }));
no("same-site POST", req("POST", "/api/delete/x", { host: "192.0.2.10:8756", "sec-fetch-site": "same-site" }));
no("null origin POST", req("POST", "/api/delete/x", { host: "192.0.2.10:8756", origin: "null" }));
no("cross-site api GET", req("GET", "/api/jobs", { host: "192.0.2.10:8756", "sec-fetch-site": "cross-site" }));
no("DNS rebinding", req("POST", "/api/delete/x", { host: "evil.com:8756", origin: "http://evil.com:8756", "sec-fetch-site": "same-origin" }));
no("DNS rebinding GET page", req("GET", "/", { host: "evil.com:8756" }));
no("port mismatch origin", req("POST", "/api/delete/x", { host: "127.0.0.1:8756", origin: "http://127.0.0.1:9999" }));
no("local bind, ts name", checkRequest({ method: "GET", path: "/", headers: H({ host: "evil.com" }) }, LOCAL));

console.log(fail ? fail + " failed" : "all passed");
process.exit(fail ? 1 : 0);
