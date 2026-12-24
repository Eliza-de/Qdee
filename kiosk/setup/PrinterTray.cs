// Qdee-Printer.exe: the ticket printer station that lives in the notification area (the ^ arrow at the bottom right of Windows).
// It opens the printer's page in a hidden Chrome / Edge window (that window does the printing, with no print dialog, to the Windows printer QUEUE) and shows only a
// small icon: its tooltip says what the station is doing, and a pop-up says which queue is being printed. No PowerShell is used anywhere: this is a .NET program.
// Built by build-setup.ps1 with the C# compiler that comes with Windows (C# 5).
//   Qdee-Printer.exe "http://192.168.1.10:3000/printer/printer1" [-WinPrinter QUEUE]
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.IO;
using System.Management;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

// The version of the printer program: shown in the file's properties, in the tray menu and on the printers page of the server.
// Raise it with every build that is handed out (year.month.day.n).
[assembly: AssemblyTitle("Qdee Printer")]
[assembly: AssemblyProduct("Qdee")]
[assembly: AssemblyVersion("2026.12.15.1")]
[assembly: AssemblyFileVersion("2026.12.15.1")]

static class Native
{
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetDefaultPrinter(string name);

    // the top-level windows (visible or not) of these processes that have a title: { handle, title }
    public static List<KeyValuePair<long, string>> WindowsOf(HashSet<uint> pids)
    {
        var o = new List<KeyValuePair<long, string>>();
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            uint p; GetWindowThreadProcessId(h, out p);
            if (pids.Contains(p) && GetWindow(h, 4) == IntPtr.Zero && GetWindowTextLength(h) > 0)
            {
                var s = new StringBuilder(512); GetWindowText(h, s, 512);
                o.Add(new KeyValuePair<long, string>(h.ToInt64(), s.ToString()));
            }
            return true;
        }, IntPtr.Zero);
        return o;
    }
}

// The Windows print queue asked straight from the spooler (winspool): it answers in a few milliseconds. The same questions through WMI (Win32_Printer /
// Win32_PrintJob) take 0.3 - 3 s each on a PC with network printers, and the page asks several times for every slip.
static class Spooler
{
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr def);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetPrinter(IntPtr h, int level, IntPtr buf, int size, out int needed);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool EnumJobs(IntPtr h, int first, int count, int level, IntPtr buf, int size, out int needed, out int returned);
    [StructLayout(LayoutKind.Sequential)]
    struct JOB_INFO_1 { public uint JobId; public IntPtr pPrinterName, pMachineName, pUserName, pDocument, pDatatype, pStatus; public uint Status, Priority, Position, TotalPages, PagesPrinted; public ushort y, mo, dw, d, h, mi, s, ms; }

    // false = the spooler could not be asked (the caller falls back to WMI). status = PRINTER_STATUS_* bits, attrs = PRINTER_ATTRIBUTE_* bits,
    // jobs = what is still waiting or printing (a job kept after it was printed is not counted), badSt = the jobs that are stuck
    public static bool Read(string printer, out uint status, out uint attrs, out int jobs, List<string> badSt)
    {
        status = 0; attrs = 0; jobs = 0;
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero)) return false;
        try
        {
            int need, got;
            GetPrinter(h, 2, IntPtr.Zero, 0, out need);
            if (need <= 0) return false;
            IntPtr buf = Marshal.AllocHGlobal(need);
            try
            {
                if (!GetPrinter(h, 2, buf, need, out need)) return false;
                int o = 13 * IntPtr.Size; // PRINTER_INFO_2: 13 pointers, then Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, cJobs
                attrs = (uint)Marshal.ReadInt32(buf, o);
                status = (uint)Marshal.ReadInt32(buf, o + 20);
            }
            finally { Marshal.FreeHGlobal(buf); }

            EnumJobs(h, 0, 200, 1, IntPtr.Zero, 0, out need, out got);
            if (need <= 0) return true; // nothing in the queue
            buf = Marshal.AllocHGlobal(need);
            try
            {
                if (!EnumJobs(h, 0, 200, 1, buf, need, out need, out got)) return true; // the queue changed between the two calls: the next look sees it
                int size = Marshal.SizeOf(typeof(JOB_INFO_1));
                for (int i = 0; i < got; i++)
                {
                    var j = (JOB_INFO_1)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + (long)i * size), typeof(JOB_INFO_1));
                    if ((j.Status & 0x180) != 0) continue; // PRINTED / DELETED: it is on paper ("keep printed documents" leaves it in the list)
                    jobs++;
                    var b = new List<string>();
                    if ((j.Status & 0x02) != 0) b.Add("Error");
                    if ((j.Status & 0x20) != 0) b.Add("Offline");
                    if ((j.Status & 0x40) != 0) b.Add("PaperOut");
                    if ((j.Status & 0x200) != 0) b.Add("Blocked");
                    if ((j.Status & 0x400) != 0) b.Add("UserIntervention");
                    if (b.Count > 0) badSt.Add(string.Join("+", b.ToArray()));
                }
            }
            finally { Marshal.FreeHGlobal(buf); }
            return true;
        }
        catch { return false; }
        finally { ClosePrinter(h); }
    }
}

// a shortcut (.lnk) through the Windows scripting host COM object (not PowerShell)
static class Lnk
{
    public static string ArgumentsOf(string path)
    {
        object sh = null, sc = null;
        try
        {
            sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            sc = sh.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { path });
            return Convert.ToString(sc.GetType().InvokeMember("Arguments", BindingFlags.GetProperty, null, sc, null));
        }
        catch { return null; }
    }
    public static void SetArguments(string path, string args)
    {
        object sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        object sc = sh.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { path });
        sc.GetType().InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
        sc.GetType().InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
    }
}

