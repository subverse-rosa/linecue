// tailscale.js — the https address `tailscale serve` gives Linecue: whether it is on, and switching it.
const run = async (exe, args, ms) => {
  try {
    const p = Bun.spawn([exe, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const kill = setTimeout(() => p.kill(), ms);
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const c = await p.exited; clearTimeout(kill);
    return { ok: c === 0, out, all: (out + err).trim() };
  } catch (e) { return { ok: false, out: "", all: e.message }; }
};

// What `tailscale serve status --json` says about us. hosts: where this server listens.
// -> { state: "on", url, port } | { state: "taken", url } (the usual address opens something else) | { state: "off" }
export function serveState(json, port, hosts) {
  let taken = null;
  for (const [at, site] of Object.entries(json?.Web || {})) {
    const [, name, n] = /^(.*):(\d+)$/.exec(at) || [], to = site?.Handlers?.["/"];
    if (!name || !to || !json.TCP?.[n]?.HTTPS) continue;
    const url = "https://" + name + (n === "443" ? "" : ":" + n);
    let u = null;
    if (to.Proxy) try { u = new URL(/^[\w+-]+:\/\//.test(to.Proxy) ? to.Proxy : "http://" + to.Proxy); } catch {}
    if (u && Number(u.port) === port && hosts.includes(u.hostname)) return { state: "on", url, port: Number(n) };
    if (n === "443") taken = { state: "taken", url };
  }
  return taken || { state: "off" };
}

// ctx: { exe() -> tailscale.exe or null, port, bindHost }
export function createServe({ exe, port, bindHost }) {
  const loop = ["127.0.0.1", "0.0.0.0", "::"].includes(bindHost), hosts = loop ? ["127.0.0.1", "localhost"] : [bindHost];
  // It must forward to where the server listens: with "tailscale" that is only the Tailscale address.
  const target = loop ? String(port) : `http://${bindHost.includes(":") ? "[" + bindHost + "]" : bindHost}:${port}`;
  let last = { at: 0, val: null };
  // as serveState, or { state: "none" } (no Tailscale here) | { state: "unknown" } (it does not answer)
  async function state() {
    if (Date.now() - last.at < 5000) return last.val;
    let val = { state: "none" };
    if (exe()) {
      const r = await run(exe(), ["serve", "status", "--json"], 4000);
      try { val = r.ok ? serveState(JSON.parse(r.out || "{}"), port, hosts) : { state: "unknown" }; } catch { val = { state: "unknown" }; }
    }
    last = { at: Date.now(), val };
    return val;
  }
  async function set(on) {
    last.at = 0;
    const now = await state();
    if (!on && now.state !== "on") return { ok: true, out: "" };            // off already, or not ours to switch off
    const r = await run(exe(), on ? ["serve", "--bg", target] : ["serve", "--https=" + now.port, "off"], 20000);
    last.at = 0;
    return { ok: r.ok, out: r.all };
  }
  return { state, set };
}
