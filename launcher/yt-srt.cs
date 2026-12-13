// yt-srt.cs - the Start menu icon: opens Linecue in a window of its own.
//
//   yt-srt.exe --app <code folder> <data folder>   on the PC that runs Linecue: starts it first if needed
//   yt-srt.exe --open <address>                    on another PC: only opens the Linecue over there
//
// Built on the PC itself by "yt-srt.bat app", with the C# compiler that is part of Windows (so only
// C# 5). It stays small on purpose: starting is yt-srt.ps1's job ("open"), the rest is the pages'.
// The window is Edge's (or Chrome's) app window in the person's own profile, so the language, the
// notifications and the pairing of this PC stay. Closing it stops nothing: work goes on.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class YtSrt
{
    private static readonly bool Zh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
    private static string T(string zh, string en) { return Zh ? zh : en; }
    // For tests: write what would be opened, or the error, to this file and show nothing.
    private static readonly string Dry = Environment.GetEnvironmentVariable("YTSRT_LAUNCHER_TEST");

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        // servers behind https (tailscale serve) need TLS 1.2, which older .NET leaves off
        ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        bool first;
        using (var one = new Mutex(true, @"Local\yt-srt-launcher", out first))
        {
            if (!first) return;                      // already starting: its window is about to come
            while (true)
            {
                string url = null, problem = null;
                try { url = Find(args, out problem); }
                catch (Exception e) { problem = e.Message; }
                if (url != null) { try { Show(url); return; } catch (Exception e) { problem = e.Message; } }
                if (Dry != null) { File.WriteAllText(Dry, "error: " + problem); return; }
                if (MessageBox.Show(problem, "Linecue", MessageBoxButtons.RetryCancel, MessageBoxIcon.Warning) != DialogResult.Retry) return;
            }
        }
    }

    // -> the address to open, or null and why not
    private static string Find(string[] args, out string problem)
    {
        problem = null;
        if (args.Length == 2 && args[0] == "--open")
        {
            Uri u;
            if (!Uri.TryCreate(args[1], UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https"))
            {
                problem = T("这个地址不能用：", "This address cannot be used: ") + args[1];
                return null;
            }
            var there = u.GetLeftPart(UriPartial.Authority);
            var ok = false;
            Splash.While(T("正在连接…", "Connecting…"), say => { ok = Answers(there, 8000) || Answers(there, 8000); });
            if (ok) return there + "/";
            problem = T("连不上 Linecue：", "Cannot reach Linecue at ") + there + "\n\n" +
                T("运行 Linecue 的电脑可能关机或没开 Linecue，或这台电脑没连上网络（例如 Tailscale）。",
                  "The PC that runs it may be off, Linecue may not be running there, or this PC is not connected (to Tailscale, for example).");
            return null;
        }
        if (args.Length == 3 && args[0] == "--app")
        {
            var script = Path.Combine(args[1], "yt-srt.ps1");
            if (!File.Exists(script))
            {
                problem = T("找不到 Linecue 的文件夹，可能被移走了：", "The Linecue folder is not there any more: ") + args[1] + "\n\n" +
                    T("在新的位置再双击一次 install.bat。", "Double-click install.bat in its new place.");
                return null;
            }
            string url = Running(args[2]), said = null;
            if (url == null)
                Splash.While(T("正在启动 Linecue…", "Starting Linecue…"), say => { url = Start(script, args[2], say, out said); });
            problem = T("Linecue 没有启动。", "Linecue did not start.") + (String.IsNullOrEmpty(said) ? "" : "\n\n" + said);
            return url;
        }
        problem = T("请从开始菜单打开 Linecue，或再双击一次 install.bat。", "Open Linecue from the Start menu, or double-click install.bat again.");
        return null;
    }

    private static bool Answers(string url, int ms)
    {
        try
        {
            var r = (HttpWebRequest)WebRequest.Create(url + "/healthz");
            r.Timeout = ms; r.ReadWriteTimeout = ms; r.Proxy = null;
            using (var a = r.GetResponse())
            using (var s = new StreamReader(a.GetResponseStream()))
                return s.ReadToEnd().Contains("\"uptimeSec\"");
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
    }

    // A server that is already up: it writes its address to run\server.json.
    private static string Running(string data)
    {
        try
        {
            var j = File.ReadAllText(Path.Combine(data, @"run\server.json"));
            var host = Regex.Match(j, "\"host\":\\s*\"([^\"]+)\"").Groups[1].Value;
            var port = Regex.Match(j, "\"port\":\\s*(\\d+)").Groups[1].Value;
            if (host == "" || port == "") return null;
            var url = "http://" + (host == "0.0.0.0" ? "127.0.0.1" : host) + ":" + port;
            return Answers(url, 4000) ? url + "/" : null;
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    // yt-srt.ps1 open: says what it is doing in lines of "@@ {json}", at the end the address.
    private static string Start(string script, string data, Action<string> say, out string said)
    {
        var info = new ProcessStartInfo("powershell.exe",
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" open -Progress")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardInput = true,
            WorkingDirectory = Path.GetDirectoryName(script)
        };
        info.EnvironmentVariables["YTSRT_DATA"] = data;
        string url = null;
        var last = new List<string>();
        using (var p = Process.Start(info))
        {
            p.StandardInput.Close();
            string line;
            while ((line = p.StandardOutput.ReadLine()) != null)
            {
                if (!line.StartsWith("@@ ")) { if (line.Trim() != "") last.Add(line.Trim()); continue; }
                var m = Regex.Match(line, "\"url\":\\s*\"([^\"]+)\"");
                if (m.Success) { url = m.Groups[1].Value + "/"; break; }     // the script may linger; we need not
                if (line.Contains("\"bun\"") && line.Contains("\"start\""))
                    say(T("第一次打开：正在下载运行环境（约 50 MB）…", "First time: downloading what it runs on (about 50 MB)…"));
                else say(T("正在启动 Linecue…", "Starting Linecue…"));
            }
        }
        said = String.Join("\n", last.GetRange(Math.Max(0, last.Count - 6), Math.Min(6, last.Count)));
        return url;
    }

    // ---------------------------------------------------------------- the window
    private static void Show(string url)
    {
        if (Dry != null) { File.WriteAllText(Dry, url); return; }
        if (Focus()) return;
        foreach (var exe in new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" })
            foreach (var at in new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.LocalApplicationData })
            {
                var file = Path.Combine(Environment.GetFolderPath(at), exe);
                if (!File.Exists(file)) continue;
                using (Process.Start(new ProcessStartInfo(file, "--app=\"" + url + "\"") { UseShellExecute = false })) { }
                return;
            }
        using (Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })) { }
    }

    private delegate bool Each(IntPtr w, IntPtr p);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Each f, IntPtr p);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr w, int how);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr w, StringBuilder s, int n);

    // Already open in an app window, on the main page, Settings or the like: show that one. (An editor
    // window is named after its video and is left alone. A browser tab's window has the
    // browser's name after the title, so it does not match.)
    private static bool Focus()
    {
        var found = IntPtr.Zero;
        EnumWindows((w, p) =>
        {
            var s = new StringBuilder(200);
            if (!IsWindowVisible(w) || GetClassName(w, s, 200) == 0 || s.ToString() != "Chrome_WidgetWin_1") return true;
            GetWindowText(w, s, 200);
            var t = s.ToString();                       // "yt-srt": the one over there is from before the new name
            if (t != "Linecue" && !t.EndsWith(" · Linecue") && t != "yt-srt" && !t.EndsWith(" · yt-srt")) return true;
            found = w;
            return false;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) return false;
        if (IsIconic(found)) ShowWindowAsync(found, 9);
        return SetForegroundWindow(found);
    }

    // ---------------------------------------------------------------- "Starting Linecue…"
    private sealed class Splash : Form
    {
        private readonly Label text = new Label();

        private Splash(string first)
        {
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            Text = "Linecue";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = SystemFonts.MessageBoxFont;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false; MinimizeBox = false; ControlBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(400, 92);
            text.SetBounds(20, 18, 360, 24); text.Text = first; text.AutoEllipsis = true;
            Controls.Add(text);
            Controls.Add(new ProgressBar { Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30, Bounds = new Rectangle(20, 52, 360, 16) });
        }

        // Does the work beside this thread; the window only shows when it takes a moment.
        public static void While(string first, Action<Action<string>> work)
        {
            Exception wrong = null;
            var says = first;
            var t = new Thread(() => { try { work(s => Volatile.Write(ref says, s)); } catch (Exception e) { wrong = e; } });
            t.IsBackground = true;
            t.Start();
            if (Dry != null) t.Join();
            if (!t.Join(700))
                using (var f = new Splash(first))
                using (var tick = new System.Windows.Forms.Timer { Interval = 150 })
                {
                    tick.Tick += (a, b) => { f.text.Text = Volatile.Read(ref says); if (!t.IsAlive) f.Close(); };
                    tick.Start();
                    Application.Run(f);
                }
            if (wrong != null) throw new InvalidOperationException(wrong.Message, wrong);
        }
    }
}
