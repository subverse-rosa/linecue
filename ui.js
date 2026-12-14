// ui.js — the look every page shares: colours, fonts, buttons, cards, and HTML escaping.
//
// Change a colour here and it changes everywhere. Pages use the variables (var(--acc)), never the
// hex values; tests/ui-test.mjs checks that. The page shell (head, top bar) is pageShell in
// webapp.js. No imports, so anything may import this, the standalone editor included.
export const COLORS = {
  bg: "#14161b",         // page
  bar: "#101216",        // the top bar, the space between panels
  card: "#1b1e25",       // cards and panels
  card2: "#20242c",      // buttons, menus: one step lighter
  hover: "#262b35",      // the same, under the pointer
  head: "#232833",       // panel headings
  field: "#111318",      // inputs, code, progress tracks
  line: "#2a2f39",       // borders
  line2: "#3a4150",      // stronger borders, drag handles
  fg: "#e8eaee", dim: "#9aa2b1", faint: "#838b9a",       // text, secondary, least important (all readable: 4.5:1 or more)
  acc: "#6ea8fe", acc2: "#4b8cf5", acchi: "#82b5ff",     // accent, darker, lighter (hover)
  onacc: "#0b1220",      // text on the accent colour
  sel: "#1a2333",        // the selected or current row
  ok: "#5bd18b", warn: "#e0b341", err: "#f2777a",
  hot: "#ffb38a",        // "needs your decision" (review, inbox)
  mark: "#ffd77a",       // text of a marked word
  oksoft: "#5bd18b1a", warnsoft: "#e0b3411a", errsoft: "#f2777a1a", accsoft: "#6ea8fe1a", dimsoft: "#9aa2b11a",   // tag backgrounds
  marksoft: "#e0b34133", hotsoft: "#ffb38a33",            // background of a marked word; ring of the current question
  okline: "#2f5d43", warnline: "#5d4c22", errline: "#6a3234",   // quiet borders in those colours
  warnbg: "#2a2418", errbg: "#2a1c1e",                    // banners
};
export const SANS = `ui-sans-serif,system-ui,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif`;
export const MONO = `ui-monospace,Consolas,"Microsoft YaHei",monospace`;

// Comes first in every page's <style>; the page's own rules follow and win.
export const BASE_CSS = `
  :root{color-scheme:dark;${Object.entries(COLORS).map(([k, v]) => `--${k}:${v}`).join(";")};
    --sans:${SANS};--mono:${MONO}}
  *{box-sizing:border-box}
  [hidden]{display:none !important}
  body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 var(--sans);padding:0 0 60px}
  .wrap{max-width:760px;margin:0 auto;padding:24px 20px 0}
  .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:16px}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--line);background:var(--card2);color:var(--fg);
    border-radius:8px;padding:7px 13px;font:600 13.5px/1.2 var(--sans);cursor:pointer;text-decoration:none;margin:0}
  .btn:hover{border-color:var(--line2);background:var(--hover)}
  .btn.pri{background:var(--acc);border-color:var(--acc);color:var(--onacc)}
  .btn.pri:hover{background:var(--acchi)}
  .btn.sm{padding:4px 9px;font-size:13px;font-weight:500}
  .btn:disabled{opacity:.5;cursor:default}
  #toast{display:none;position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:var(--head);border:1px solid var(--line2);padding:9px 16px;border-radius:8px;font-size:13px;z-index:20}
  #toast.bad{border-color:var(--err);color:var(--err)}
  :focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  .touch{display:none}                                     /* words for a finger, or for a mouse */
  @media (hover:none){ .touch{display:inline} .mouse{display:none} }
  @media (max-width:640px){ .wrap{padding:16px 12px 0} .btn{padding:10px 14px} }
  @media (max-width:640px),(hover:none){                    /* room for a finger */
    .btn{min-height:44px} .btn.sm{min-height:40px;padding:8px 12px}
    input[type=checkbox],input[type=radio]{width:20px !important;height:20px !important;flex:none}
    input:not([type=checkbox],[type=radio],[type=range],[type=file]),select,textarea{font-size:16px !important}   /* an iPhone zooms the page in on anything smaller */
  }
`;

export function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export const ESC_JS = esc.toString();      // the same function, for a page's own script
