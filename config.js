// config.js — reading, checking and saving config.json. settings-table.json says which settings
// exist, with their defaults and limits; nothing else in the code repeats a default.
//
// A value that does not pass its check is reported (see problems()) and its default is used, so a
// typo never stops the server. keepJobs is the exception: unreadable means "keep every job",
// because a wrong number there deletes files. A config.json that cannot be read at all is never
// written to: the defaults apply until someone repairs it.
//
// "live" settings change as soon as they are saved. The others keep the value they had at start
// until the next one, so the running server never works with half of a change.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { writeAtomic } from "./files.js";
import { L } from "./i18n.js";

const { _comment, ...TABLE } = JSON.parse(readFileSync(join(import.meta.dir, "settings-table.json"), "utf8"));
export { TABLE };

const empty = (v) => v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// -> the value in its proper form, or undefined for "not set"; throws with the reason.
// cookieIds: the login sources this install has (only checked when given).
export function check(key, v, t = L("zh"), cookieIds = null) {
  const f = TABLE[key];
  if (empty(v)) return undefined;
  const path = (x) => {
    const s = String(x).trim();
    if (/[\u0000<>|"?*]/.test(s.replace(/^[a-z]:/i, ""))) throw new Error(t`路径里有不允许的字符:` + s);
    return s;
  };
  switch (f.kind) {
    case "choice": if (!f.choices.includes(v)) throw new Error(t`不认识的值:` + key); return v;
    case "cookie": if (typeof v !== "string" || (cookieIds && !cookieIds.includes(v))) throw new Error(t`不认识的登录来源:` + v); return v;
    case "bool": if (typeof v !== "boolean") throw new Error(t`不认识的值:` + key); return v;
    case "int": {
      const n = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < f.min || n > f.max) throw new Error(key + t`:要填整数,范围 ` + f.min + "–" + f.max);
      return n;
    }
    case "path": return path(v) || undefined;
    case "paths": {
      const list = (Array.isArray(v) ? v : String(v).split(/\r?\n/)).map(path).filter(Boolean);
      return list.length ? list : undefined;
    }
    case "bind": {
      const s = String(v).trim().toLowerCase();
      if (![...f.choices, "localhost", "lan"].includes(s) && !/^[0-9a-f]*[.:][0-9a-f.:]+$/.test(s)) throw new Error(t`不认识的监听方式:` + v);
      return s;
    }
    case "hosts": {
      const list = (Array.isArray(v) ? v : String(v).split(/[\s,]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
      for (const h of list) if (!/^[a-z0-9.-]+(:\d+)?$/.test(h)) throw new Error(t`不是主机名:` + h);
      return list.length ? list : undefined;
    }
  }
  throw new Error("unknown kind for " + key);
}

export function createConfig(dataDir, env = process.env) {
  const file = join(dataDir, "config.json");
  let broken = "";                                    // why config.json cannot be read, or ""
  function read() {
    broken = "";
    if (!existsSync(file)) return {};
    try {
      const o = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not a JSON object");
      return o;
    } catch (e) { broken = String(e.message || e); return {}; }
  }
  let now = read();                                   // config.json as last read or saved
  const boot = { ...now };                            // ... and as it was when the server started

  const envOf = (key) => (TABLE[key].env && env[TABLE[key].env] ? TABLE[key].env : "");
  const fallback = (key) => TABLE[key].default;
  const onBad = (key) => TABLE[key].ifInvalid ?? fallback(key);
  function valueIn(raw, key) {
    if (envOf(key)) {
      const v = env[envOf(key)];
      if (TABLE[key].kind === "bind") return v;       // HOST may be any address or name
      try { return check(key, v) ?? fallback(key); } catch { return onBad(key); }
    }
    if (raw === now && broken) return onBad(key);
    try { return check(key, raw[key]) ?? fallback(key); } catch { return onBad(key); }
  }
  const source = (key) => (TABLE[key].live ? now : boot);

  return {
    file,
    raw: boot,                                        // for private modules, which have keys of their own
    get: (key) => valueIn(source(key), key),
    isSet: (key) => !!envOf(key) || !empty(source(key)[key]),
    // a folder setting as a full path; "" when it is not set and has no default
    path(key) { const v = valueIn(source(key), key); return !v ? "" : isAbsolute(v) ? v : join(dataDir, v); },
    envOf,
    saved: () => { now = read(); return now; },       // what the Settings page shows
    get broken() { return broken; },
    // settings saved but waiting for a restart
    pending: () => broken ? [] : Object.keys(TABLE).filter((k) => !TABLE[k].live && !same(valueIn(now, k), valueIn(boot, k))),
    // what is wrong with the file: [{ sev, msg }]
    problems(lang = "zh") {
      const t = L(lang);
      if (broken) return [{ sev: "bad", msg: t`config.json 读不了,现在用的是默认设置。请修好这个文件再重启:` + broken }];
      const out = [];
      for (const k of Object.keys(TABLE)) {
        if (envOf(k)) { if (TABLE[k].kind !== "bind") try { check(k, env[envOf(k)], t); } catch (e) { out.push({ sev: "warn", msg: t`环境变量 ` + envOf(k) + t` 的值不能用:` + e.message }); } }
        else try { check(k, now[k], t); } catch (e) { out.push({ sev: "warn", msg: t`config.json 里有一项不能用,没有采用:` + e.message }); }
      }
      return out;
    },
    // Save some settings; a value of "" or null removes the key. local: the request comes from
    // the PC running Linecue. Everything is checked before anything is written.
    save(changes, { local = false, cookieIds = null, lang = "zh" } = {}) {
      const t = L(lang), cfg = { ...read() }, done = [];
      if (broken) throw new Error(t`config.json 读不了,没有保存。请先修好这个文件:` + broken);
      for (const [key, v] of Object.entries(changes || {})) {
        const f = Object.hasOwn(TABLE, key) ? TABLE[key] : null;
        if (!f || f.where === "none") throw new Error(t`不能在这里改:` + key);
        if (f.where === "local" && !local) throw new Error(t`这一项只能在运行 Linecue 的电脑上改:` + key);
        const before = cfg[key], value = check(key, v, t, cookieIds);
        if (value === undefined) delete cfg[key]; else cfg[key] = value;
        if (!same(before, cfg[key])) done.push(key);
      }
      let backup = null;
      if (done.length) {
        mkdirSync(join(dataDir, "backups"), { recursive: true });
        if (existsSync(file)) {
          backup = join(dataDir, "backups", "config-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
          copyFileSync(file, backup);
        }
        writeAtomic(file, JSON.stringify(cfg, null, 2) + "\n");
        now = cfg;
      }
      return { changed: done, backup };
    },
    // Write settings this install has not got yet (server/access.js), and use them from this start on.
    migrate(add) {
      Object.assign(boot, add);
      now = { ...read(), ...add };
      writeAtomic(file, JSON.stringify(now, null, 2) + "\n");
    },
  };
}
