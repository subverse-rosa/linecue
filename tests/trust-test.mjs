// node tests/trust-test.mjs — who is asking (guard.js classifyRequest); no server needed.
// The addresses are documentation ranges and made-up Tailscale addresses.
import { serveState } from "../server/tailscale.js";
import { classifyRequest, isTailscaleIp } from "../guard.js";

let fail = 0;
const eq = (name, got, want) => { if (got !== want) { fail++; console.log("FAIL", name, "got", got, "want", want); } };

const OWN = ["127.0.0.1", "::1", "192.0.2.50", "100.101.102.103", "fe80::1"];
const base = { ownIps: OWN, machine: "Studio-PC" };
const k = (ip, host, headers = {}) => classifyRequest({ ...base, ip, host, headers: new Headers(headers) });

// this PC itself
eq("loopback", k("127.0.0.1", "127.0.0.1:8756"), "local");
eq("localhost", k("127.0.0.1", "localhost:8756"), "local");
eq("ipv6 loopback", k("::1", "[::1]:8756"), "local");
eq("mapped loopback", k("::ffff:127.0.0.1", "127.0.0.1:8756"), "local");
eq("own tailscale ip (watchdog probe, bind tailscale)", k("100.101.102.103", "100.101.102.103:8756"), "local");
eq("own lan ip", k("192.0.2.50", "192.0.2.50:8756"), "local");
eq("machine name", k("100.101.102.103", "studio-pc:8756"), "local");

// proxies on this PC are never local
eq("serve, tailnet user", k("127.0.0.1", "studio-pc.tail1234.ts.net", { "Tailscale-User-Login": "me@example.com", "X-Forwarded-For": "100.64.0.9" }), "tailnet");
eq("serve to own ts ip, tailnet user", k("100.101.102.103", "studio-pc.tail1234.ts.net", { "Tailscale-User-Login": "me@example.com" }), "tailnet");
eq("funnel", k("127.0.0.1", "studio-pc.tail1234.ts.net", { "Tailscale-Funnel-Request": "?1", "X-Forwarded-For": "203.0.113.7" }), "other");
eq("funnel with forged login", k("127.0.0.1", "studio-pc.tail1234.ts.net", { "Tailscale-Funnel-Request": "?1", "Tailscale-User-Login": "me@example.com" }), "other");
eq("serve without identity (tagged node)", k("127.0.0.1", "studio-pc.tail1234.ts.net", { "X-Forwarded-For": "100.64.0.9" }), "other");
eq("tunnel", k("127.0.0.1", "subs.example.org", { "Cf-Connecting-IP": "203.0.113.7", "X-Forwarded-For": "203.0.113.7" }), "other");
eq("tunnel with forged login, own host", k("127.0.0.1", "subs.example.org", { "Tailscale-User-Login": "me@example.com" }), "other");
eq("proxy claiming localhost", k("127.0.0.1", "localhost:8756", { "X-Forwarded-For": "203.0.113.7" }), "other");
eq("forwarded header", k("127.0.0.1", "127.0.0.1:8756", { Forwarded: "for=203.0.113.7" }), "other");

// other Tailscale devices, directly
eq("tailnet peer", k("100.64.0.9", "100.101.102.103:8756"), "tailnet");
eq("tailnet peer via name", k("100.127.255.1", "studio-pc:8756"), "tailnet");
eq("tailnet peer ipv6", k("fd7a:115c:a1e0::9", "studio-pc:8756"), "tailnet");
eq("tailnet peer sending login header", k("100.64.0.9", "studio-pc.tail1234.ts.net", { "Tailscale-User-Login": "x" }), "tailnet");

// everyone else
eq("lan device", k("192.0.2.77", "192.0.2.50:8756"), "other");
eq("lan device claiming localhost", k("192.0.2.77", "localhost:8756"), "other");
eq("lan device naming ts.net with login", k("192.0.2.77", "studio-pc.tail1234.ts.net", { "Tailscale-User-Login": "x" }), "other");
eq("cgnat edge below", k("100.63.255.255", "studio-pc:8756"), "other");
eq("cgnat edge above", k("100.128.0.1", "studio-pc:8756"), "other");
eq("no ip", k("", "127.0.0.1:8756"), "other");

eq("ts ip yes", isTailscaleIp("100.64.0.1"), true);
eq("ts ip no", isTailscaleIp("10.0.0.1"), false);

// the https address: what `tailscale serve status --json` says about us
const at = (proxy, port = "443", https = true) => ({ TCP: { [port]: https ? { HTTPS: true } : { HTTP: true } }, Web: { ["pc.tail1234.ts.net:" + port]: { Handlers: { "/": proxy ? { Proxy: proxy } : { Path: "C:/site" } } } } });
const ss = (json, hosts = ["127.0.0.1", "localhost"]) => { const s = serveState(json, 8756, hosts); return [s.state, s.url, s.port].filter(Boolean).join(" "); };
eq("serve: nothing", ss({}), "off");
eq("serve: ours", ss(at("http://127.0.0.1:8756")), "on https://pc.tail1234.ts.net 443");
eq("serve: ours on another port", ss(at("http://localhost:8756", "8443")), "on https://pc.tail1234.ts.net:8443 8443");
eq("serve: ours at the Tailscale address", ss(at("http://100.101.102.103:8756"), ["100.101.102.103"]), "on https://pc.tail1234.ts.net 443");
eq("serve: an address we do not listen on", ss(at("http://127.0.0.1:8756"), ["100.101.102.103"]), "taken https://pc.tail1234.ts.net");
eq("serve: another program", ss(at("http://127.0.0.1:3000")), "taken https://pc.tail1234.ts.net");
eq("serve: a folder", ss(at("")), "taken https://pc.tail1234.ts.net");
eq("serve: another program elsewhere", ss(at("http://127.0.0.1:3000", "8443")), "off");
eq("serve: http only", ss(at("http://127.0.0.1:8756", "80", false)), "off");

if (fail) { console.log(fail + " failed"); process.exit(1); }
console.log("all passed");
