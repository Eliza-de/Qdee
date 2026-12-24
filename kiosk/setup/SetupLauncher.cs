// Qdee-Setup.exe: a small program with the queue icon that carries the Setup script and the station files (printer, kiosk, display, call window) inside it, unpacks them to a
// temporary folder, runs the Setup window (PowerShell) and cleans up. Built by build-setup.ps1 with the C# compiler that comes with Windows.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

static class SetupLauncher
{
    [STAThread]
    static int Main(string[] args)
    {
        string dir = Path.Combine(Path.GetTempPath(), "MediQ-Setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(dir);
        try
        {
            foreach (string name in new[] { "Setup.ps1", "printer-kiosk.bat", "printer-tray.ps1", "mediq.ico" })
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
                using (FileStream f = File.Create(Path.Combine(dir, name)))
                    s.CopyTo(f);
            }
            var a = new StringBuilder("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(dir, "Setup.ps1") + "\"");
            // the MediQ-App folder (the program of the kiosk / display / call window) sits next to this Setup
            string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MediQ-App");
            bool given = false;
            foreach (string x in args) if (x.Equals("-AppSource", StringComparison.OrdinalIgnoreCase)) given = true;
            if (!given && Directory.Exists(app)) a.Append(" -AppSource \"").Append(app.TrimEnd((char)92)).Append((char)34);
            // Qdee-Setup-Doctor.exe (the same program under another name) opens the small doctor window
            if (Path.GetFileNameWithoutExtension(Assembly.GetExecutingAssembly().Location).IndexOf("Doctor", StringComparison.OrdinalIgnoreCase) >= 0) a.Append(" -Doctor");
            foreach (string x in args) a.Append(" \"").Append(x.Replace("\"", "\\\"")).Append('"');
            var psi = new ProcessStartInfo("powershell.exe", a.ToString()) { UseShellExecute = false, CreateNoWindow = true };
            using (Process p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode; }
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { }
        }
    }
}
