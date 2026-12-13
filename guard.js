// guard.js — which requests Linecue accepts, and which address it listens on.
//
// The web pages and /api/* have no password (only /mcp needs the key), so two checks
// stop other websites from driving them through the user's own browser:
//   1. Host check (DNS rebinding): the Host header must be a name this machine answers
//      to — localhost, the bound address, the Tailscale address, this computer's name,
//      a single-label LAN/MagicDNS name, *.ts.net, or one listed in config.allowedHosts.
//   2. Cross-site check (CSRF): a request that changes something (not GET/HEAD), and any
//      /api/ GET, must come from our own pages: Origin, when sent, must match Host, and
//      Sec-Fetch-Site, when sent, must be same-origin or none.
// Programs without a browser (curl, the MCP client) send neither header and pass check 2;
// /mcp still needs its Bearer key.
//
// Pure functions with no Bun APIs, so tests/guard-test.mjs can run them under Node.

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// "192.0.2.10:8756" -> "192.0.2.10"; "[::1]:8756" -> "[::1]"; lower-cased
export function hostOnly(h) {
  h = String(h || "").trim().toLowerCase();
  if (h.startsWith("[")) { const i = h.indexOf("]"); return i > 0 ? h.slice(0, i + 1) : h; }
  const i = h.lastIndexOf(":");
  return i > 0 && h.indexOf(":") === i ? h.slice(0, i) : h;
}

// ---- who is asking: "local" (this PC itself), "tailnet" (one of your Tailscale devices) or "other"
// ip: the TCP peer address; host: the Host header; ownIps: every address of this machine
// (loopback included); machine: this computer's name.
//   • local   — the connection comes from this machine, names this machine, and carries no
//               proxy headers (a proxy such as `tailscale serve` or a tunnel also connects from
//               this machine, so its traffic is never "local").
//   • tailnet — a direct connection from another Tailscale address (WireGuard-authenticated,
//               cannot be forged), or `tailscale serve` passing on a signed-in tailnet user:
//               connects from this machine, Host *.ts.net, a Tailscale-User-Login header and no
//               Tailscale-Funnel-Request header (Funnel traffic is the public internet).
//   • other   — anything else: the home network, a tunnel, Funnel, forged headers.
// Another proxy on this PC could forward a forged Tailscale-User-Login; it would still need a
// *.ts.net Host. Run such a proxy only with "devices": "pair".
const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host", "cf-connecting-ip",
  "true-client-ip", "tailscale-user-login", "tailscale-funnel-request"];
export const isTailscaleIp = (ip) => {
  ip = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
  if (/^fd7a:115c:a1e0:/.test(ip)) return true;
  const o = ip.split(".").map(Number);
  return o.length === 4 && o[0] === 100 && o[1] >= 64 && o[1] <= 127;
};
export function classifyRequest({ ip, host, headers, ownIps, machine }) {
  const addr = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
  const own = new Set([...(ownIps || []), "127.0.0.1", "::1"].map((x) => String(x).toLowerCase()));
  const fromSelf = own.has(addr);
  const h = hostOnly(host).replace(/^\[|\]$/g, "");
  const get = (k) => (headers && typeof headers.get === "function" ? headers.get(k) : null);
  const proxied = PROXY_HEADERS.some((k) => get(k) !== null);
  if (fromSelf && !proxied && (h === "localhost" || own.has(h) || (machine && h === String(machine).toLowerCase()))) return "local";
  if (!fromSelf && isTailscaleIp(addr)) return "tailnet";
  if (fromSelf && get("tailscale-user-login") && get("tailscale-funnel-request") === null && /\.ts\.net$/.test(h)) return "tailnet";
  return "other";
}

// Who to count requests against: the TCP peer or, when a proxy on this machine (`tailscale serve`)
// passes the request on, the address that proxy saw — the last one in X-Forwarded-For; the ones
// before it are only claims by the sender.
export function clientAddress({ ip, forwarded, ownIps }) {
  const addr = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
  const own = addr === "127.0.0.1" || addr === "::1" || (ownIps || []).some((x) => String(x).toLowerCase() === addr);
  const last = own && String(forwarded || "").split(",").pop().trim().toLowerCase().slice(0, 60);
  return last || addr || "?";
}

// ---- what a browser may do with our answers
// Sent with every answer. script-src has no 'unsafe-inline': scripts run only from our own files
// (pageScript in webapp.js), so HTML that slips into a page, through a video title say, stays text.
// Styles may be inside the page. blob: is for the media and images a person opens in the editor.
const SECURITY = {
  "content-security-policy": [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob:", "media-src 'self' blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; "),
  "x-frame-options": "DENY",                          // the same as frame-ancestors, for old browsers
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",      // other sites cannot load our audio, pages or scripts
  "referrer-policy": "same-origin",                   // links to other sites do not tell them our address
};
export function secure(res) {
  for (const [k, v] of Object.entries(SECURITY)) res.headers.set(k, v);
  return res;
}

// bind setting -> address to listen on. "local" (default) | "tailscale" | "all" | an address.
export function bindAddress(bind, tailscaleIp) {
  const b = String(bind || "local").trim().toLowerCase();
  if (b === "local" || b === "localhost") return "127.0.0.1";
  if (b === "tailscale") return tailscaleIp || "127.0.0.1";
  if (b === "all" || b === "lan") return "0.0.0.0";
  return String(bind).trim();
}

export function hostAllowed(hostHeader, { bound, tailscaleIp, machine, extra = [] } = {}) {
  const h = hostOnly(hostHeader);
  if (!h) return false;
  if (LOOPBACK.has(h)) return true;
  if (bound && bound !== "0.0.0.0" && h === String(bound).toLowerCase()) return true;
  if (tailscaleIp && h === tailscaleIp) return true;
  if (machine && h === String(machine).toLowerCase()) return true;
  if (extra.some((x) => hostOnly(x) === h)) return true;
  if (/^[a-z0-9-]+$/.test(h) && !/^\d+$/.test(h)) return true;          // single-label name (LAN / MagicDNS)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(h)) return true;      // Tailscale MagicDNS full name
  // listening on all interfaces: any literal IPv4 is one of ours or unreachable
  if (bound === "0.0.0.0" && /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

// -> null when allowed, otherwise a short reason shown to the user, in opts.lang ("zh" default, or "en")
export function checkRequest({ method, path, headers }, opts) {
  const en = opts && opts.lang === "en";
  const get = (k) => (headers && (typeof headers.get === "function" ? headers.get(k) : headers[k])) || "";
  const host = get("host");
  if (!hostAllowed(host, opts))
    return en ? "The address ‘" + host + "’ is not this computer’s name. If it is your own address, add it to allowedHosts in config.json."
              : "地址「" + host + "」不是这台电脑的名字。若这是你自己的网址，把它加进 config.json 的 allowedHosts。";
  const m = String(method || "GET").toUpperCase();
  const changes = m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
  const api = String(path || "").startsWith("/api/");
  if (!changes && !api) return null;
  const site = get("sec-fetch-site").toLowerCase();
  if (site && site !== "same-origin" && site !== "none") return en ? "Refused a request from another site (" + site + ")." : "拒绝来自其他网站的请求（" + site + "）。";
  const origin = get("origin");
  if (origin) {
    let oh = "";
    try { oh = new URL(origin).host.toLowerCase(); } catch { oh = ""; }
    if (!oh || oh !== String(host).trim().toLowerCase()) return en ? "Refused a request from another site (Origin " + origin + ")." : "拒绝来自其他网站的请求（Origin " + origin + "）。";
  }
  return null;
}