static class Program
{
    static string url = "";
    static string winPrinter = "QUEUE";
    // The guide slip (when the printer is set to have its own guide printer on the server): a Windows printer of this PC named GUIDE, taken care of by a second hidden
    // browser (its own profile, ?role=guide) that prints the guide slips only. It starts only when a printer of that name is there.
    static string guidePrinter = "GUIDE";
    static string guideDir;
    static int guideGone = 0, guideRelaunches = 0, guideTick = 0;
    static bool guideHidden = false;
    static string chrome;
    static string profileDir;
    static string sep;
    static readonly string logFile = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Path.GetTempPath(), @"MediQ-Printer\tray.log");
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    static NotifyIcon tray;
    static Icon iconOk, iconBad, iconBusy;
    static System.Windows.Forms.Timer timer;
    static ToolStripMenuItem miShow, miExit;
    static HttpListener listener;
    static Mutex mutex;

    static bool hidden = false;
    static string last = "";
    static int gone = 0, relaunches = 0, spoolTick = 0, updTick = 800; // updTick: about 40 s after the start the first look at the server, then every ~10 min (700 ms per tick)
    static DateTime lastRelaunch = DateTime.Now;
    static string blocked = "";
    static volatile bool pendingExit = false;
    static volatile string pendingSwitch = "";
    // the same number as the assembly version above; the marker lets the server read it from the file (QDEE-PRINTER-VERSION:...)
    const string Version = "2026.12.15.1";
    static readonly string VersionMarker = "QDEE-PRINTER-VERSION:" + Version;
    static string selfHash = ""; // the hash of this program's file: the server compares it with the file it hands out (up to date or not)
    static bool forceDefault = false; // -SetDefault
    static volatile bool byName = false; // the station's browser prints to QUEUE by name: the Windows default printer is not touched
    static DateTime defCheck = DateTime.MinValue;
    static bool defOk = true;
    static int byNameTick = 0, byNameTries = 0; // the station started without QUEUE (Windows not ready yet after a restart): it tries again to print to QUEUE by name
    // the printer that was the Windows default before this program made QUEUE the default: given back once the station prints to QUEUE by name
    static string PrevDefaultFile { get { return Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "MediQ-Printer-prev-default.txt"); } }

    static void Log(string msg)
    {
        try { Directory.CreateDirectory(Path.GetDirectoryName(logFile)); File.AppendAllText(logFile, DateTime.Now.ToString("s") + " " + msg + "\r\n", Encoding.UTF8); } catch { }
    }
    static string Trunc(string s, int n) { return s.Length <= n ? s : s.Substring(0, n); }
    static string Q(string a) { return a.IndexOf(' ') >= 0 ? "\"" + a + "\"" : a; }
    static string ProfileOf(string u) { return Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "MediQ-Printer-" + Regex.Replace(u, @"[:/\\?&=]", "_")); }
    // not a name that contains the station profile's name (the station's own browsers are found by that)
    static bool HasGuideOnly() { return guidePrinter != "" && InstalledName(winPrinter) == null && InstalledName(guidePrinter) != null; }
    static bool GuideIsOwn() { return guidePrinter != "" && !string.Equals(guidePrinter, winPrinter, StringComparison.OrdinalIgnoreCase); } // GUIDE is the station's printer itself when it is the only one
    static string GuideProfileOf(string u) { return Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "MediQ-PrinterG-" + Regex.Replace(u, @"[:/\\?&=]", "_")); }
    static string ServerOf(string u) { return Regex.Replace(u, "/printer/.*$", ""); }
    static string PrinterOf(string u) { string[] p = Regex.Split(u, "/printer/"); return p.Length > 1 ? Regex.Replace(p[1], "[?#].*$", "") : ""; }
    static string Esc(string s) { return s.Replace("\\", "\\\\").Replace("'", "\\'"); }

    [STAThread]
    static int Main(string[] args)
    {
        string afterPid = null;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a.Equals("-WinPrinter", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) winPrinter = args[++i];
            else if (a.Equals("-GuidePrinter", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) guidePrinter = args[++i];
            else if (a.Equals("-SetDefault", StringComparison.OrdinalIgnoreCase)) forceDefault = true; // the older way: QUEUE is made the Windows default printer
            else if (a.Equals("-Url", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) url = args[++i];
            else if (a.Equals("-After", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) afterPid = args[++i];
            else if (url == "" && !a.StartsWith("-")) url = a;
        }
        if (url == "") { MessageBox.Show("Qdee-Printer.exe <ที่อยู่หน้าเครื่องพิมพ์ เช่น http://192.168.1.10:3000/printer/printer1> [-WinPrinter QUEUE]", "Qdee"); return 1; }
        if (!url.StartsWith("http", StringComparison.OrdinalIgnoreCase)) { MessageBox.Show("ที่อยู่ต้องขึ้นต้นด้วย http", "Qdee"); return 1; }
        Application.EnableVisualStyles();
        Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Log("error: " + e.Exception.Message); };

        // started by a program that is updating itself: wait until that one is gone (its single-instance lock goes with it)
        int ap;
        if (afterPid != null && int.TryParse(afterPid, out ap)) { try { Process.GetProcessById(ap).WaitForExit(20000); } catch { } }
        try { File.Delete(Application.ExecutablePath + ".old"); File.Delete(Application.ExecutablePath + ".new"); } catch { } // what an update left behind

        // one station per page address
        bool owned;
        mutex = new Mutex(false, @"Local\MediQPrinterTray-" + Regex.Replace(url, "[^A-Za-z0-9]", "_"), out owned);
        try { if (!mutex.WaitOne(0)) return 0; } catch (AbandonedMutexException) { }

        string[] browsers = {
            Environment.GetEnvironmentVariable("ProgramFiles") + @"\Google\Chrome\Application\chrome.exe",
            Environment.GetEnvironmentVariable("ProgramFiles(x86)") + @"\Google\Chrome\Application\chrome.exe",
            Environment.GetEnvironmentVariable("LOCALAPPDATA") + @"\Google\Chrome\Application\chrome.exe",
            Environment.GetEnvironmentVariable("ProgramFiles(x86)") + @"\Microsoft\Edge\Application\msedge.exe",
            Environment.GetEnvironmentVariable("ProgramFiles") + @"\Microsoft\Edge\Application\msedge.exe" };
        foreach (string b in browsers) { if (File.Exists(b)) { chrome = b; break; } }
        if (chrome == null) { MessageBox.Show("ไม่พบ Chrome หรือ Edge ในเครื่องนี้", "Qdee"); return 1; }

        profileDir = ProfileOf(url); guideDir = GuideProfileOf(url);
        sep = url.Contains("?") ? "&" : "?";
        try { selfHash = HashOf(File.ReadAllBytes(Application.ExecutablePath)).Substring(0, 16); } catch { }
        Log(VersionMarker + " start, printer " + winPrinter);
        // Right after Windows starts, the print spooler / a USB printer may not be listed yet. Deciding then made the station fall back to "QUEUE is the
        // Windows default printer" until it was closed, so A4 documents of this PC went to the queue printer after every restart. Up to 60 s of waiting.
        if (!forceDefault && InstalledName() == null && !HasGuideOnly())
        {
            int waited = 0;
            while (waited < 60 && InstalledName() == null && !HasGuideOnly()) { Thread.Sleep(2000); waited += 2; }
            Log("waited " + waited + " s for printer " + winPrinter + ": " + (InstalledName() != null ? "found" : "not found yet"));
        }
        // a PC with a single printer named GUIDE (no QUEUE): that one prints everything (the queue slip and the guide slip), so there is no second browser
        if (HasGuideOnly()) { Log("no printer " + winPrinter + " here, " + guidePrinter + " prints everything"); winPrinter = guidePrinter; }
        StartStation();
        StartGuide();
        if (byName) RestoreDefault();
        // The station's browser is told to print to QUEUE by its name (its own print settings, see SetNoHeaderFooter), so the Windows default printer is left
        // to the other programs of this PC. Only when that could not be set (or with -SetDefault) QUEUE is made the default, as before: Windows' own
        // "Let Windows manage my default printer" moves the default to the last printer used, so it is switched off for this user then.
        if (!byName)
        {
            try { Registry.SetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows NT\CurrentVersion\Windows", "LegacyDefaultPrinterMode", 1, RegistryValueKind.DWord); } catch { }
            EnsureDefault();
        }
        Log("printer " + winPrinter + ": " + (byName ? "by name (the Windows default printer is not changed)" : "as the Windows default printer"));

        iconOk = NewIcon(Color.LimeGreen); iconBad = NewIcon(Color.Red); iconBusy = NewIcon(Color.Orange);
        tray = new NotifyIcon();
        tray.Icon = iconBad; tray.Text = "Qdee เครื่องพิมพ์ - กำลังเริ่ม"; tray.Visible = true;
        var menu = new ContextMenuStrip();
        var miVer = (ToolStripMenuItem)menu.Items.Add("Qdee Printer เวอร์ชัน " + Version); miVer.Enabled = false;
        menu.Items.Add("-");
        miShow = (ToolStripMenuItem)menu.Items.Add("เปิดหน้าต่างควบคุม (เลือกกลุ่ม / พิมพ์เอง)");
        menu.Items.Add("-");
        miExit = (ToolStripMenuItem)menu.Items.Add("ออกจากโปรแกรมพิมพ์");
        tray.ContextMenuStrip = menu;
        miShow.Click += delegate { ShowPanel(); };
        miExit.Click += delegate { DoExit(); };
        tray.DoubleClick += delegate { ShowPanel(); };

        // ---- which printer this PC is: the control window asks this program (on 127.0.0.1 only) to switch ----
        for (int port = 47631; port <= 47634; port++)
        {
            try { var l = new HttpListener(); l.Prefixes.Add("http://127.0.0.1:" + port + "/"); l.Start(); listener = l; break; } catch { }
        }
        if (listener != null) { try { listener.BeginGetContext(OnContext, null); } catch { } }

        timer = new System.Windows.Forms.Timer();
        timer.Interval = 700;
        timer.Tick += delegate { Tick(); };
        timer.Start();
        Application.Run();
        tray.Dispose();
        return 0;
    }

    // ---------------------------------------------------------------- the browser that prints
    static List<KeyValuePair<uint, string>> BrowserProcs()
    {
        var r = new List<KeyValuePair<uint, string>>();
        try
        {
            using (var s = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='chrome.exe' OR Name='msedge.exe'"))
                foreach (ManagementObject o in s.Get())
                {
                    string c = o["CommandLine"] as string;
                    if (c != null) r.Add(new KeyValuePair<uint, string>(Convert.ToUInt32(o["ProcessId"]), c));
                }
        }
        catch { }
        return r;
    }
    static bool BrowserRunsProfile(string dir)
    {
        foreach (var p in BrowserProcs()) if (p.Value.Contains(dir)) return true;
        return false;
    }
    static HashSet<uint> StationPids()
    {
        var set = new HashSet<uint>();
        foreach (var p in BrowserProcs()) if (p.Value.Contains(profileDir) && !p.Value.Contains(profileDir + "-panel")) set.Add(p.Key);
        return set;
    }
    static KeyValuePair<long, string>? StationWindow()
    {
        var pids = StationPids();
        if (pids.Count == 0) return null;
        foreach (var w in Native.WindowsOf(pids))
            if (Regex.IsMatch(w.Value, "·|เครื่องพิมพ์|Qdee") && !w.Value.StartsWith("ควบคุม")) return w; // not the control window
        return null;
    }
    static void KillPids(IEnumerable<uint> pids)
    {
        foreach (uint p in pids) { try { Process.GetProcessById((int)p).Kill(); } catch { } }
    }

    // no header and footer (date, page title, address) on the slip: the browser's own print settings of this station's profile say so
    static void SetNoHeaderFooter(string dir) { SetNoHeaderFooter(dir, winPrinter); }
    static void SetNoHeaderFooter(string dir, string pname)
    {
        try
        {
            string pref = Path.Combine(Path.Combine(dir, "Default"), "Preferences");
            Directory.CreateDirectory(Path.GetDirectoryName(pref));
            var o = new Dictionary<string, object>();
            if (File.Exists(pref)) { try { o = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(pref, Encoding.UTF8)) ?? o; } catch { o = new Dictionary<string, object>(); } }
            var printing = Sub(o, "printing");
            printing["print_header_footer"] = false;
            Sub(o, "translate")["enabled"] = false; // no "translate this page?" bubble
            // the print settings the browser remembers (it keeps them as JSON text inside the preferences file)
            var sticky = Sub(printing, "print_preview_sticky_settings");
            Dictionary<string, object> app = null;
            string st = sticky.ContainsKey("appState") ? sticky["appState"] as string : null;
            if (!string.IsNullOrEmpty(st)) { try { app = json.Deserialize<Dictionary<string, object>>(st); } catch { app = null; } }
            if (app == null) { app = new Dictionary<string, object>(); app["version"] = 2; }
            app["isHeaderFooterEnabled"] = false;
            // The printer the browser prints to: with --kiosk-printing it takes the first of the printers it "used lately", and only when there is none the
            // Windows default one. QUEUE is written there as the only one, so the slip goes to QUEUE whatever the default printer of this PC is.
            string name = InstalledName(pname);
            if (name != null)
            {
                Dictionary<string, object> mine = null;
                var old = app.ContainsKey("recentDestinations") ? app["recentDestinations"] as IEnumerable : null;
                if (old != null) foreach (object x in old) { var xd = x as Dictionary<string, object>; if (xd != null && xd.ContainsKey("id") && string.Equals(Convert.ToString(xd["id"]), name, StringComparison.OrdinalIgnoreCase)) mine = xd; } // what the browser knows of it already (paper sizes...) is kept
                if (mine == null) { mine = new Dictionary<string, object>(); mine["id"] = name; mine["origin"] = "local"; mine["account"] = ""; mine["displayName"] = name; mine["extensionId"] = ""; mine["extensionName"] = ""; mine["icon"] = ""; }
                app["recentDestinations"] = new object[] { mine };
            }
            sticky["appState"] = json.Serialize(app);
            File.WriteAllText(pref, json.Serialize(o), new UTF8Encoding(false));
        }
        catch (Exception e) { Log("preferences: " + e.Message); }
    }
    // QUEUE's name exactly as Windows has it (the browser knows a printer by that), null when it is not on this PC
    static string InstalledName() { return InstalledName(winPrinter); }
    static string InstalledName(string pname)
    {
        try { foreach (string p in PrinterSettings.InstalledPrinters) if (string.Equals(p, pname, StringComparison.OrdinalIgnoreCase)) return p; } catch { }
        return null;
    }
    // do the print settings of this browser profile name QUEUE as the printer to print to?
    static bool PrefTargets(string dir) { return PrefTargets(dir, winPrinter); }
    static bool PrefTargets(string dir, string pname)
    {
        try
        {
            string name = InstalledName(pname);
            string pref = Path.Combine(Path.Combine(dir, "Default"), "Preferences");
            if (name == null || !File.Exists(pref)) return false;
            var o = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(pref, Encoding.UTF8));
            var printing = o != null && o.ContainsKey("printing") ? o["printing"] as Dictionary<string, object> : null;
            var sticky = printing != null && printing.ContainsKey("print_preview_sticky_settings") ? printing["print_preview_sticky_settings"] as Dictionary<string, object> : null;
            string st = sticky != null && sticky.ContainsKey("appState") ? sticky["appState"] as string : null;
            if (string.IsNullOrEmpty(st)) return false;
            var app = json.Deserialize<Dictionary<string, object>>(st);
            var list = app != null && app.ContainsKey("recentDestinations") ? app["recentDestinations"] as IEnumerable : null;
            if (list == null) return false;
            foreach (object x in list) { var xd = x as Dictionary<string, object>; return xd != null && xd.ContainsKey("id") && string.Equals(Convert.ToString(xd["id"]), name, StringComparison.OrdinalIgnoreCase); } // the first one is the one printed to
            return false;
        }
        catch { return false; }
    }
    static Dictionary<string, object> Sub(Dictionary<string, object> d, string key)
    {
        Dictionary<string, object> s = d.ContainsKey(key) ? d[key] as Dictionary<string, object> : null;
        if (s == null) { s = new Dictionary<string, object>(); d[key] = s; }
        return s;
    }

    static void LaunchBrowser(string pageUrl, string dir) { LaunchBrowser(pageUrl, dir, winPrinter, ""); }
    static void LaunchBrowser(string pageUrl, string dir, string pname, string role)
    {
        if (!BrowserRunsProfile(dir)) SetNoHeaderFooter(dir, pname); // only while this station's browser is not running (it rewrites the file when it closes)
        string[] a = { "--app=" + pageUrl + (pageUrl.Contains("?") ? "&" : "?") + "mini=1" + (role != "" ? "&role=" + role : "") + "&tv=" + Version + "&th=" + selfHash, "--window-size=300,100", "--window-position=-2400,-2400", "--user-data-dir=" + dir, "--kiosk-printing",
            "--no-first-run", "--noerrdialogs", "--disable-infobars", "--disable-session-crashed-bubble", "--disable-features=Translate",
            "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows" };
        var q = new List<string>(); foreach (string x in a) q.Add(Q(x));
        try { Process.Start(new ProcessStartInfo(chrome, string.Join(" ", q.ToArray())) { UseShellExecute = false }); } catch (Exception e) { Log("browser: " + e.Message); }
    }
    // The browser that prints (hidden, in the corner): started again when it is gone, so a closed or crashed browser does not leave the station off-line
    static void StartStation()
    {
        // a station browser that is already running with print settings that do not name QUEUE (started by an older version of this program) is closed first:
        // the settings can only be written while it is not running
        if (!forceDefault && BrowserRunsProfile(profileDir) && !PrefTargets(profileDir)) { KillPids(StationPids()); Thread.Sleep(1200); }
        LaunchBrowser(url, profileDir);
        byName = !forceDefault && PrefTargets(profileDir);
        last = ""; hidden = false; gone = 0;
    }

    // ---- the second browser: the guide slips, to the Windows printer GUIDE (only when the PC has one)
    static HashSet<uint> GuidePids()
    {
        var set = new HashSet<uint>();
        foreach (var p in BrowserProcs()) if (p.Value.Contains(guideDir)) set.Add(p.Key);
        return set;
    }
    static void StartGuide()
    {
        if (!GuideIsOwn() || InstalledName(guidePrinter) == null) return;
        if (BrowserRunsProfile(guideDir) && !PrefTargets(guideDir, guidePrinter)) { KillPids(GuidePids()); Thread.Sleep(1200); } // its print settings can be written only while it is closed
        LaunchBrowser(url, guideDir, guidePrinter, "guide");
        guideHidden = false; guideGone = 0;
        Log("guide browser started, printer " + guidePrinter);
    }
    // looked at every ~5 s: the guide browser is started (the PC got a printer named GUIDE) or started again (closed / crashed), and its window is put out of sight
    static void GuideWatch()
    {
        if (!GuideIsOwn() || InstalledName(guidePrinter) == null) return;
        var pids = GuidePids();
        if (pids.Count == 0)
        {
            guideGone++;
            int limit = guideRelaunches < 5 ? 2 : 24;
            if (guideGone > limit) { StartGuide(); guideRelaunches++; }
            return;
        }
        guideGone = 0;
        if (!guideHidden)
        {
            foreach (var w in Native.WindowsOf(pids))
                if (Regex.IsMatch(w.Value, "·|เครื่องพิมพ์|Qdee") && !w.Value.StartsWith("ควบคุม")) { Native.ShowWindow((IntPtr)w.Key, 0); guideHidden = true; }
        }
    }

    // the control window: the same page with ?panel=1 in a normal window (it only shows and sets; the hidden station window keeps doing the printing)
    static void ShowPanel()
    {
        string panelProfile = profileDir + "-panel"; // a browser of its own (its own profile): closing it must not close the one that prints
        string pageUrl = url;
        string sp = sep;
        var t = new Thread(delegate()
        {
            try
            {
                if (!BrowserRunsProfile(panelProfile)) SetNoHeaderFooter(panelProfile);
                string[] c = { "--app=" + pageUrl + sp + "panel=1", "--window-size=520,740", "--user-data-dir=" + panelProfile, "--no-first-run", "--disable-features=Translate" };
                var q = new List<string>(); foreach (string x in c) q.Add(Q(x));
                Process.Start(new ProcessStartInfo(chrome, string.Join(" ", q.ToArray())) { UseShellExecute = false });
                for (int i = 0; i < 20; i++)
                {
                    Thread.Sleep(400);
                    var set = new HashSet<uint>();
                    foreach (var p in BrowserProcs()) if (p.Value.Contains(panelProfile)) set.Add(p.Key);
                    if (set.Count == 0) continue;
                    foreach (var w in Native.WindowsOf(set))
                    {
                        if (!w.Value.StartsWith("ควบคุม")) continue;
                        Rectangle a = Screen.PrimaryScreen.WorkingArea;
                        Native.SetWindowPos((IntPtr)w.Key, IntPtr.Zero, Math.Max(0, a.Left + (a.Width - 520) / 2), Math.Max(0, a.Top + (a.Height - 740) / 2), 520, Math.Min(740, a.Height), 0x0040);
                        Native.SetForegroundWindow((IntPtr)w.Key);
                        return;
                    }
                }
            }
            catch (Exception e) { Log("panel: " + e.Message); }
        });
        t.IsBackground = true; t.Start();
    }

    static void DoExit()
    {
        try { timer.Stop(); } catch { }
        try { KillPids(StationPids()); } catch { }
        try { KillPids(GuidePids()); } catch { }
        try
        {
            var pp = new List<uint>();
            foreach (var p in BrowserProcs()) if (p.Value.Contains(profileDir + "-panel")) pp.Add(p.Key);
            KillPids(pp);
        }
        catch { }
        try { if (listener != null) listener.Close(); } catch { }
        try { tray.Visible = false; } catch { }
        Application.Exit();
    }

    // ---------------------------------------------------------------- the Windows printer
    // QUEUE is made the default again whenever it is not (another program or Windows can move it), so a slip never goes to the office printer.
    // false = QUEUE is not on this PC, or it cannot be made the default: nothing is printed then.
    static bool EnsureDefault()
    {
        if (byName) return true; // the browser prints to QUEUE by name: whichever printer is the Windows default is none of this program's business
        if ((DateTime.Now - defCheck).TotalSeconds < 2) return defOk;
        defCheck = DateTime.Now;
        try
        {
            if (!PrinterExists()) { defOk = false; return false; }
            // the names are compared whatever the case ("Queue" and "QUEUE" are the same printer to Windows)
            if (!IsDefault())
            {
                RememberDefault();
                Native.SetDefaultPrinter(winPrinter);
                Thread.Sleep(150);
            }
            defOk = IsDefault();
        }
        catch { defOk = true; } // Windows cannot be asked: do not stop the printing for that
        return defOk;
    }
    static void RememberDefault()
    {
        try
        {
            string before = new PrinterSettings().PrinterName;
            if (!File.Exists(PrevDefaultFile) && !string.IsNullOrEmpty(before) && !string.Equals(before, winPrinter, StringComparison.OrdinalIgnoreCase))
                File.WriteAllText(PrevDefaultFile, before, new UTF8Encoding(false));
        }
        catch { }
    }
    // the station prints to QUEUE by name now: the printer that was the default before this program took it over is the default again
    static void RestoreDefault()
    {
        try
        {
            if (!File.Exists(PrevDefaultFile)) return;
            string prev = File.ReadAllText(PrevDefaultFile, Encoding.UTF8).Trim();
            bool there = false;
            foreach (string x in PrinterSettings.InstalledPrinters) if (string.Equals(x, prev, StringComparison.OrdinalIgnoreCase)) there = true;
            if (there && IsDefault()) { Native.SetDefaultPrinter(prev); Log("default printer given back: " + prev); }
            File.Delete(PrevDefaultFile);
        }
        catch (Exception e) { Log("default printer: " + e.Message); }
    }
    static bool IsDefault() { return string.Equals(new PrinterSettings().PrinterName, winPrinter, StringComparison.OrdinalIgnoreCase); } // a PrinterSettings with no name is the default printer
    static bool PrinterExists() { return PrinterExists(winPrinter); }
    static bool PrinterExists(string wp)
    {
        foreach (string p in PrinterSettings.InstalledPrinters) if (string.Equals(p, wp, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }
    // The Windows printer: its state and what is still in its queue. blocked = it cannot print now (off / out of paper / door open / paused / not there / not the default)
    static Dictionary<string, object> GetSpool() { return GetSpool(winPrinter); }
    static Dictionary<string, object> GetSpool(string wp)
    {
        string st = "Missing";
        int jobs = 0, bad = 0;
        var badSt = new List<string>();
        bool exists = false;
        try { exists = PrinterExists(wp); } catch { }
        if (exists)
        {
            st = "Normal";
            uint pst, pat; int pj;
            bool fast = false;
            try { fast = Spooler.Read(wp, out pst, out pat, out pj, badSt); } catch { pst = 0; pat = 0; pj = 0; }
            if (fast)
            {
                jobs = pj; bad = badSt.Count;
                if ((pat & 0x400) != 0 || (pst & 0x80) != 0) st = "Offline"; // "Use Printer Offline" and a USB printer that was switched off
                else if ((pst & 0x10) != 0) st = "PaperOut";
                else if ((pst & 0x08) != 0) st = "PaperJam";
                else if ((pst & 0x400000) != 0) st = "DoorOpen";
                else if ((pst & 0x01) != 0) st = "Paused";
                else if ((pst & 0x02) != 0) st = "Error";
                else if ((pst & 0x1000) != 0) st = "NotAvailable";
            }
            else { badSt.Clear(); } // the spooler did not answer: the same through WMI (slower)
            if (!fast) try
            {
                using (var s = new ManagementObjectSearcher("SELECT * FROM Win32_Printer WHERE Name='" + Esc(wp) + "'"))
                    foreach (ManagementObject o in s.Get())
                    {
                        uint state = o["PrinterState"] != null ? Convert.ToUInt32(o["PrinterState"]) : 0;
                        uint status = o["PrinterStatus"] != null ? Convert.ToUInt32(o["PrinterStatus"]) : 0;
                        uint err = o["DetectedErrorState"] != null ? Convert.ToUInt32(o["DetectedErrorState"]) : 0;
                        bool work = o["WorkOffline"] != null && Convert.ToBoolean(o["WorkOffline"]); // "Use Printer Offline" and a USB printer that was switched off
                        if (work || (state & 0x80) != 0 || status == 7 || err == 9) st = "Offline";
                        else if ((state & 0x10) != 0 || err == 4) st = "PaperOut";
                        else if ((state & 0x08) != 0 || err == 8) st = "PaperJam";
                        else if ((state & 0x400000) != 0 || err == 7) st = "DoorOpen";
                        else if ((state & 0x01) != 0) st = "Paused";
                        else if ((state & 0x02) != 0) st = "Error";
                        else if ((state & 0x1000) != 0) st = "NotAvailable";
                    }
            }
            catch { }
            if (!fast) try
            {
                using (var s = new ManagementObjectSearcher("SELECT Name, JobStatus, Status FROM Win32_PrintJob"))
                    foreach (ManagementObject o in s.Get())
                    {
                        string n = o["Name"] as string;
                        if (n == null || !n.StartsWith(wp + ",", StringComparison.OrdinalIgnoreCase)) continue;
                        jobs++;
                        string js = (o["JobStatus"] as string) ?? "";
                        if (Regex.IsMatch(js, "Error|Offline|Paper|Blocked|Intervention", RegexOptions.IgnoreCase)) { bad++; badSt.Add(js); }
                    }
            }
            catch { }
            if (st != "Offline" && wp == winPrinter && !EnsureDefault()) st = "NotDefault"; // the browser prints to the default printer: it must be QUEUE or the slip goes elsewhere
        }
        var d = new Dictionary<string, object>();
        d["printer"] = wp; d["status"] = st; d["jobs"] = jobs; d["bad"] = bad; d["badStatus"] = string.Join(",", badSt.ToArray());
        d["blocked"] = Regex.IsMatch(st, "Offline|Error|PaperOut|PaperJam|Paused|DoorOpen|NotAvailable|Missing|NotDefault");
        return d;
    }

    // ---------------------------------------------------------------- the icon
    static Icon NewIcon(Color dot)
    {
        int size = 32; float u = size / 64f;
        using (var bmp = new Bitmap(size, size))
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float r = 14 * u;
            using (var path = new GraphicsPath())
            {
                path.AddArc(0, 0, 2 * r, 2 * r, 180, 90); path.AddArc(size - 2 * r, 0, 2 * r, 2 * r, 270, 90);
                path.AddArc(size - 2 * r, size - 2 * r, 2 * r, 2 * r, 0, 90); path.AddArc(0, size - 2 * r, 2 * r, 2 * r, 90, 90); path.CloseFigure();
                using (var grad = new LinearGradientBrush(new PointF(0, 0), new PointF(size, size), Color.FromArgb(34, 211, 238), Color.FromArgb(99, 102, 241))) g.FillPath(grad, path);
            }
            g.FillRectangle(Brushes.White, 12 * u, 18 * u, 40 * u, 28 * u);
            using (var b1 = new SolidBrush(Color.FromArgb(99, 102, 241))) g.FillRectangle(b1, 18 * u, 23 * u, 28 * u, 4 * u);
            using (var b2 = new SolidBrush(Color.FromArgb(15, 23, 42))) g.FillRectangle(b2, 18 * u, 31 * u, 20 * u, 9 * u);
            g.FillEllipse(Brushes.White, 40 * u, 40 * u, 22 * u, 22 * u);
            using (var b3 = new SolidBrush(dot)) g.FillEllipse(b3, 43 * u, 43 * u, 16 * u, 16 * u);
            return Icon.FromHandle(bmp.GetHicon());
        }
    }

    // ---------------------------------------------------------------- the local agent (the control window talks to it)
    static void OnContext(IAsyncResult ar)
    {
        HttpListenerContext ctx = null;
        try { ctx = listener.EndGetContext(ar); } catch { return; } // the listener was closed
        try { Handle(ctx); } catch (Exception e) { Log("agent: " + e.Message); }
        try { listener.BeginGetContext(OnContext, null); } catch { }
    }
    static string HttpGet(string u, int ms)
    {
        var rq = (HttpWebRequest)WebRequest.Create(u);
        rq.Timeout = ms; rq.ReadWriteTimeout = ms;
        using (var rs = rq.GetResponse()) using (var sr = new StreamReader(rs.GetResponseStream(), Encoding.UTF8)) return sr.ReadToEnd();
    }
    static void Handle(HttpListenerContext ctx)
    {
        var req = ctx.Request; var res = ctx.Response;
        res.Headers.Add("Access-Control-Allow-Origin", "*"); res.Headers.Add("Access-Control-Allow-Headers", "content-type");
        res.Headers.Add("Access-Control-Allow-Methods", "GET,POST,OPTIONS"); res.Headers.Add("Access-Control-Allow-Private-Network", "true");
        int code = 200; object body = new Dictionary<string, object>();
        try
        {
            string path = req.Url.AbsolutePath;
            if (req.HttpMethod == "OPTIONS") code = 204;
            else if (path == "/info") { var d = new Dictionary<string, object>(); d["agent"] = "mediq-printer"; d["printer"] = PrinterOf(url); d["url"] = url; body = d; }
            else if (path == "/spool") body = (req.QueryString["printer"] == "guide" && guidePrinter != "") ? GetSpool(guidePrinter) : GetSpool(); // the page waits for it to empty after each slip
            else if (path == "/exit" && req.HttpMethod == "POST") { pendingExit = true; var d = new Dictionary<string, object>(); d["ok"] = true; body = d; } // the control window's "quit" button
            else if (path == "/switch" && req.HttpMethod == "POST")
            {
                string raw; using (var sr = new StreamReader(req.InputStream, Encoding.UTF8)) raw = sr.ReadToEnd();
                var inp = json.Deserialize<Dictionary<string, object>>(raw);
                string to = inp != null && inp.ContainsKey("printer") ? Convert.ToString(inp["printer"]) : "";
                if (!Regex.IsMatch(to, "^[a-z0-9-]{1,20}$")) throw new Exception("รหัสเครื่องพิมพ์ไม่ถูกต้อง");
                TestSwitch(to);
                if (to != PrinterOf(url)) pendingSwitch = to;
                var d = new Dictionary<string, object>(); d["ok"] = true; body = d;
            }
            else { code = 404; var d = new Dictionary<string, object>(); d["error"] = "not found"; body = d; }
        }
        catch (Exception e) { code = 409; var d = new Dictionary<string, object>(); d["error"] = e.Message; body = d; }
        res.StatusCode = code;
        if (code != 204)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(body));
            res.ContentType = "application/json; charset=utf-8";
            res.OutputStream.Write(bytes, 0, bytes.Length);
        }
        res.Close();
    }
    static void TestSwitch(string to) // throws a message the window shows when this PC may not switch
    {
        string server = ServerOf(url);
        object st;
        try { st = json.DeserializeObject(HttpGet(server + "/api/printers/" + PrinterOf(url) + "/station", 6000)); } catch { throw new Exception("ติดต่อเซิร์ฟเวอร์ไม่ได้"); }
        var sd = st as Dictionary<string, object>;
        if (sd != null && sd.ContainsKey("printer"))
        {
            var pd = sd["printer"] as Dictionary<string, object>;
            if (pd != null && pd.ContainsKey("locked") && pd["locked"] is bool && (bool)pd["locked"]) throw new Exception("ล็อกอยู่ ปลดล็อกก่อนจึงจะเปลี่ยนเครื่องพิมพ์ได้");
        }
        object list;
        try { list = json.DeserializeObject(HttpGet(server + "/api/printers", 6000)); } catch { throw new Exception("ติดต่อเซิร์ฟเวอร์ไม่ได้"); }
        bool found = false;
        var en = list as IEnumerable;
        if (en != null) foreach (object x in en) { var xd = x as Dictionary<string, object>; if (xd != null && xd.ContainsKey("id") && Convert.ToString(xd["id"]) == to) found = true; }
        if (!found) throw new Exception("ไม่พบเครื่องพิมพ์นี้ในระบบ");
    }
    static void DoSwitch(string to) // the browser that prints moves to the new printer's page; the install (config + start-up link) follows
    {
        string server = ServerOf(url);
        KillPids(StationPids()); KillPids(GuidePids());
        Thread.Sleep(800);
        url = server + "/printer/" + to;
        profileDir = ProfileOf(url); guideDir = GuideProfileOf(url);
        StartStation();
        StartGuide();
        try // the install of this PC follows (so it comes back as the new printer after a restart too)
        {
            string dir = Path.GetDirectoryName(Application.ExecutablePath);
            string cfgFile = Path.Combine(dir, "config.json");
            if (File.Exists(cfgFile))
            {
                var c = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(cfgFile, Encoding.UTF8));
                c["printer"] = to; c["url"] = url;
                File.WriteAllText(cfgFile, json.Serialize(c), new UTF8Encoding(false));
            }
            string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Qdee Printer.lnk");
            if (File.Exists(lnk)) Lnk.SetArguments(lnk, "\"" + url + "\"");
        }
        catch (Exception e) { Log("switch: " + e.Message); }
    }

    // ---------------------------------------------------------------- keeps itself up to date from the server
    // The program asks the server for the hash of the current Qdee-Printer.exe (/api/agent/printer-exe/version) and downloads it only when it differs from its own.
    // Only while idle; a download that fails, or one that is not the file the server named, is dropped and the running one carries on.
    static string HashOf(byte[] b) { using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(b)).Replace("-", ""); }
    static void UpdateSelf()
    {
        try
        {
            string server = ServerOf(url);
            var info = json.Deserialize<Dictionary<string, object>>(HttpGet(server + "/api/agent/printer-exe/version", 6000));
            string want = info != null && info.ContainsKey("hash") ? Convert.ToString(info["hash"]).ToUpperInvariant() : "";
            if (want == "") return;
            string self = Application.ExecutablePath;
            if (HashOf(File.ReadAllBytes(self)) == want) return;
            byte[] data;
            var rq = (HttpWebRequest)WebRequest.Create(server + "/api/agent/printer-exe");
            rq.Timeout = 30000; rq.ReadWriteTimeout = 30000;
            using (var rs = rq.GetResponse()) using (var st = rs.GetResponseStream()) using (var ms = new MemoryStream()) { st.CopyTo(ms); data = ms.ToArray(); }
            if (data.Length < 10000 || data[0] != (byte)'M' || data[1] != (byte)'Z' || HashOf(data) != want) { Log("update: the file from the server was not the one it named, dropped"); return; }
            string tmp = self + ".new", old = self + ".old";
            File.WriteAllBytes(tmp, data);
            try { File.Delete(old); } catch { }
            File.Move(self, old); // a running program can be renamed, not overwritten
            try { File.Move(tmp, self); }
            catch { File.Move(old, self); throw; }
            Log("updated from the server: " + want);
            // the new one starts as soon as this one has quit (it waits for this process, so the single-instance lock is gone)
            Process.Start(new ProcessStartInfo(self, Q(url) + " -WinPrinter " + Q(winPrinter) + " -GuidePrinter " + Q(guidePrinter) + " -After " + Process.GetCurrentProcess().Id) { UseShellExecute = false });
            DoExit();
        }
        catch (Exception e) { Log("update check: " + e.Message); }
    }

    // ---------------------------------------------------------------- the timer
    static void Tick()
    {
        try
        {
            if (pendingExit) { pendingExit = false; DoExit(); return; }
            if (pendingSwitch != "") { string to = pendingSwitch; pendingSwitch = ""; DoSwitch(to); return; }
            guideTick++;
            if (guideTick >= 7) { guideTick = 0; try { GuideWatch(); } catch (Exception e) { Log("guide: " + e.Message); } }
            KeyValuePair<long, string>? w = StationWindow();
            if (w == null)
            {
                if (gone == 0) Log("no window: pids=" + StationPids().Count);
                // the browser was closed or crashed (or shows no window): start it again instead of leaving the station off-line. About 10 s of waiting for the first
                // tries; after five tries in a row without a stable window, about 2 minutes between tries (a PC that cannot start the browser must not loop)
                gone++;
                tray.Icon = iconBad; tray.Text = "Qdee เครื่องพิมพ์ - ไม่พบหน้าต่างพิมพ์ กำลังเปิดใหม่";
                int limit = relaunches < 5 ? 14 : 170;
                if (gone > limit)
                {
                    KillPids(StationPids()); // a browser that is there but shows no window is of no use
                    Thread.Sleep(800);
                    StartStation();
                    relaunches++; lastRelaunch = DateTime.Now;
                    Log("browser started again (try " + relaunches + ")");
                }
                return;
            }
            gone = 0;
            if (relaunches > 0 && (DateTime.Now - lastRelaunch).TotalSeconds > 120) relaunches = 0; // stable for 2 minutes: the tries start over
            string title = w.Value.Value;
            if (!hidden && title != null) { Native.ShowWindow((IntPtr)w.Value.Key, 0); hidden = true; } // first sight of the window: out of sight (it prints from the background)
            // the Windows printer, looked at every ~5 s: the icon is red while it cannot print (off / out of paper / door open), whatever the page says
            spoolTick++;
            if (spoolTick >= 7)
            {
                spoolTick = 0;
                try { var sp = GetSpool(); blocked = (bool)sp["blocked"] ? Convert.ToString(sp["status"]) : ""; } catch { }
            }
            byNameTick++;
            if (!forceDefault && !byName && byNameTick >= 43 && byNameTries < 10 && blocked == "" && title.StartsWith("พร้อมพิมพ์", StringComparison.OrdinalIgnoreCase) && InstalledName() != null)
            {
                byNameTick = 0; byNameTries++;
                KillPids(StationPids()); // the print settings can be written only while the station's browser is closed
                Thread.Sleep(1200);
                StartStation();
                Log("try " + byNameTries + " to print to " + winPrinter + " by name: " + (byName ? "ok" : "not yet"));
                if (byName) RestoreDefault();
                return;
            }
            updTick++;
            if (updTick >= 857 && title.StartsWith("พร้อมพิมพ์", StringComparison.OrdinalIgnoreCase) && blocked == "") { updTick = 0; UpdateSelf(); } // idle and ready: nothing is cut off by the restart
            string key = title + "|" + blocked;
            if (key == last) return;
            last = key;
            if (blocked != "")
            {
                tray.Icon = iconBad;
                tray.Text = Trunc("เครื่องพิมพ์ไม่พร้อม (" + blocked + ") · " + title, 62);
                tray.ShowBalloonTip(3000, "Qdee", "เครื่องพิมพ์ใบคิวไม่พร้อม (" + blocked + ") ตรวจกระดาษ / สายไฟ / สาย USB", ToolTipIcon.Warning);
                return;
            }
            tray.Text = Trunc(title, 62);
            if (title.StartsWith("กำลังพิมพ์", StringComparison.OrdinalIgnoreCase)) { tray.Icon = iconBusy; tray.ShowBalloonTip(1500, "Qdee", title, ToolTipIcon.Info); }
            else if (title.StartsWith("พร้อมพิมพ์", StringComparison.OrdinalIgnoreCase)) tray.Icon = iconOk;
            else tray.Icon = iconBad;
        }
        catch (Exception e) { Log(e.Message); }
    }
}
