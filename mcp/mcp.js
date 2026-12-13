// yt-srt MCP endpoint: Streamable HTTP, stateless (one server + transport per request).
// Bundled with the official SDK into mcp.bundle.js so the PC needs no node_modules.
//   cd mcp && bun install && bun run build   (writes ../mcp.bundle.js)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

// api: { version, tools: { name: async (args) => result }, tr?: (text) => text,
//        extra?: [{ name, title, description, input, run }] }. Each tool
// returns a plain object with a 说明 (explanation) field; thrown errors become isError results.
// tr translates the Chinese descriptions below (the server passes its interface language).
export function createMcpHandler(api) {
  const tr = api.tr || ((s) => s);
  const T = (strings, ...vals) => tr(strings.reduce((a, s, i) => a + vals[i - 1] + s));
  const ok = (r) => ({ content: [{ type: "text", text: JSON.stringify(r, null, 2) }], structuredContent: r });
  const fail = (e) => {
    const r = { ok: false, 说明: String(e && e.message || e) };
    return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }], structuredContent: r, isError: true };
  };
  const wrap = (fn) => async (args) => { try { return ok(await fn(args || {})); } catch (e) { return fail(e); } };

  const model = z.string().optional().describe(T`模型名,如 large-v3、large-v3-turbo、small(不带 ggml- 和 .bin 也可);不填 = 已安装里最好的那个`);
  const language = z.string().default("zh").describe(T`语言代码:zh、en、auto 等`);
  const dtw = z.boolean().default(true).describe(T`DTW 逐字时间(较慢);模型没有 DTW 预设时自动关闭`);

  // { name: { type: "string" | "number" | "boolean", description, default?, optional? } } as zod types
  const types = { string: () => z.string(), number: () => z.number(), boolean: () => z.boolean() };   // named, so only these are bundled
  const shape = (input) => Object.fromEntries(Object.entries(input || {}).map(([k, p]) => {
    const t = types[p.type](), v = p.default !== undefined ? t.default(p.default) : p.optional ? t.optional() : t;
    return [k, p.description ? v.describe(p.description) : v];
  }));

  function build() {
    const s = new McpServer({ name: "yt-srt", version: api.version || "1.0.0" }, {
      instructions: T`yt-srt:在运行 yt-srt 的电脑上用 Whisper 把 YouTube 网址或本地影音转成字幕,并提供字幕审阅编辑器。` +
        T`所有路径参数只能位于允许的根目录内(见 list_jobs 返回的 allowed_roots)。转写是异步的:先拿 job_id,再用 job_status 轮询。`,
    });
    s.registerTool("transcribe_url", {
      title: T`转写 YouTube 网址`,
      description: T`提交一个 YouTube 网址去转写,立即返回 job_id。之后用 job_status 查进度,完成后用 export_job 取输出包。`,
      inputSchema: { url: z.string().describe(T`YouTube 网址`), model, language, dtw },
    }, wrap(api.tools.transcribe_url));
    s.registerTool("transcribe_file", {
      title: T`转写本地影音文件`,
      description: T`转写允许根目录内的本地视频或音频(ffmpeg 先抽成 16k 单声道),流程与输出包和网址任务相同。返回 job_id。`,
      inputSchema: {
        path: z.string().describe(T`影音文件的完整路径(运行 yt-srt 的那台电脑上的路径)`), model, language, dtw,
        max_seconds: z.number().positive().optional().describe(T`只转写开头这么多秒(测试用);省略则整段`),
      },
    }, wrap(api.tools.transcribe_file));
    s.registerTool("job_status", {
      title: T`查询任务状态`,
      description: T`返回任务的状态(排队中/处理中/完成/失败)、进度、标题、错误原因和复查摘要。`,
      inputSchema: { job_id: z.string() },
    }, wrap(api.tools.job_status));
    s.registerTool("list_jobs", {
      title: T`列出任务`,
      description: T`列出最近的任务(新的在前),并返回允许的路径根目录。`,
      inputSchema: { limit: z.number().int().positive().max(100).default(20) },
    }, wrap(api.tools.list_jobs));
    s.registerTool("export_job", {
      title: T`导出输出包`,
      description: T`把完成任务的输出包(.srt、.marked.srt、.txt、.lowconf.txt、.listen.txt、.lint.txt、.whisper.json、info.txt)解到 dest_dir。不覆盖同名文件,冲突时加后缀。`,
      inputSchema: { job_id: z.string(), dest_dir: z.string().describe(T`目标文件夹(允许根目录内;不存在会建立)`) },
    }, wrap(api.tools.export_job));
    s.registerTool("open_review", {
      title: T`开审阅会话`,
      description: T`用字幕、review.json(可选)和影音(可选)建一个审阅会话,返回在浏览器里打开的编辑器链接。media_path 省略时按 review.json 的 media_hint 在同文件夹或上一层查找。`,
      inputSchema: {
        srt_path: z.string(),
        review_path: z.string().optional().describe(T`省略时找 <字幕名>.review.json`),
        media_path: z.string().optional(),
      },
    }, wrap(api.tools.open_review));
    s.registerTool("get_decisions", {
      title: T`取审阅结果`,
      description: T`返回编辑器保存的裁决 JSON(<原名>.review.decisions.json)和编辑后字幕(<原名>.edited.srt)的路径与内容摘要。给 session_id 或 srt_path 其一。`,
      inputSchema: { session_id: z.string().optional(), srt_path: z.string().optional() },
    }, wrap(api.tools.get_decisions));
    s.registerTool("update_ytdlp", {
      title: T`更新 yt-dlp`,
      description: T`运行 bin\\yt-dlp.exe -U,返回更新前后的版本号。YouTube 下载失败(验证解不开)时先试这个。`,
      inputSchema: {},
    }, wrap(api.tools.update_ytdlp));
    // tools from this install's private modules, already in the right language
    for (const x of api.extra || []) s.registerTool(x.name, { title: x.title, description: x.description, inputSchema: shape(x.input) }, wrap(x.run));
    return s;
  }

  return async function handle(req) {
    const server = build();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try { return await transport.handleRequest(req); }
    finally { setTimeout(() => { transport.close().catch(() => {}); server.close().catch(() => {}); }, 1000); }
  };
}
