// env.js — where things are on this computer, and the settings every part of the server reads.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { createConfig } from "../config.js";
import { L, systemLang } from "../i18n.js";

// HERE = where this code lives (a local copy deployed from the repo).
// DATA = everything that is not code: jobs, run state, logs, binaries, config, secrets.
//        YTSRT_DATA env > C:\yt-srt-data (if it exists) > APP if it has jobs\ (old single-folder
//        layout) > %LOCALAPPDATA%\yt-srt (Windows) or ~/.local/share/yt-srt.
export const HERE = join(import.meta.dir, "..");      // the folder of yt-srt-server.js
const APP = HERE;
export const DATA = process.env.YTSRT_DATA ||
  (process.platform === "win32" && existsSync("C:\\yt-srt-data") ? "C:\\yt-srt-data" :
   existsSync(join(APP, "jobs")) ? APP :
   process.platform === "win32" ? join(process.env.LOCALAPPDATA || join(os.homedir(), "AppData", "Local"), "yt-srt") :
   join(os.homedir(), ".local", "share", "yt-srt"));
export function readJson(f) { try { return JSON.parse(readFileSync(f, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } }
// config.json in DATA. settings-table.json lists every setting and its default.
export const conf = createConfig(DATA);
// Interface language: pages follow the browser (or the 中文/EN switch); MCP answers and the
// console use serverLang(): config "lang" ("zh" / "en"), else the system locale.
export const serverLang = () => systemLang(conf.get("lang"));
export const tm = (...a) => L(serverLang())(...a);
export const BIN = conf.path("binDir");
export const JOBS_DIR = conf.path("jobsDir");
export const RUN_DIR = conf.path("runDir");
export const LOGS_DIR = conf.path("logsDir");
export const BOOT = Date.now();
export const PORT = conf.get("port");

// The running web server; null until it listens.
export const web = { server: null };
export const baseUrl = () => (web.server ? `http://${web.server.hostname}:${web.server.port}` : "");
