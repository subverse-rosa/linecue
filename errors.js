// errors.js — what can go wrong in a request. Each kind has a fixed code (for programs), a status
// and a text in the page's language.
//
// Anywhere while answering a request: throw new Problem("no_job"). The one entrance in
// server/routes.js turns it into the answer:
//   /api/...  and anything that is not a GET   { ok: false, error: "text", code: "no_job" }
//   a page opened in a browser                 a page with the text
//   any other file                             the text
// Answers that went well keep their own shape; they never have a "code".
// Codes are an interface: add new ones, but do not rename or reuse them.
import { localize } from "./i18n.js";

export const ERRORS = {
  bad_request:       [400, "请求格式不对"],
  not_found:         [404, "没有这个网页或文件"],
  too_large:         [413, "内容太大了,没有收下"],
  too_many:          [429, "请求太频繁,请稍等几秒再试"],
  server_error:      [500, "服务出错了。详情已写进日志。"],

  // who may ask
  foreign_request:   [403, "拒绝了来自别处的请求"],
  not_paired:        [401, "这台设备还没配对。打开 /pair 输入配对码。"],
  this_pc_only:      [403, "只能在运行 Linecue 的电脑上设定。"],
  pairing_blocked:   [429, "错太多次了,10 分钟后再试。"],
  no_pairing_code:   [400, "没有有效的配对码:在已配对的设备上重新点「配对新设备」。"],
  wrong_code:        [400, "配对码不对。"],
  wrong_code_ended:  [400, "配对码不对,已失效:请重新产生一个。"],
  no_device:         [404, "找不到这台设备。"],
  no_name:           [400, "名字不能空白。"],

  // jobs
  no_job:            [404, "找不到这个任务,可能已经删除"],
  job_ended:         [409, "这个任务已经结束了"],
  queue_full:        [409, "排队的任务太多了,等一些跑完再加"],
  not_a_link:        [400, "这看起来不是链接,请贴完整的 YouTube 网址。"],
  is_playlist:       [400, "这是整个播放清单或频道,不是一个视频。"],
  bad_playlist:      [400, "读不到这个播放清单"],
  no_models:         [400, "没有 Whisper 模型。到「设置」里的安装页下载。"],
  no_report:         [404, "这个任务没有复查数据"],
  not_srt:           [400, "这个文件不是 .srt 字幕"],

  // uploads
  not_media:         [400, "这不是影音文件"],
  no_upload:         [404, "这次上传已经失效,请重新选文件"],
  upload_at:         [409, "上传还没完成"],
  uploads_full:      [409, "还没传完的文件太多了,等一些传完再加"],
  no_space:          [507, "运行 Linecue 的电脑磁盘空间不够"],

  // editor and reviews
  empty_srt:         [400, "字幕是空的或格式不对,没有保存"],
  no_review:         [404, "这个审阅会话不存在或已失效"],
  bad_review:        [400, "打不开这份审阅清单"],
  saved_elsewhere:   [409, "这份字幕在别处存过新的一版,没有保存"],
  would_overwrite:   [400, "会覆盖原来的字幕,没有保存"],

  // settings
  bad_setting:       [400, "这个设置不能用"],
  no_watchdog:       [409, "Linecue 这次启动后不会自动恢复,在这里重启会停掉它。请关掉再重新打开。"],
  update_failed:     [500, "yt-dlp 更新失败"],
  app_failed:        [500, "没能加到开始菜单。原因在日志里。"],
  no_github:         [502, "连不上 GitHub,稍后再试"],
  no_earlier:        [409, "没有可以退回的版本"],
  no_tailscale:      [404, "这台电脑没装 Tailscale。"],
  tailscale_failed:  [500, "Tailscale 没有照做"],
};

// text: instead of the usual one, when the cause is known more exactly (already in the page's
// language). extra: more fields for the JSON answer.
export class Problem extends Error {
  constructor(code, { text = "", ...extra } = {}) {
    if (!Object.hasOwn(ERRORS, code)) throw new Error("unknown error code: " + code);
    super(text || code);
    this.code = code;
    this.status = ERRORS[code][0];
    this.text = text;
    this.extra = extra;
  }
  say(lang) { return this.text || localize(ERRORS[this.code][1], lang, true); }
}
