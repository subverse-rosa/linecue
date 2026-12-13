// router.js — finds the handler for a request in a list of [method, path, handler, max].
// max: the largest body it takes, in bytes (limits.js; SMALL when left out).
//   "/api/jobs"    that path only
//   "/editor/:id"  anything below /editor/; the rest of the path, as sent, becomes the id
// GET also answers HEAD; "*" is any method. An exact path wins over a longer list below a folder.
export function createRouter(routes) {
  const exact = new Map(), below = [];
  for (const [method, path, handler, max] of routes) {
    const prefix = path.endsWith("/:id") ? path.slice(0, -3) : null;
    if (!/^(GET|POST|\*)$/.test(method) || !path.startsWith("/") || typeof handler !== "function" || (prefix ?? path).includes(":"))
      throw new Error("bad route: " + method + " " + path);
    let entry = prefix ? below.find((b) => b.prefix === prefix)?.methods : exact.get(path);
    if (!entry) { entry = Object.create(null); if (prefix) below.push({ prefix, methods: entry }); else exact.set(path, entry); }
    if (entry[method]) throw new Error("two routes for " + method + " " + path);
    entry[method] = { handler, max };
  }
  below.sort((a, b) => b.prefix.length - a.prefix.length);
  const pick = (methods, method) => methods[method === "HEAD" ? "GET" : method] || methods["*"] || null;
  // -> { handler, max, id } or null
  return (method, path) => {
    const e = exact.get(path);
    if (e) { const r = pick(e, method); return r && { ...r, id: "" }; }
    const b = below.find((x) => path.startsWith(x.prefix));
    const r = b && pick(b.methods, method);
    return r ? { ...r, id: path.slice(b.prefix.length) } : null;
  };
}
