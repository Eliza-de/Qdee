// Qdee-Setup.exe: one program for every PC (a .NET program: no PowerShell is used anywhere). Tick what this PC is, give the address of the Qdee server once, press install.
//   [x] ticket printer station      [x] registration kiosk (full screen)      [x] queue display / TV (full screen)      [x] call window (small, folds to an icon)
// Each one opens by itself whenever Windows starts, and gets an icon on the Desktop to open it again.
// The kiosk, the display and the call window are the Qdee program (MediQ-App folder next to this Setup): Electron, no Chrome.
// The printer station is Qdee-Printer.exe, carried inside this Setup and copied to the install folder.
//   Silent use:  Qdee-Setup.exe -Server http://192.168.1.10:3000 [-Printer printer1] [-Kiosk] [-Display lobby | -Display *] [-Call] [-NoStart] [-NoDesktop]
//   Remove:      Qdee-Setup.exe -Uninstall [-Printer x] [-Kiosk] [-Display x] [-Call]
//   Qdee-Setup-Doctor.exe (the same program under another name) opens the small doctor window: server address + call window only.
// Built by build-setup.ps1 with the C# compiler that comes with Windows (C# 5).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Printing;
using System.IO;
using System.Management;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Setup
{
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly string[] ROLES = { "printer", "kiosk", "display", "call" };
    static readonly Dictionary<string, string> LINKS = new Dictionary<string, string> { { "printer", "Qdee Printer.lnk" }, { "kiosk", "Qdee Kiosk.lnk" }, { "display", "Qdee Display.lnk" }, { "call", "Qdee Call.lnk" } };
    // the names before the product was renamed: removed together with the new ones, so an upgrade leaves no second icon
    static readonly Dictionary<string, string[]> OLDLINKS = new Dictionary<string, string[]> {
        { "printer", new[] { "MediQ Printer.lnk", "ASPMediQ Printer.lnk" } }, { "kiosk", new[] { "MediQ Kiosk.lnk", "ASPMediQ Kiosk.lnk" } },
        { "display", new[] { "MediQ Display.lnk", "ASPMediQ Display.lnk" } }, { "call", new[] { "MediQ Call.lnk", "ASPMediQ Call.lnk" } } };
    static readonly string WINPRINTER = "QUEUE";

    // the options (same names as the old Setup.ps1)
    static string Server, Printer, Display, AppSource;
    static bool Kiosk, Call, NoStart, NoDesktop, NoStop, Uninstall, Doctor;
    static string InstallDir = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "MediQ");
    static string StartupDir = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
    static string DesktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    static string OldDir = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "MediQ-Printer"); // where the printer-only Setup of the first version installed

    class Cfg { public string Server = "", Printer = "", Display = ""; public bool Kiosk, Call; }
    class State { public string Server = "", Printer = "", Display = ""; public bool Kiosk, Call; }

    [DllImport("shell32.dll")] static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);
    static void RefreshShell() { try { SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); } catch { } } // the Desktop must show at once that an icon is gone

    static Stream Res(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }
    static void Extract(string name, string dest)
    {
        using (Stream s = Res(name)) using (FileStream f = File.Create(dest)) s.CopyTo(f);
    }

    // ---------------------------------------------------------------- processes (through WMI, not PowerShell)
    class Proc { public uint Pid; public string Name, CommandLine, Path; }
    static List<Proc> Procs(string where)
    {
        var r = new List<Proc>();
        try
        {
            using (var s = new ManagementObjectSearcher("SELECT ProcessId, Name, CommandLine, ExecutablePath FROM Win32_Process WHERE " + where))
                foreach (ManagementObject o in s.Get())
                    r.Add(new Proc { Pid = Convert.ToUInt32(o["ProcessId"]), Name = o["Name"] as string, CommandLine = (o["CommandLine"] as string) ?? "", Path = (o["ExecutablePath"] as string) ?? "" });
        }
        catch { }
        return r;
    }
    static void Kill(Proc p)
    {
        if (p.Pid == (uint)Process.GetCurrentProcess().Id) return;
        try { Process.GetProcessById((int)p.Pid).Kill(); } catch { }
    }
    // stop what a role runs: its browser (the profile folder is in its command line) and, for the call window and the printer, the little program that looks after it
    static void StopRole(string role)
    {
        if (NoStop) return;
        if (role == "printer")
        {
            foreach (var p in Procs("Name='chrome.exe' OR Name='msedge.exe'")) if (p.CommandLine.Contains("MediQ-Printer-")) Kill(p);
            foreach (var p in Procs("Name='Qdee-Printer.exe'")) Kill(p);
            foreach (var p in Procs("Name='powershell.exe'")) if (p.CommandLine.Contains("printer-tray.ps1")) Kill(p); // the PowerShell version of the first releases
        }
        else
        {
            foreach (var p in Procs("Name='MediQ.exe'")) if (Regex.IsMatch(p.CommandLine, "--role[ =]\"?" + role + @"\b")) Kill(p); // the Qdee program started for this role
            foreach (var p in Procs("Name='chrome.exe' OR Name='msedge.exe'")) if (Regex.IsMatch(p.CommandLine, "MediQ-" + role + "-|MediQ-Call")) Kill(p); // the browser versions of the first releases
        }
    }
    // every Qdee program that runs from the install folder (whatever its role): closed before the files are removed or replaced
    static void StopAppFiles()
    {
        if (NoStop) return;
        foreach (var p in Procs("Name='MediQ.exe'")) if (p.Path.StartsWith(InstallDir + "\\app\\", StringComparison.OrdinalIgnoreCase)) Kill(p);
        System.Threading.Thread.Sleep(700);
    }

    // ---------------------------------------------------------------- shortcuts
    static void SetLink(string path, string target, string arguments, string desc)
    {
        object sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        object sc = sh.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { path });
        Type t = sc.GetType();
        t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
        t.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { arguments });
        t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { InstallDir });
        t.InvokeMember("WindowStyle", BindingFlags.SetProperty, null, sc, new object[] { 7 });
        t.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { desc });
        string ico = Path.Combine(InstallDir, "mediq.ico");
        if (File.Exists(ico)) t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { ico });
        t.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
    }
    static void Del(string path) { try { File.Delete(path); } catch { } }
    static void RemoveLinks(string role)
    {
        foreach (string d in new[] { StartupDir, DesktopDir })
        {
            Del(Path.Combine(d, LINKS[role]));
            foreach (string old in OLDLINKS[role]) Del(Path.Combine(d, old));
        }
    }
    static bool LinkThere(string role) { return File.Exists(Path.Combine(StartupDir, LINKS[role])); }

    // what each role starts: { target, arguments, description }
    static string[] RoleCommand(string role, string url)
    {
        string exe = Path.Combine(Path.Combine(InstallDir, "app"), "MediQ.exe");
        switch (role)
        {
            case "printer": return new[] { Path.Combine(InstallDir, "Qdee-Printer.exe"), "\"" + url + "\"", "Qdee - จุดพิมพ์บัตรคิว" };
            case "kiosk": return new[] { exe, "--role kiosk --url \"" + url + "\"", "Qdee - ตู้ลงทะเบียน" };
            case "display": return new[] { exe, "--role display --url \"" + url + "\"", "Qdee - จอแสดงคิว" };
            default: return new[] { exe, "--role call --url \"" + url + "\"", "Qdee - โปรแกรมเรียกคิว" };
        }
    }

    // a folder copied as it is (what robocopy /MIR does): files that differ are copied, what is not in the source is removed
    static void CopyMirror(string src, string dst)
    {
        Directory.CreateDirectory(dst);
        foreach (string f in Directory.GetFiles(src))
        {
            string t = Path.Combine(dst, Path.GetFileName(f));
            var a = new FileInfo(f); var b = new FileInfo(t);
            if (b.Exists && b.Length == a.Length && b.LastWriteTimeUtc == a.LastWriteTimeUtc) continue;
            File.Copy(f, t, true);
        }
        foreach (string d in Directory.GetDirectories(src)) CopyMirror(d, Path.Combine(dst, Path.GetFileName(d)));
        foreach (string f in Directory.GetFiles(dst)) if (!File.Exists(Path.Combine(src, Path.GetFileName(f)))) Del(f);
        foreach (string d in Directory.GetDirectories(dst)) if (!Directory.Exists(Path.Combine(src, Path.GetFileName(d)))) { try { Directory.Delete(d, true); } catch { } }
    }
    static void RmDir(string d) { try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { } }
    static void WriteJson(string file, object o) { File.WriteAllText(file, json.Serialize(o), new UTF8Encoding(false)); }
    static Dictionary<string, object> ReadJson(string file)
    {
        try { return json.Deserialize<Dictionary<string, object>>(File.ReadAllText(file, Encoding.UTF8)); } catch { return null; }
    }
    static string S(Dictionary<string, object> d, string k) { return d != null && d.ContainsKey(k) && d[k] != null ? Convert.ToString(d[k]) : ""; }
    static bool B(Dictionary<string, object> d, string k) { return d != null && d.ContainsKey(k) && d[k] is bool && (bool)d[k]; }

    // cfg: server; printer ("" = not this PC); kiosk (bool); display ("" = no, "-" = the page that keeps its setup in this browser, else a screen id); call (bool)
    static Dictionary<string, string> InstallAll(Cfg cfg)
    {
        string server = cfg.Server.Trim().TrimEnd('/');
        Directory.CreateDirectory(InstallDir);
        // the printer program is replaced: the one that runs must stop first (a running program cannot be overwritten)
        StopRole("printer");
        Extract("Qdee-Printer.exe", Path.Combine(InstallDir, "Qdee-Printer.exe"));
        Extract("mediq.ico", Path.Combine(InstallDir, "mediq.ico"));
        foreach (string old in new[] { "printer-kiosk.bat", "printer-tray.ps1", "printer-tray.ps1.new", "tray.ver" }) Del(Path.Combine(InstallDir, old)); // the PowerShell version of the first releases
        // the Qdee program for the kiosk / display / call window: copied once (and again when a newer one is given), after what runs it has been stopped
        if (cfg.Kiosk || cfg.Display != "" || cfg.Call)
        {
            string appDst = Path.Combine(InstallDir, "app");
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string src = null;
            foreach (string c in new[] { AppSource, Path.Combine(baseDir, "MediQ-App"), Path.Combine(Path.GetDirectoryName(baseDir.TrimEnd('\\')) ?? "", @"release\MediQ-App") })
                if (!string.IsNullOrEmpty(c) && File.Exists(Path.Combine(c, "MediQ.exe"))) { src = c; break; }
            if (src != null)
            {
                foreach (string r in new[] { "kiosk", "display", "call" }) StopRole(r);
                CopyMirror(src, appDst);
            }
            else if (!File.Exists(Path.Combine(appDst, "MediQ.exe"))) throw new Exception("ไม่พบโฟลเดอร์ MediQ-App (ต้องวางไว้ข้างๆ Qdee-Setup.exe)");
        }
        // the first version of Setup (printer only) lived in another folder: take it away so that nothing starts twice
        if (Directory.Exists(OldDir)) { StopRole("printer"); RmDir(OldDir); }
        var urls = new Dictionary<string, string>();
        urls["printer"] = cfg.Printer != "" ? server + "/printer/" + cfg.Printer : "";
        urls["kiosk"] = cfg.Kiosk ? server + "/kiosk" : "";
        urls["display"] = (cfg.Display == "-" || cfg.Display == "*") ? server + "/display" : cfg.Display != "" ? server + "/display/" + cfg.Display : "";
        urls["call"] = cfg.Call ? server + "/staff" : "";
        foreach (string role in ROLES)
        {
            StopRole(role);
            if (urls[role] == "") { RemoveLinks(role); continue; }
            string[] c = RoleCommand(role, urls[role]);
            SetLink(Path.Combine(StartupDir, LINKS[role]), c[0], c[1], c[2]); // opens when Windows starts
            if (NoDesktop) Del(Path.Combine(DesktopDir, LINKS[role])); else SetLink(Path.Combine(DesktopDir, LINKS[role]), c[0], c[1], c[2]); // to open it again
        }
        // what the printer station reads and keeps up to date when this PC is switched to another printer
        string cfgFile = Path.Combine(InstallDir, "config.json");
        if (cfg.Printer != "") { var pc = new Dictionary<string, object>(); pc["server"] = server; pc["printer"] = cfg.Printer; pc["url"] = urls["printer"]; WriteJson(cfgFile, pc); } else Del(cfgFile);
        var st = new Dictionary<string, object>(); st["server"] = server; st["printer"] = cfg.Printer; st["kiosk"] = cfg.Kiosk; st["display"] = cfg.Display; st["call"] = cfg.Call;
        WriteJson(Path.Combine(InstallDir, "setup.json"), st);
        if (!NoStart)
        {
            foreach (string role in ROLES)
            {
                if (urls[role] == "") continue;
                string[] c = RoleCommand(role, urls[role]);
                try { Process.Start(new ProcessStartInfo(c[0], c[1]) { UseShellExecute = false, WorkingDirectory = InstallDir }); } catch { }
                System.Threading.Thread.Sleep(700);
            }
        }
        RefreshShell();
        return urls;
    }

    static void UninstallAll()
    {
        foreach (string role in ROLES) { StopRole(role); RemoveLinks(role); }
        StopAppFiles();
        RmDir(InstallDir);
        RmDir(OldDir);
        if (!NoStop) foreach (string r in new[] { "kiosk", "display", "call" }) RmDir(Path.Combine(Environment.GetEnvironmentVariable("APPDATA"), "MediQ-" + r)); // what the programs remembered on this PC
        RefreshShell();
    }

    // take away only these roles (what was ticked): they stop, and their icons are removed from the Startup folder and from the Desktop.
    // When nothing is left installed, the program files go too. Returns the roles that are still installed.
    static List<string> UninstallRoles(List<string> roles)
    {
        foreach (string role in roles)
        {
            StopRole(role); RemoveLinks(role);
            if (!NoStop && role != "printer") RmDir(Path.Combine(Environment.GetEnvironmentVariable("APPDATA"), "MediQ-" + role));
        }
        RefreshShell();
        var left = new List<string>(); foreach (string r in ROLES) if (LinkThere(r)) left.Add(r);
        string stateFile = Path.Combine(InstallDir, "setup.json");
        if (left.Count == 0) { UninstallAll(); return new List<string>(); }
        var s = ReadJson(stateFile);
        if (s != null)
        {
            if (roles.Contains("printer")) { s["printer"] = ""; Del(Path.Combine(InstallDir, "config.json")); }
            if (roles.Contains("kiosk")) s["kiosk"] = false;
            if (roles.Contains("display")) s["display"] = "";
            if (roles.Contains("call")) s["call"] = false;
            try { WriteJson(stateFile, s); } catch { }
        }
        return left;
    }

    static bool HasQueue()
    {
        try { foreach (string p in PrinterSettings.InstalledPrinters) if (string.Equals(p, WINPRINTER, StringComparison.OrdinalIgnoreCase) || string.Equals(p, "GUIDE", StringComparison.OrdinalIgnoreCase)) return true; } catch { } // QUEUE, or GUIDE alone (it prints everything then)
        return false;
    }
    static List<Dictionary<string, object>> GetList(string server, string path)
    {
        var rq = (HttpWebRequest)WebRequest.Create(server.TrimEnd('/') + path);
        rq.Timeout = 4000; rq.ReadWriteTimeout = 4000;
        string raw;
        using (var rs = rq.GetResponse()) using (var sr = new StreamReader(rs.GetResponseStream(), Encoding.UTF8)) raw = sr.ReadToEnd();
        var r = new List<Dictionary<string, object>>();
        var en = json.DeserializeObject(raw) as IEnumerable;
        if (en != null) foreach (object x in en) { var d = x as Dictionary<string, object>; if (d != null) r.Add(d); }
        return r;
    }

    // ---------------------------------------------------------------- start
    [STAThread]
    static int Main(string[] args)
    {
        string baseName = Path.GetFileNameWithoutExtension(Assembly.GetExecutingAssembly().Location);
        if (baseName.IndexOf("Doctor", StringComparison.OrdinalIgnoreCase) >= 0) Doctor = true;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i].TrimStart('-').ToLowerInvariant();
            string next = i + 1 < args.Length && !args[i + 1].StartsWith("-") ? args[i + 1] : null;
            if (args[i] == "-Display" || args[i] == "-display") { if (next != null) { Display = next; i++; } else Display = "-"; continue; }
            switch (a)
            {
                case "server": if (next != null) { Server = next; i++; } break;
                case "printer": if (next != null) { Printer = next; i++; } break;
                case "appsource": if (next != null) { AppSource = next; i++; } break;
                case "installdir": if (next != null) { InstallDir = next; i++; } break;
                case "startupdir": if (next != null) { StartupDir = next; i++; } break;
                case "desktopdir": if (next != null) { DesktopDir = next; i++; } break;
                case "olddir": if (next != null) { OldDir = next; i++; } break;
                case "kiosk": Kiosk = true; break;
                case "call": Call = true; break;
                case "nostart": NoStart = true; break;
                case "nodesktop": NoDesktop = true; break;
                case "nostop": NoStop = true; break;
                case "uninstall": Uninstall = true; break;
                case "doctor": Doctor = true; break;
            }
        }
        if (AppSource == null) { string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MediQ-App"); if (Directory.Exists(app)) AppSource = app; } // the Qdee program sits next to this Setup
        Application.EnableVisualStyles();

        if (Uninstall)
        {
            // -Uninstall alone removes everything; with -Printer x / -Kiosk / -Display x / -Call only those
            var some = new List<string>();
            if (!string.IsNullOrEmpty(Printer)) some.Add("printer"); if (Kiosk) some.Add("kiosk"); if (!string.IsNullOrEmpty(Display)) some.Add("display"); if (Call) some.Add("call");
            try { if (some.Count > 0) UninstallRoles(some); else UninstallAll(); } catch (Exception e) { MessageBox.Show(e.Message, "Qdee"); return 1; }
            return 0;
        }
        if (!string.IsNullOrEmpty(Server) && (!string.IsNullOrEmpty(Printer) || Kiosk || !string.IsNullOrEmpty(Display) || Call))
        {
            try { InstallAll(new Cfg { Server = Server, Printer = Printer ?? "", Kiosk = Kiosk, Display = Display ?? "", Call = Call }); }
            catch (Exception e) { MessageBox.Show("ติดตั้งไม่สำเร็จ: " + e.Message, "Qdee"); return 1; }
            return 0;
        }

        // what was installed before is ticked again
        State old = null;
        string stateFile = Path.Combine(InstallDir, "setup.json");
        var sj = ReadJson(stateFile);
        if (sj != null) old = new State { Server = S(sj, "server"), Printer = S(sj, "printer"), Display = S(sj, "display"), Kiosk = B(sj, "kiosk"), Call = B(sj, "call") };
        else
        {
            var oj = ReadJson(Path.Combine(OldDir, "config.json"));
            if (oj != null) old = new State { Server = S(oj, "server"), Printer = S(oj, "printer") };
        }
        if (Doctor) DoctorWindow(old); else MainWindow(old);
        return 0;
    }

    static Icon WindowIcon() { try { using (Stream s = Res("mediq.ico")) return new Icon(s); } catch { return null; } }
    static Font UiFont() { return new Font("Segoe UI", 10); }
    static Label MkLabel(Control host, string text, int x, int y, int w, int h)
    {
        var l = new Label(); l.Text = text; l.Location = new Point(x, y); l.Size = new Size(w, h); host.Controls.Add(l); return l;
    }
    static Button MkButton(Control host, string text, int x, int y, int w, int h)
    {
        var b = new Button(); b.Text = text; b.Location = new Point(x, y); b.Size = new Size(w, h); host.Controls.Add(b); return b;
    }

    // ---------------------------------------------------------------- the doctor's window
    // only the server address and the call window; whatever else this PC already runs is kept as it is
    static void DoctorWindow(State old)
    {
        var d = new Form();
        d.Text = "Qdee - ติดตั้งโปรแกรมเรียกคิวสำหรับแพทย์";
        d.ClientSize = new Size(524, 292); d.StartPosition = FormStartPosition.CenterScreen; d.FormBorderStyle = FormBorderStyle.FixedDialog; d.MaximizeBox = false; d.MinimizeBox = true;
        d.Font = UiFont();
        Icon ic = WindowIcon(); if (ic != null) d.Icon = ic;
        MkLabel(d, "1. ที่อยู่เซิร์ฟเวอร์ Qdee (ถามฝ่าย IT)", 20, 16, 480, 24);
        var dServer = new TextBox(); dServer.Location = new Point(20, 44); dServer.Size = new Size(480, 26);
        dServer.Text = old != null && old.Server != "" ? old.Server : "http://192.168.1.10:3000"; d.Controls.Add(dServer);
        MkLabel(d, "2. กดติดตั้ง แล้วเข้าสู่ระบบด้วยรหัส HIS ของตัวเอง จะเห็นเฉพาะคนไข้ของแพทย์ท่านนั้น", 20, 84, 480, 44);
        MkLabel(d, "โปรแกรมเรียกคิวเป็นหน้าต่างเล็ก พับเป็นไอคอนที่มีเลขคิวกระพริบ และเปิดเองทุกครั้งที่เปิดเครื่อง", 20, 124, 480, 44);
        var dStatus = MkLabel(d, old != null && old.Call ? "ติดตั้งไว้แล้วในเครื่องนี้ (กดติดตั้งอีกครั้งเพื่อเปลี่ยนที่อยู่เซิร์ฟเวอร์)" : "", 20, 176, 480, 48);
        var dOk = MkButton(d, "ติดตั้ง", 20, 236, 150, 36);
        var dDel = MkButton(d, "ถอนโปรแกรม", 190, 236, 150, 36); dDel.Enabled = old != null && old.Call;
        var dClose = MkButton(d, "ปิด", 350, 236, 150, 36);
        d.CancelButton = dClose;
        dClose.Click += delegate { d.Close(); };
        dOk.Click += delegate
        {
            dStatus.ForeColor = Color.Black;
            if (dServer.Text.Trim() == "") { dStatus.ForeColor = Color.Firebrick; dStatus.Text = "ใส่ที่อยู่เซิร์ฟเวอร์ก่อน"; return; }
            try
            {
                dStatus.Text = "กำลังติดตั้ง..."; d.Refresh();
                var keep = old ?? new State();
                InstallAll(new Cfg { Server = dServer.Text.Trim(), Printer = keep.Printer, Kiosk = keep.Kiosk, Display = keep.Display, Call = true });
                dDel.Enabled = true;
                dStatus.ForeColor = Color.DarkGreen;
                dStatus.Text = "ติดตั้งแล้ว - โปรแกรมเรียกคิวกำลังเปิด (มีไอคอนบน Desktop และเปิดเองตอนเปิดเครื่อง)";
            }
            catch (Exception e) { dStatus.ForeColor = Color.Firebrick; dStatus.Text = "ติดตั้งไม่สำเร็จ: " + e.Message; }
        };
        dDel.Click += delegate
        {
            if (MessageBox.Show("ถอนโปรแกรมเรียกคิวออกจากเครื่องนี้?", "Qdee", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            try { UninstallRoles(new List<string> { "call" }); } catch (Exception e) { dStatus.ForeColor = Color.Firebrick; dStatus.Text = "ถอนไม่สำเร็จ: " + e.Message; return; }
            dDel.Enabled = false; dStatus.ForeColor = Color.DarkGreen; dStatus.Text = "ถอนโปรแกรมเรียกคิวแล้ว";
        };
        d.ShowDialog();
    }

    // ---------------------------------------------------------------- the window
    static List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
    static void MainWindow(State old)
    {
        var f = new Form();
        f.Text = "Qdee - ติดตั้งโปรแกรมในเครื่องนี้";
        f.ClientSize = new Size(604, 602); f.StartPosition = FormStartPosition.CenterScreen; f.FormBorderStyle = FormBorderStyle.FixedDialog; f.MaximizeBox = false;
        f.Font = UiFont();
        Icon ic = WindowIcon(); if (ic != null) f.Icon = ic; // the queue icon on the window
        bool hasQueue = HasQueue();

        MkLabel(f, "1. ที่อยู่เซิร์ฟเวอร์ Qdee (ใส่ครั้งเดียว ทุกโปรแกรมในเครื่องนี้ใช้ที่อยู่นี้)", 20, 14, 560, 24);
        var tbServer = new TextBox(); tbServer.Location = new Point(20, 40); tbServer.Size = new Size(430, 26);
        tbServer.Text = old != null && old.Server != "" ? old.Server : "http://localhost:3000"; f.Controls.Add(tbServer);
        var btnLoad = MkButton(f, "ตรวจ / โหลดรายการ", 460, 38, 130, 30);
        MkLabel(f, "เครื่องนี้เป็นเซิร์ฟเวอร์เอง: http://localhost:3000   ·   เครื่องอื่น: http://192.168.x.x:3000", 20, 70, 560, 24);

        MkLabel(f, "2. เครื่องนี้ทำหน้าที่อะไร (ติ๊กได้หลายอย่าง)", 20, 104, 560, 24);
        var ckPrinter = MkCheck(f, "จุดพิมพ์บัตรคิว (เครื่องที่ต่อกับเครื่องพิมพ์ใบคิว)", 20, 132);
        var cbPrinter = new ComboBox(); cbPrinter.DropDownStyle = ComboBoxStyle.DropDownList; cbPrinter.Location = new Point(48, 160); cbPrinter.Size = new Size(540, 28); f.Controls.Add(cbPrinter);
        var lbPrn = MkLabel(f, hasQueue ? "พบเครื่องพิมพ์ใน Windows ชื่อ " + WINPRINTER : "ไม่พบเครื่องพิมพ์ชื่อ " + WINPRINTER + " ในเครื่องนี้ - ตั้งชื่อเครื่องพิมพ์ใน Windows ให้เป็น " + WINPRINTER + " ก่อนใช้งาน", 48, 190, 540, 22);
        lbPrn.ForeColor = hasQueue ? Color.DarkGreen : Color.Firebrick;

        var ckKiosk = MkCheck(f, "ตู้ลงทะเบียนให้ผู้ป่วยกดบัตรคิวเอง (เปิดเต็มจอ ล็อกชั้นได้ที่หน้าตู้)", 20, 224);
        var ckDisplay = MkCheck(f, "จอแสดงคิว / ทีวี (เปิดเต็มจอเองทุกครั้งที่เปิดเครื่อง)", 20, 258);
        var cbDisplay = new ComboBox(); cbDisplay.DropDownStyle = ComboBoxStyle.DropDown; cbDisplay.Location = new Point(48, 286); cbDisplay.Size = new Size(540, 28); f.Controls.Add(cbDisplay);
        MkLabel(f, "เลือกรหัสจอที่ตั้งไว้ใน ตั้งค่า > จอเรียกคิว (หรือเว้นว่าง = จอที่จำค่าไว้ในเครื่องนี้)", 48, 316, 540, 22);
        var ckCall = MkCheck(f, "โปรแกรมเรียกคิว (หน้าต่างเล็ก พับเป็นไอคอนที่มีเลขคิวกระพริบ ลากไปวางตรงไหนก็ได้)", 20, 350);

        MkLabel(f, "3. ตัวเลือก", 20, 394, 560, 24);
        var ckDesktop = MkCheck(f, "วางไอคอนไว้ที่ Desktop (เผื่อปิดโปรแกรมไปแล้ว จะเปิดใหม่ได้)", 20, 420);
        ckDesktop.Checked = true;
        var lbWin = MkLabel(f, "ทุกโปรแกรมที่ติ๊กจะเปิดเองเมื่อเปิดเครื่องและล็อกอิน Windows (ถ้าอยากให้เปิดเองโดยไม่ต้องล็อกอิน ให้ตั้ง Windows เข้าสู่ระบบอัตโนมัติ)", 20, 450, 560, 44);
        lbWin.ForeColor = Color.DimGray;

        var lbStatus = MkLabel(f, "", 20, 502, 570, 50);
        var btnInstall = MkButton(f, "ติดตั้ง", 20, 560, 160, 36);
        var btnRemove = MkButton(f, "ถอนที่ติ๊กไว้", 200, 560, 160, 36); btnRemove.Enabled = old != null;
        var btnClose = MkButton(f, "ปิด", 430, 560, 160, 36);
        btnClose.Click += delegate { f.Close(); };

        if (old != null)
        {
            ckPrinter.Checked = old.Printer != ""; ckKiosk.Checked = old.Kiosk; ckDisplay.Checked = old.Display != ""; ckCall.Checked = old.Call;
            if (old.Display != "" && old.Display != "-" && old.Display != "*") cbDisplay.Text = old.Display;
            lbStatus.Text = "ติดตั้งไว้แล้วในเครื่องนี้ (ติ๊กใหม่แล้วกดติดตั้งเพื่อเปลี่ยน)";
        }

        Action loadLists = delegate
        {
            lbStatus.ForeColor = Color.Black;
            lbStatus.Text = "กำลังตรวจเซิร์ฟเวอร์..."; f.Refresh();
            try
            {
                items = GetList(tbServer.Text, "/api/printers").FindAll(delegate(Dictionary<string, object> p) { return S(p, "id") != ""; });
                cbPrinter.Items.Clear();
                foreach (var p in items)
                    cbPrinter.Items.Add(S(p, "name") + "  [" + S(p, "id") + "]" + (S(p, "location") != "" ? " - " + S(p, "location") : "") + (S(p, "kind") == "reg" ? "  ◆ ลงทะเบียน" : "") + (B(p, "online") ? "  (มีเครื่องเปิดอยู่แล้ว)" : ""));
                if (items.Count > 0)
                {
                    int sel = 0;
                    if (old != null && old.Printer != "") for (int i = 0; i < items.Count; i++) if (S(items[i], "id") == old.Printer) sel = i;
                    cbPrinter.SelectedIndex = sel;
                }
                string keep = cbDisplay.Text;
                cbDisplay.Items.Clear();
                foreach (var dd in GetList(tbServer.Text, "/api/displays")) if (S(dd, "id") != "") cbDisplay.Items.Add(S(dd, "id"));
                cbDisplay.Text = keep;
                lbStatus.ForeColor = Color.DarkGreen;
                lbStatus.Text = "เชื่อมต่อเซิร์ฟเวอร์ได้ - พบจุดพิมพ์ " + items.Count + " จุด";
            }
            catch (Exception e) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: " + e.Message; }
        };
        btnLoad.Click += delegate { loadLists(); };
        // the registration kiosk prints its tickets through a printer point on the same PC: ticking the kiosk ticks that too (and picks the printer made for registration)
        ckKiosk.CheckedChanged += delegate
        {
            if (!ckKiosk.Checked) return;
            ckPrinter.Checked = true;
            for (int i = 0; i < items.Count; i++) if (S(items[i], "kind") == "reg") { cbPrinter.SelectedIndex = i; break; }
        };

        // a good install closes this window by itself (nothing else to do here); touching any button keeps it open
        int closeIn = 0; string okText = "";
        var closeTimer = new Timer(); closeTimer.Interval = 1000;
        closeTimer.Tick += delegate
        {
            closeIn--;
            if (closeIn <= 0) { closeTimer.Stop(); f.Close(); return; }
            lbStatus.Text = okText + "\n(หน้าต่างนี้ปิดเองใน " + closeIn + " วินาที - กดปุ่มใดก็ได้เพื่อไม่ให้ปิด)";
        };
        foreach (Control b in new Control[] { btnLoad, btnRemove, ckPrinter, ckKiosk, ckDisplay, ckCall, ckDesktop }) b.Click += delegate { closeTimer.Stop(); };

        btnInstall.Click += delegate
        {
            lbStatus.ForeColor = Color.Black;
            if (!(ckPrinter.Checked || ckKiosk.Checked || ckDisplay.Checked || ckCall.Checked)) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "ติ๊กอย่างน้อย 1 อย่างที่เครื่องนี้ต้องทำ"; return; }
            if (ckPrinter.Checked && cbPrinter.SelectedIndex < 0) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "เลือกจุดพิมพ์ก่อน (กด \"ตรวจ / โหลดรายการ\")"; return; }
            if (ckKiosk.Checked && !ckPrinter.Checked && MessageBox.Show("ตู้ลงทะเบียนต้องมีจุดพิมพ์บัตรคิวที่เครื่องนี้ ไม่อย่างนั้นกดแล้วบัตรไม่ออก (ขึ้นว่าเครื่องพิมพ์ไม่ตอบสนอง)\nติดตั้งตู้โดยไม่มีจุดพิมพ์ใช่หรือไม่? (ใช้เมื่อเครื่องพิมพ์อยู่ที่เครื่องอื่น)", "Qdee", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            string disp = ckDisplay.Checked ? (cbDisplay.Text.Trim() != "" ? cbDisplay.Text.Trim().ToLowerInvariant() : "-") : "";
            if (disp != "" && disp != "-" && !Regex.IsMatch(disp, "^[a-z0-9-]{1,30}$")) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "รหัสจอใช้ได้เฉพาะ a-z 0-9 และ -"; return; }
            NoDesktop = !ckDesktop.Checked; // read by InstallAll
            try
            {
                lbStatus.Text = "กำลังติดตั้ง..."; f.Refresh();
                string prn = ckPrinter.Checked ? S(items[cbPrinter.SelectedIndex], "id") : "";
                InstallAll(new Cfg { Server = tbServer.Text, Printer = prn, Kiosk = ckKiosk.Checked, Display = disp, Call = ckCall.Checked });
                btnRemove.Enabled = true;
                lbStatus.ForeColor = Color.DarkGreen;
                okText = "ติดตั้งแล้ว - โปรแกรมที่ติ๊กกำลังเปิด และจะเปิดเองทุกครั้งที่เปิดเครื่อง" + (ckDesktop.Checked ? " (มีไอคอนบน Desktop)" : "");
                closeIn = 6;
                lbStatus.Text = okText + "\n(หน้าต่างนี้ปิดเองใน " + closeIn + " วินาที - กดปุ่มใดก็ได้เพื่อไม่ให้ปิด)";
                closeTimer.Start();
            }
            catch (Exception e) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "ติดตั้งไม่สำเร็จ: " + e.Message; }
        };
        btnRemove.Click += delegate
        {
            // what is ticked is taken away (the program stops and its icons leave the Desktop and the Startup folder); nothing ticked = everything
            var names = new Dictionary<string, string> { { "printer", "จุดพิมพ์บัตรคิว" }, { "kiosk", "ตู้ลงทะเบียน" }, { "display", "จอแสดงคิว" }, { "call", "โปรแกรมเรียกคิว" } };
            var picked = new List<string>();
            if (ckPrinter.Checked) picked.Add("printer"); if (ckKiosk.Checked) picked.Add("kiosk"); if (ckDisplay.Checked) picked.Add("display"); if (ckCall.Checked) picked.Add("call");
            bool all = picked.Count == 0;
            string ask;
            if (all) ask = "ไม่ได้ติ๊กอะไรไว้ - ถอนการติดตั้งทั้งหมดในเครื่องนี้ใช่หรือไม่?";
            else { var nm = new List<string>(); foreach (string r in picked) nm.Add(names[r]); ask = "ถอนการติดตั้ง: " + string.Join(", ", nm.ToArray()) + "\nไอคอนที่ Desktop และที่เปิดเองตอนเปิดเครื่องจะถูกลบด้วย"; }
            if (MessageBox.Show(ask, "Qdee", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            lbStatus.ForeColor = Color.Black;
            List<string> left;
            try { if (all) { UninstallAll(); left = new List<string>(); } else left = UninstallRoles(picked); }
            catch (Exception e) { lbStatus.ForeColor = Color.Firebrick; lbStatus.Text = "ถอนไม่สำเร็จ: " + e.Message; return; }
            foreach (string r in picked) { if (r == "printer") ckPrinter.Checked = false; else if (r == "kiosk") ckKiosk.Checked = false; else if (r == "display") ckDisplay.Checked = false; else if (r == "call") ckCall.Checked = false; }
            if (all) { ckPrinter.Checked = false; ckKiosk.Checked = false; ckDisplay.Checked = false; ckCall.Checked = false; }
            if (left.Count == 0) lbStatus.Text = "ถอนการติดตั้งแล้วทั้งหมด (ลบโปรแกรมและไอคอนแล้ว)";
            else
            {
                var a1 = new List<string>(); foreach (string r in picked) a1.Add(names[r]);
                var a2 = new List<string>(); foreach (string r in left) a2.Add(names[r]);
                lbStatus.Text = "ถอนแล้ว: " + string.Join(", ", a1.ToArray()) + " - ยังติดตั้งอยู่: " + string.Join(", ", a2.ToArray());
            }
            btnRemove.Enabled = left.Count > 0;
        };
        f.Shown += delegate { if (old != null) loadLists(); else lbStatus.Text = "ใส่ที่อยู่เซิร์ฟเวอร์ ติ๊กสิ่งที่เครื่องนี้ต้องทำ แล้วกดติดตั้ง"; };
        f.ShowDialog();
    }
    static CheckBox MkCheck(Control host, string text, int x, int y)
    {
        var c = new CheckBox(); c.Text = text; c.Location = new Point(x, y); c.Size = new Size(560, 26); host.Controls.Add(c); return c;
    }
}
