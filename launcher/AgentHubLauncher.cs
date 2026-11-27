// Agent Hub.exe: double-click to start Agent Hub and open it in its own window.
//
// Normal launches open the native Tauri client. Headless preview flags retain the checkout's
// existing isolated test-room workflow. The installed Windows package runs Tauri directly.
// Flags: --install-shortcuts [--to <folder>]  --uninstall-shortcuts  --no-window  --no-prompt
//        --print-url <file>  --data-dir <dir>  --live-data-dir <dir>
//
// Built with the C# compiler that ships with Windows (scripts/build-launcher.mjs); no runtime downloads.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Agent Hub")]
[assembly: AssemblyProduct("Agent Hub")]
[assembly: AssemblyDescription("Starts Agent Hub and opens it in its own window")]
[assembly: AssemblyCompany("Agent Hub")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class AgentHubLauncher
{
    static string Root;
    static string LogPath;

    [STAThread]
    static int Main(string[] args)
    {
        Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        var opts = ParseArgs(args);
        string dataDir = Get(opts, "data-dir", Path.Combine(Root, "data\\live-copy"));
        Directory.CreateDirectory(Path.Combine(Root, "data"));
        LogPath = Path.Combine(Root, "data\\launcher.log");
        try
        {
            if (opts.ContainsKey("install-shortcuts")) { InstallShortcuts(Get(opts, "to", null)); return 0; }
            if (opts.ContainsKey("uninstall-shortcuts")) { RemoveShortcuts(Get(opts, "to", null)); return 0; }

            if (!opts.ContainsKey("no-window") && !opts.ContainsKey("print-url"))
            {
                string native = Path.Combine(Root, @"desktop\target\release\agent-hub-desktop.exe");
                if (!File.Exists(native)) throw new Exception("Build the Agent Hub desktop client with npm run build:app.");
                Process.Start(new ProcessStartInfo(native, opts.ContainsKey("sandbox") ? "--sandbox" : "") {
                    UseShellExecute = false, WorkingDirectory = Root
                });
                return 0;
            }

            // Keep the headless preview available to existing callers.
            bool first;
            using (var gate = new Mutex(true, "Local\\AgentHub.Launcher", out first))
            {
                if (!first) gate.WaitOne(TimeSpan.FromSeconds(120));
                try
                {
                    string url = RunningUrl(dataDir) ?? StartHub(opts, dataDir);
                    if (opts.ContainsKey("print-url")) File.WriteAllText(Get(opts, "print-url", ""), url);
                    if (!opts.ContainsKey("no-window")) OpenWindow(url);
                }
                finally { gate.ReleaseMutex(); }
            }
            if (!opts.ContainsKey("no-prompt")) OfferShortcutsOnce();
            return 0;
        }
        catch (Exception ex)
        {
            Log("error: " + ex.Message);
            if (!opts.ContainsKey("no-window"))
                MessageBox.Show(ex.Message + "\n\nDetails: " + LogPath, "Agent Hub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // ---------- start or reuse ----------

    /** The sign-in link of a test copy that already answers, or null. */
    static string RunningUrl(string dataDir)
    {
        string portFile = Path.Combine(dataDir, "app.port");
        string tokenFile = Path.Combine(dataDir, "secret.token");
        if (!File.Exists(portFile) || !File.Exists(tokenFile)) return null;
        int port;
        if (!int.TryParse(File.ReadAllText(portFile).Trim(), out port) || port == 18790) return null;
        if (!Healthy(port)) return null;
        Log("reusing the running test copy on port " + port);
        return "http://127.0.0.1:" + port + "/?token=" + File.ReadAllText(tokenFile).Trim();
    }

    static bool Healthy(int port)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/health");
            req.Timeout = 2000;
            req.Proxy = null;
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var r = new StreamReader(res.GetResponseStream()))
                return r.ReadToEnd().Contains("\"ok\":true");
        }
        catch { return false; }
    }

    static string StartHub(Dictionary<string, string> opts, string dataDir)
    {
        string script = Path.Combine(Root, "start-app.ps1");
        if (!File.Exists(script)) throw new Exception("start-app.ps1 is missing next to Agent Hub.exe (" + Root + ").");
        string lastError = "";
        for (int port = 18791; port <= 18795; port++)
        {
            var a = new StringBuilder();
            a.Append("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ").Append(Quote(script));
            a.Append(" -NoBrowser -DataDir ").Append(Quote(dataDir));
            if (port != 18791) a.Append(" -Port ").Append(port);
            if (opts.ContainsKey("live-data-dir")) a.Append(" -LiveDataDir ").Append(Quote(opts["live-data-dir"]));
            string output;
            int code = RunHidden("powershell.exe", a.ToString(), 180, out output);
            Log("start-app.ps1 port " + port + " exit " + code + ":\n" + output);
            Match m = Regex.Match(output, @"Open: (http://127\.0\.0\.1:\d+/\?token=\S+)");
            if (code == 0 && m.Success) return m.Groups[1].Value;
            lastError = LastLines(output, 6);
            if (!output.Contains("Something else answers")) break; // only a busy port is worth another try
        }
        throw new Exception("Agent Hub could not start.\n\n" + lastError);
    }

    static int RunHidden(string file, string arguments, int timeoutSec, out string output)
    {
        var psi = new ProcessStartInfo(file, arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = Root,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        using (var p = Process.Start(psi))
        {
            var err = p.StandardError.ReadToEndAsync();
            string outText = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(timeoutSec * 1000)) { try { p.Kill(); } catch { } }
            output = outText + err.Result;
            return p.HasExited ? p.ExitCode : -1;
        }
    }

    // ---------- the window ----------

    static void OpenWindow(string url)
    {
        string browser = AppPath("msedge.exe") ?? AppPath("chrome.exe");
        if (browser != null)
        {
            // App mode: its own window and taskbar entry, no address bar or tabs.
            Process.Start(new ProcessStartInfo(browser, "--app=" + Quote(url) + " --window-size=1400,900") { UseShellExecute = false });
            Log("opened " + Path.GetFileName(browser) + " app window");
            return;
        }
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        Log("opened the default browser");
    }

    static string AppPath(string exe)
    {
        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            using (var k = hive.OpenSubKey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe))
            {
                var v = k == null ? null : k.GetValue("") as string;
                if (!string.IsNullOrEmpty(v) && File.Exists(v.Trim('"'))) return v.Trim('"');
            }
        }
        return null;
    }

    // ---------- shortcuts ----------

    static void OfferShortcutsOnce()
    {
        string flag = Path.Combine(Root, "data\\launcher-shortcuts-asked");
        if (File.Exists(flag)) return;
        File.WriteAllText(flag, DateTime.Now.ToString("s"));
        var answer = MessageBox.Show("Add Agent Hub to your desktop and Start menu?", "Agent Hub", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
        if (answer == DialogResult.Yes) InstallShortcuts(null);
    }

    static IEnumerable<string> ShortcutFolders(string to)
    {
        if (to != null) return new[] { to };
        return new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Environment.GetFolderPath(Environment.SpecialFolder.Programs) };
    }

    static void InstallShortcuts(string to)
    {
        string exe = Assembly.GetExecutingAssembly().Location;
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(shellType);
        foreach (string folder in ShortcutFolders(to))
        {
            Directory.CreateDirectory(folder);
            string lnk = Path.Combine(folder, "Agent Hub.lnk");
            object sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
            Type t = sc.GetType();
            t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { exe });
            t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { Root });
            t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { exe + ",0" });
            t.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "Agent Hub: your agents' shared room" });
            t.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            Log("shortcut: " + lnk);
        }
    }

    static void RemoveShortcuts(string to)
    {
        foreach (string folder in ShortcutFolders(to))
        {
            string lnk = Path.Combine(folder, "Agent Hub.lnk");
            if (File.Exists(lnk)) { File.Delete(lnk); Log("removed " + lnk); }
        }
    }

    // ---------- helpers ----------

    static Dictionary<string, string> ParseArgs(string[] args)
    {
        var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--")) continue;
            string key = args[i].Substring(2);
            string val = (i + 1 < args.Length && !args[i + 1].StartsWith("--")) ? args[++i] : "true";
            d[key] = val;
        }
        return d;
    }

    static string Get(Dictionary<string, string> d, string key, string fallback)
    {
        string v;
        return d.TryGetValue(key, out v) && v != "true" ? v : fallback;
    }

    static string Quote(string s) { return "\"" + s.Replace("\"", "") + "\""; }

    static string LastLines(string text, int n)
    {
        var lines = new List<string>();
        foreach (var l in text.Split('\n')) if (l.Trim().Length > 0) lines.Add(l.TrimEnd());
        int skip = Math.Max(0, lines.Count - n);
        return string.Join("\n", lines.GetRange(skip, lines.Count - skip).ToArray());
    }

    static void Log(string line)
    {
        try
        {
            // Never write the sign-in token to the log.
            line = Regex.Replace(line, @"token=\S+", "token=<hidden>");
            File.AppendAllText(LogPath, DateTime.Now.ToString("s") + " " + line + Environment.NewLine);
        }
        catch { }
    }
}
