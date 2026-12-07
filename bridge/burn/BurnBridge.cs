// SnorbBurn bridge, version 0.1 (the laser engraver side of SnorbStudio)
// Runs on the Windows computer next to one GRBL laser engraver. It talks to the engraver
// over its COM port, keeps that engraver's own settings (machine.json beside this file),
// stores jobs sent from SnorbBurn, runs them, and reports position and progress.
//
// Owner safety rule (the same as SnorbCut): from anywhere you can watch, Pause, Stop and
// send a job. Only a browser on THIS computer, opened at http://localhost:<port>/, can
// start or resume a burn, move the head, fire the laser or change the machine's settings.
// The bridge checks that itself, per request; the page cannot talk its way around it.
//
// The page is SnorbStudio's own: anything that is not /burn-api/ is fetched from the
// SnorbStudio address (studio.txt beside this file) and passed on, so the page opened at
// localhost here is the same SnorbBurn everyone else uses.
//
// "SIM" as the port is a pretend engraver built in here, for trying things with no laser.
// Written for the C# 5 compiler that ships with Windows (loaded by bridge.ps1 through Add-Type).
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Collections.Generic;
using System.Globalization;
#if !NOSERIAL
using System.IO.Ports;
#endif

namespace SnorbBurn {

  /// <summary>A line to the engraver: the real COM port, or the pretend one.</summary>
  public interface ILink {
    void Open();
    void Close();
    void Write(byte[] b, int n);
    /// <summary>Waits a short moment; 0 when nothing came.</summary>
    int Read(byte[] b);
  }

#if !NOSERIAL
  public class SerialLink : ILink {
    SerialPort p;
    public SerialLink(string name, int baud, bool dtr) {
      p = new SerialPort(name, baud, Parity.None, 8, StopBits.One);
      p.ReadTimeout = 100; p.WriteTimeout = 2000; p.DtrEnable = dtr; p.RtsEnable = dtr;
    }
    public void Open() { p.Open(); }
    public void Close() { try { p.Close(); } catch (Exception) { } }
    public void Write(byte[] b, int n) { p.Write(b, 0, n); }
    public int Read(byte[] b) { try { return p.Read(b, 0, b.Length); } catch (TimeoutException) { return 0; } }
  }
#endif

  /// <summary>A pretend GRBL 1.1 laser: enough of it to try the bridge and the page with no machine.
  /// It keeps time like the real thing (a move takes distance / feed), holds, resets, alarms,
  /// and only takes in lines while its planner has room, so the sender's buffer counting is tested too.</summary>
  public class SimLink : ILink {
    class Move { public double X, Y, Feed, S; public bool Laser, Jog; public double Dwell; }
    readonly object L = new object();
    readonly Queue<byte> rx = new Queue<byte>();
    readonly Queue<byte> tx = new Queue<byte>();
    readonly List<Move> plan = new List<Move>();
    readonly SortedDictionary<int, string> set = new SortedDictionary<int, string>();
    double mx, my, ox, oy;            // machine position; work offset (G92)
    double px, py;                    // where the planner ends (machine)
    bool abs = true, hold, alarm, open, homing;
    int spindle = 5, motion = 0, reports;
    double feed = 1000, s, nowS;
    readonly double speed;
    Thread th;
    public bool Overflow;

    public SimLink(double speedFactor) {
      speed = speedFactor <= 0 ? 1 : speedFactor;
      string[] d = { "10=1", "22=0", "30=1000", "31=0", "32=1", "100=80", "101=80", "110=6000", "111=6000", "120=500", "121=500", "130=400", "131=400" };
      foreach (string kv in d) { string[] a = kv.Split('='); set[int.Parse(a[0])] = a[1]; }
    }
    public void Open() {
      lock (L) { open = true; Out("\r\nGrbl 1.1h ['$' for help]"); }
      th = new Thread(Loop); th.IsBackground = true; th.Start();
    }
    public void Close() { lock (L) { open = false; } }
    void Out(string line) { foreach (byte c in Encoding.ASCII.GetBytes(line + "\r\n")) tx.Enqueue(c); }
    public int Read(byte[] b) {
      for (int i = 0; i < 10; i++) {
        lock (L) {
          if (!open) throw new IOException("closed");
          if (tx.Count > 0) { int n = 0; while (n < b.Length && tx.Count > 0) b[n++] = tx.Dequeue(); return n; }
        }
        Thread.Sleep(10);
      }
      return 0;
    }
    public void Write(byte[] b, int n) {
      lock (L) {
        if (!open) throw new IOException("closed");
        for (int i = 0; i < n; i++) {
          byte c = b[i];
          if (c == (byte)'?') Report();
          else if (c == (byte)'!') { if (plan.Count > 0 || State() == "Run" || State() == "Jog") hold = true; }
          else if (c == (byte)'~') hold = false;
          else if (c == 0x18) Reset();
          else if (c == 0x85) { plan.RemoveAll(delegate(Move m) { return m.Jog; }); px = mx; py = my; }
          else { if (rx.Count >= 127) { Overflow = true; Out("[MSG:SIM RX OVERFLOW]"); } else rx.Enqueue(c); }
        }
      }
    }
    string State() {
      if (alarm) return "Alarm";
      if (homing) return "Home";
      if (hold) return "Hold:0";
      if (plan.Count > 0) return plan[0].Jog ? "Jog" : "Run";
      return "Idle";
    }
    static string F3(double v) { return v.ToString("0.000", CultureInfo.InvariantCulture); }
    void Report() {
      string st = State();
      bool mpos = set[10] == "1" || set[10] == "3";
      string r = "<" + st + "|" + (mpos ? "MPos:" + F3(mx) + "," + F3(my) : "WPos:" + F3(mx - ox) + "," + F3(my - oy)) + ",0.000|FS:" +
                 (plan.Count > 0 && !hold ? ((int)plan[0].Feed).ToString() : "0") + "," + ((int)nowS).ToString();
      if (reports++ % 5 == 0) r += "|WCO:" + F3(ox) + "," + F3(oy) + ",0.000";
      Out(r + ">");
    }
    void Reset() {
      bool moving = plan.Count > 0 && !hold;
      plan.Clear(); rx.Clear(); hold = false; homing = false; nowS = 0; spindle = 5; motion = 0; abs = true; px = mx; py = my;
      Out(""); Out("Grbl 1.1h ['$' for help]");
      if (moving) { alarm = true; Out("ALARM:3"); Out("[MSG:'$H'|'$X' to unlock]"); }
    }
    void Loop() {
      DateTime last = DateTime.UtcNow;
      while (true) {
        Thread.Sleep(5);
        lock (L) {
          if (!open) return;
          DateTime now = DateTime.UtcNow; double dt = (now - last).TotalSeconds * speed; last = now;
          // take in whole lines while the planner has room
          while (plan.Count < 15) {
            int nl = -1, i = 0;
            foreach (byte c in rx) { if (c == 10) { nl = i; break; } i++; }
            if (nl < 0) break;
            StringBuilder sb = new StringBuilder();
            for (i = 0; i <= nl; i++) { char c = (char)rx.Dequeue(); if (c != '\n' && c != '\r') sb.Append(c); }
            Line(sb.ToString().Trim());
          }
          // move
          if (hold) { nowS = 0; continue; }
          while (dt > 0 && plan.Count > 0) {
            Move m = plan[0];
            if (m.Dwell > 0) { double t = Math.Min(dt, m.Dwell); m.Dwell -= t; dt -= t; if (m.Dwell <= 0) plan.RemoveAt(0); continue; }
            double dx = m.X - mx, dy = m.Y - my, dist = Math.Sqrt(dx * dx + dy * dy);
            double f = Math.Max(1, m.Feed) / 60.0, step = f * dt;
            nowS = m.Laser ? m.S : 0;
            if (dist <= step || dist < 1e-9) { mx = m.X; my = m.Y; dt -= dist / f; plan.RemoveAt(0); }
            else { mx += dx / dist * step; my += dy / dist * step; dt = 0; }
          }
          if (plan.Count == 0) { nowS = (spindle == 3 && motion == 1) ? s : 0; if (homing) { homing = false; ox = oy = 0; } }
        }
      }
    }
    void Line(string line) {
      if (line.Length == 0) { Out("ok"); return; }
      string u = line.ToUpperInvariant();
      if (u == "$$") { foreach (KeyValuePair<int, string> kv in set) Out("$" + kv.Key + "=" + kv.Value); Out("ok"); return; }
      if (u == "$I") { Out("[VER:1.1h.SIM:]"); Out("[OPT:V,15,128]"); Out("ok"); return; }
      if (u == "$X") { alarm = false; Out("[MSG:Caution: Unlocked]"); Out("ok"); return; }
      if (u == "$H") {
        if (set[22] != "1") { Out("error:5"); return; }
        alarm = false; homing = true; Move h = new Move(); h.X = 0; h.Y = 0; h.Feed = 3000; plan.Add(h); px = py = 0; Out("ok"); return;
      }
      Match sm = Regex.Match(u, @"^\$(\d+)=(-?[\d.]+)$");
      if (sm.Success) { set[int.Parse(sm.Groups[1].Value)] = sm.Groups[2].Value; Out("ok"); return; }
      bool jog = u.StartsWith("$J=");
      if (jog) u = u.Substring(3);
      else if (u.StartsWith("$")) { Out("error:3"); return; }
      if (alarm) { Out("error:9"); return; }
      if (u == "G92.1") { ox = 0; oy = 0; Out("ok"); return; }
      bool a = abs, hasX = false, hasY = false, g92 = false, dwell = false; double x = 0, y = 0, p = 0;
      int mo = motion;
      foreach (Match w in Regex.Matches(u, @"([A-Z])\s*(-?\d*\.?\d+)")) {
        char c = w.Groups[1].Value[0]; double v = double.Parse(w.Groups[2].Value, CultureInfo.InvariantCulture);
        if (c == 'G') {
          int g = (int)Math.Round(v);
          if (g == 0 || g == 1) mo = g; else if (g == 90) a = true; else if (g == 91) a = false; else if (g == 92) g92 = true; else if (g == 4) dwell = true;
          else if (g == 21 || g == 17 || g == 94 || g == 54) { } else { Out("error:20"); return; }
        } else if (c == 'M') {
          int m = (int)Math.Round(v);
          if (m == 3 || m == 4 || m == 5) spindle = m; else if (m == 8 || m == 9) { } else { Out("error:20"); return; }
        } else if (c == 'X') { x = v; hasX = true; } else if (c == 'Y') { y = v; hasY = true; }
        else if (c == 'S') s = v; else if (c == 'F') feed = v; else if (c == 'P') p = v;
        else if (c == 'Z' || c == 'N') { } else { Out("error:20"); return; }
      }
      if (!jog) { abs = a; motion = mo; }
      if (g92) { if (hasX) ox = px - x; if (hasY) oy = py - y; Out("ok"); return; }
      if (dwell) { Move d = new Move(); d.Dwell = p; d.X = px; d.Y = py; plan.Add(d); Out("ok"); return; }
      if (hasX || hasY) {
        Move m = new Move();
        m.X = hasX ? (a ? x + ox : px + x) : px; m.Y = hasY ? (a ? y + oy : py + y) : py;
        double w = double.Parse(set[130], CultureInfo.InvariantCulture), h = double.Parse(set[131], CultureInfo.InvariantCulture);
        if (jog) { m.X = Math.Max(0, Math.Min(w, m.X)); m.Y = Math.Max(0, Math.Min(h, m.Y)); }
        m.Jog = jog; m.Feed = (jog || mo == 1) ? feed : 6000; m.S = s; m.Laser = !jog && mo == 1 && spindle != 5 && s > 0;
        px = m.X; py = m.Y; plan.Add(m);
      }
      Out("ok");
    }
  }

  public static class Server {
    public const string VERSION = "0.1";
    const int RX_ROOM = 120;                 // GRBL's serial buffer is 127 bytes; leave a little spare

    // ---------------------------------------------------------------- this engraver's settings
    static string baseDir = "", jobsDir = "", studio = "";
    static int httpPort = 8766;
    static readonly object S = new object();
    static Dictionary<string, string> cfg = new Dictionary<string, string>();
    static readonly string[] CFG_TEXT = { "id", "name", "color", "port", "origin" };
    static readonly string[] CFG_NUM = { "baud", "width", "height", "maxS", "maxFeed", "jogFeed", "firePct", "homing", "edgeX", "edgeY", "dtr" };

    static void Defaults() {
      Dictionary<string, string> d = new Dictionary<string, string>();
      d["id"] = Guid.NewGuid().ToString("N").Substring(0, 10);
      d["name"] = Environment.MachineName; d["color"] = "#d9a3d8"; d["port"] = ""; d["origin"] = "front-left";
      d["baud"] = "115200"; d["width"] = "400"; d["height"] = "400"; d["maxS"] = "1000"; d["maxFeed"] = "6000";
      // edgeX/edgeY: how close the head may come to the zero corner. On some engravers zero is right on the
      // homing switches (they sit a few mm away after homing), and going there trips an alarm.
      // dtr: LightBurn leaves the DTR line off for these boards, so this does too unless told otherwise.
      d["jogFeed"] = "3000"; d["firePct"] = "1"; d["homing"] = "0"; d["edgeX"] = "0"; d["edgeY"] = "0"; d["dtr"] = "0";
      foreach (KeyValuePair<string, string> kv in d) if (!cfg.ContainsKey(kv.Key)) cfg[kv.Key] = kv.Value;
    }
    static string CfgFile() { return Path.Combine(baseDir, "machine.json"); }
    static void LoadCfg() {
      try { if (File.Exists(CfgFile())) cfg = Flat(File.ReadAllText(CfgFile())); } catch (Exception) { }
      Defaults();
      try { string f = Path.Combine(baseDir, "studio.txt"); if (File.Exists(f)) studio = File.ReadAllText(f).Trim().TrimEnd('/'); } catch (Exception) { }
      if (studio.Length > 0 && !studio.StartsWith("http")) studio = "http://" + studio;
    }
    static void SaveCfg() { File.WriteAllText(CfgFile(), CfgJson()); }
    static string CfgJson() {
      StringBuilder b = new StringBuilder("{");
      foreach (string k in CFG_TEXT) b.Append(J(k) + ":" + J(C(k)) + ",");
      foreach (string k in CFG_NUM) b.Append(J(k) + ":" + N(Cn(k)) + ",");
      b.Length--; return b.Append("}").ToString();
    }
    static string C(string k) { string v; return cfg.TryGetValue(k, out v) ? v : ""; }
    static double Cn(string k) { return Num(C(k)); }
    /// <summary>A flat JSON object's values as text (all this bridge ever needs to read).</summary>
    static Dictionary<string, string> Flat(string json) {
      Dictionary<string, string> d = new Dictionary<string, string>();
      foreach (Match m in Regex.Matches(json, "\"(\\w+)\"\\s*:\\s*(\"((?:[^\"\\\\]|\\\\.)*)\"|-?\\d+(?:\\.\\d+)?|true|false)")) {
        string v = m.Groups[3].Success ? Regex.Unescape(m.Groups[3].Value) : m.Groups[2].Value;
        d[m.Groups[1].Value] = v == "true" ? "1" : v == "false" ? "0" : v;
      }
      return d;
    }
    static string SetCfg(string json) {
      Dictionary<string, string> n = Flat(json);
      lock (S) {
        foreach (string k in CFG_TEXT) {
          if (!n.ContainsKey(k) || k == "id") continue;
          string v = n[k].Trim(); if (v.Length > 60) v = v.Substring(0, 60);
          if (k == "origin" && v != "front-left" && v != "front-right" && v != "rear-left" && v != "rear-right") continue;
          if (k == "color" && !Regex.IsMatch(v, "^#[0-9a-fA-F]{6}$")) continue;
          if (k == "name" && v.Length == 0) continue;
          cfg[k] = v;
        }
        foreach (string k in CFG_NUM) {
          if (!n.ContainsKey(k)) continue;
          double v = Num(n[k]);
          if (k == "width" || k == "height") v = Math.Max(10, Math.Min(5000, v));
          if (k == "maxS") v = Math.Max(1, Math.Min(100000, v));
          if (k == "maxFeed" || k == "jogFeed") v = Math.Max(10, Math.Min(60000, v));
          if (k == "firePct") v = Math.Max(0.1, Math.Min(5, v));     // the test fire stays faint, whatever is typed
          if (k == "homing" || k == "dtr") v = v != 0 ? 1 : 0;
          if (k == "edgeX" || k == "edgeY") v = Math.Max(0, Math.Min(50, v));
          if (k == "baud") v = Math.Max(1200, Math.Min(2000000, Math.Round(v)));
          cfg[k] = N(v);
        }
        SaveCfg();
      }
      Log("machine settings saved");
      return "{\"ok\":true,\"message\":\"Saved.\",\"machine\":" + CfgJson() + "}";
    }

    // ---------------------------------------------------------------- the engraver
    class Sent { public int Len; public int JobLine; }      // JobLine -1 = not part of the job
    static ILink link;
    static SimLink sim;
    static bool connected, laserMode, mposReports = true, firing, stopping;
    static string grbl = "", state = "Disconnected", message = "", alarm = "", lastError = "", portOpen = "";
    static double mx, my, wcoX, wcoY, feedNow, sNow;
    static DateTime lastReport = DateTime.MinValue, fireUntil = DateTime.MinValue;
    static readonly Queue<Sent> inflight = new Queue<Sent>();
    static readonly Queue<string> todo = new Queue<string>();     // commands waiting to go (not the job)
    static readonly Dictionary<int, string> settings = new Dictionary<int, string>();
    static int used;                                              // bytes sitting in GRBL's buffer, by our count

    // the job
    static string jobName = "";
    static List<string> job = new List<string>();
    static double[] jobBox = { 0, 0, 0, 0 };
    static double jobMaxS, jobEst;
    static string jobTag = "";      // the page's mark for the design a job was made from: it can tell whether the loaded job is still what is on its sheet
    static int jobNext, jobDone;
    static bool running, paused;
    static DateTime started = DateTime.MinValue, ended = DateTime.MinValue;
    static string jobResult = "";

    static void Log(string s) { Console.WriteLine(DateTime.Now.ToString("HH:mm:ss") + "  " + s); }
    static double Num(string s) { double v; return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0; }
    static string N(double v) { return v.ToString("0.###", CultureInfo.InvariantCulture); }
    static string J(string s) {
      StringBuilder b = new StringBuilder("\"");
      foreach (char c in s ?? "") {
        if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\");
        else if (c == '\n') b.Append("\\n"); else if (c == '\r') b.Append("\\r"); else if (c == '\t') b.Append("\\t");
        else if (c < 32) b.Append("\\u" + ((int)c).ToString("x4")); else b.Append(c);
      }
      return b.Append("\"").ToString();
    }
    static string Msg(string m) { return "{\"ok\":true,\"message\":" + J(m) + "}"; }
    static string Err(string m) { return "{\"ok\":false,\"message\":" + J(m) + "}"; }

    static string[] Ports() {
      List<string> p = new List<string>();
#if !NOSERIAL
      try { p.AddRange(SerialPort.GetPortNames()); } catch (Exception) { }
#endif
      p.Sort(); p.Add("SIM");
      return p.ToArray();
    }

    static string Connect() {
      string port;
      lock (S) { if (connected) return Err("Already connected. Disconnect first."); port = C("port"); }
      if (port.Length == 0) return Err("Pick the engraver's COM port in Machine settings first.");
      ILink l; SimLink sm = null;
      try {
        if (port.ToUpperInvariant().StartsWith("SIM")) { double f = Num(port.Substring(3).TrimStart('x', 'X')); sm = new SimLink(f > 0 ? f : 1); l = sm; }
        else {
#if !NOSERIAL
          l = new SerialLink(port, (int)Cn("baud"), Cn("dtr") != 0);
#else
          return Err("This build has no COM ports; use SIM.");
#endif
        }
        l.Open();
      } catch (Exception e) { Log("could not open " + port + ": " + e.Message); return Err("Could not open " + port + ": " + e.Message); }
      lock (S) {
        link = l; sim = sm; connected = true; portOpen = port; state = "Starting"; grbl = ""; alarm = ""; message = ""; lastError = "";
        inflight.Clear(); todo.Clear(); used = 0; settings.Clear(); laserMode = false; firing = false; lastReport = DateTime.UtcNow;
      }
      Thread r = new Thread(Reader); r.IsBackground = true; r.Start(l);
      // a board that does not restart on connect says nothing: ask it who it is
      Thread a = new Thread(delegate() {
        Thread.Sleep(2500);
        lock (S) { if (link != l) return; if (grbl.Length == 0) Raw(new byte[] { 13, 10 }); Queue("$I"); Queue("$$"); }
      });
      a.IsBackground = true; a.Start();
      Log("connected to " + port);
      return Msg("Connected to " + port + ".");
    }
    static void Drop(string why) {
      lock (S) {
        if (!connected) return;
        ILink l = link; link = null; connected = false; state = "Disconnected"; firing = false;
        if (running) { running = false; paused = false; ended = DateTime.UtcNow; jobResult = "Stopped: the engraver disconnected."; }
        inflight.Clear(); todo.Clear(); used = 0;
        if (why.Length > 0) message = why;
        try { l.Close(); } catch (Exception) { }
      }
      Log("disconnected" + (why.Length > 0 ? ": " + why : ""));
    }
    static void Raw(byte[] b) {
      ILink l = link; if (l == null) return;
      try { l.Write(b, b.Length); } catch (Exception e) { ThreadPool.QueueUserWorkItem(delegate(object o) { Drop("Lost the engraver: " + e.Message); }); }
    }
    static void Queue(string line) { lock (S) { if (connected) todo.Enqueue(line); } }

    static void Reader(object o) {
      ILink l = (ILink)o; byte[] buf = new byte[512]; StringBuilder sb = new StringBuilder();
      while (true) {
        int n;
        try { n = l.Read(buf); } catch (Exception e) { if (link == l) Drop("Lost the engraver: " + e.Message); return; }
        if (link != l) return;
        for (int i = 0; i < n; i++) {
          char c = (char)buf[i];
          if (c == '\n' || c == '\r') { if (sb.Length > 0) { string line = sb.ToString(); sb.Length = 0; try { OnLine(line); } catch (Exception e) { Log("line error: " + e.Message); } } }
          else if (sb.Length < 400) sb.Append(c);
        }
      }
    }

    // A short job is all handed over before the engraver has even begun to move, and the last status
    // report still says Idle. So "finished" waits for reports that came after the last line was taken.
    static int reportsSinceAck = 0;
    static void OnLine(string line) {
      lock (S) {
        if (line[0] == '<') { reportsSinceAck++; Status(line); return; }
        if (line == "ok" || line.StartsWith("error:")) {
          reportsSinceAck = 0;
          Sent st = inflight.Count > 0 ? inflight.Dequeue() : null;
          if (st != null) { used -= st.Len; if (st.JobLine >= 0) jobDone = st.JobLine + 1; }
          if (line != "ok") {
            lastError = line;
            if (st != null && st.JobLine >= 0 && running) {
              message = "The engraver refused line " + (st.JobLine + 1) + " of the job (" + line + "). The burn was stopped.";
              Log(message); AbortJob("Stopped: " + line + " on line " + (st.JobLine + 1) + ".");
            } else if (st != null) { message = "The engraver answered " + line + "."; Log(message); }
          }
          return;
        }
        if (line.StartsWith("Grbl ")) {
          grbl = line.Split(' ')[1]; inflight.Clear(); used = 0; todo.Clear(); firing = false;
          if (running) { running = false; paused = false; ended = DateTime.UtcNow; if (jobResult.Length == 0) jobResult = "Stopped: the engraver restarted."; }
          todo.Enqueue("$I"); todo.Enqueue("$$"); alarm = "";
          Log("engraver says: " + line); return;
        }
        if (line.StartsWith("ALARM:")) {
          alarm = line; message = "The engraver raised " + line + ". Check it, then Unlock (or Home) at the machine.";
          if (running) { running = false; paused = false; ended = DateTime.UtcNow; jobResult = "Stopped: " + line + "."; }
          inflight.Clear(); used = 0; todo.Clear(); Log(line); return;
        }
        Match m = Regex.Match(line, @"^\$(\d+)=([-\d.]+)");
        if (m.Success) { settings[int.Parse(m.Groups[1].Value)] = m.Groups[2].Value; if (m.Groups[1].Value == "32") laserMode = m.Groups[2].Value == "1"; return; }
        if (line.StartsWith("[VER:")) { string v = line.Substring(5).TrimEnd(']'); int c = v.IndexOf(':'); if (c > 0) grbl = v.Substring(0, c); return; }
        if (line.StartsWith("[MSG:")) { string t = line.Substring(5).TrimEnd(']'); Log("engraver: " + t); if (t.IndexOf("OVERFLOW") >= 0) message = t; return; }
      }
    }
    static void Status(string line) {
      string[] f = line.Trim('<', '>').Split('|');
      state = f[0]; int colon = state.IndexOf(':'); if (colon > 0) state = state.Substring(0, colon);
      double px = mx, py = my; bool gotW = false;
      for (int i = 1; i < f.Length; i++) {
        if (f[i].StartsWith("MPos:")) { string[] a = f[i].Substring(5).Split(','); px = Num(a[0]); py = a.Length > 1 ? Num(a[1]) : 0; mposReports = true; }
        else if (f[i].StartsWith("WPos:")) { string[] a = f[i].Substring(5).Split(','); px = Num(a[0]); py = a.Length > 1 ? Num(a[1]) : 0; gotW = true; }
        else if (f[i].StartsWith("WCO:")) { string[] a = f[i].Substring(4).Split(','); wcoX = Num(a[0]); wcoY = a.Length > 1 ? Num(a[1]) : 0; }
        else if (f[i].StartsWith("FS:")) { string[] a = f[i].Substring(3).Split(','); feedNow = Num(a[0]); sNow = a.Length > 1 ? Num(a[1]) : 0; }
        else if (f[i].StartsWith("F:")) feedNow = Num(f[i].Substring(2));
      }
      if (gotW) { mposReports = false; mx = px + wcoX; my = py + wcoY; } else { mx = px; my = py; }
      lastReport = DateTime.UtcNow;
      if (state != "Alarm" && alarm.Length > 0 && state != "Starting") alarm = "";
    }

    /// <summary>Stop sending, and stop the machine: hold (the laser goes off at once in laser mode), then reset.</summary>
    static void AbortJob(string result) {
      if (running) { running = false; paused = false; ended = DateTime.UtcNow; jobResult = result; }
      todo.Clear(); firing = false;
      if (stopping || !connected) return;
      stopping = true;
      Raw(new byte[] { (byte)'!' });
      Thread t = new Thread(delegate() {
        DateTime until = DateTime.UtcNow.AddMilliseconds(1500);
        while (DateTime.UtcNow < until) { Thread.Sleep(40); lock (S) { if (state == "Hold" || state == "Idle" || state == "Alarm" || !connected) break; } }
        lock (S) { Raw(new byte[] { 0x18 }); inflight.Clear(); used = 0; todo.Clear(); stopping = false; }
      });
      t.IsBackground = true; t.Start();
    }

    /// <summary>The sender: commands first, then the job, never more than GRBL's buffer holds.</summary>
    static void Pump() {
      DateTime poll = DateTime.MinValue;
      while (true) {
        Thread.Sleep(4);
        try {
          lock (S) {
            if (!connected) continue;
            DateTime now = DateTime.UtcNow;
            if ((now - poll).TotalMilliseconds >= 125) { poll = now; Raw(new byte[] { (byte)'?' }); }
            if ((now - lastReport).TotalSeconds > 4 && state != "Starting") state = "Not answering";
            if (state == "Starting" && grbl.Length > 0 && (now - lastReport).TotalSeconds < 1) state = "Idle";
            if (firing && now > fireUntil) { firing = false; todo.Enqueue("M5"); todo.Enqueue("G0"); }
            if (stopping) continue;
            while (todo.Count > 0 && used + todo.Peek().Length + 1 <= RX_ROOM) Send(todo.Dequeue(), -1);
            if (running && !paused) {
              while (jobNext < job.Count && used + job[jobNext].Length + 1 <= RX_ROOM) { Send(job[jobNext], jobNext); jobNext++; }
              if (jobNext >= job.Count && jobDone >= job.Count && inflight.Count == 0 && state == "Idle" && reportsSinceAck >= 2) {
                running = false; ended = now; jobResult = "Finished."; Log("job finished: " + jobName);
              }
            }
          }
        } catch (Exception e) { Log("sender: " + e.Message); }
      }
    }
    static void Send(string line, int jobLine) {
      byte[] b = Encoding.ASCII.GetBytes(line + "\n");
      Sent st = new Sent(); st.Len = b.Length; st.JobLine = jobLine;
      inflight.Enqueue(st); used += b.Length;
      Raw(b);
    }

    // ---------------------------------------------------------------- jobs
    static string SafeName(string name) {
      name = Regex.Replace(Path.GetFileName(name ?? "").Trim(), @"[^\w.\- ()]+", "_");
      if (name.EndsWith(".gcode", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 6);
      if (name.Length > 80) name = name.Substring(0, 80);
      return name.Trim('.', ' ');
    }
    /// <summary>Only plain moves and laser on/off get through: a job cannot change the machine's settings,
    /// its zero or its way of counting, and cannot go off the bed or over the top power.</summary>
    static string Check(string text, out List<string> lines, out double[] box, out double maxS) {
      lines = new List<string>(); box = new double[] { 1e9, 1e9, -1e9, -1e9 }; maxS = 0;
      double w, h, top, ex, ey;
      lock (S) { w = Cn("width"); h = Cn("height"); top = Cn("maxS"); ex = Cn("edgeX"); ey = Cn("edgeY"); }
      int no = 0; bool burnt = false; double x = 0, y = 0;
      foreach (string raw in text.Split('\n')) {
        no++;
        string l = raw; int sc = l.IndexOf(';'); if (sc >= 0) l = l.Substring(0, sc);
        l = Regex.Replace(l, @"\([^)]*\)", "").Trim().ToUpperInvariant();
        if (l.Length == 0) continue;
        if (l.Length > 90) return "Line " + no + " is too long for the engraver.";
        if (!Regex.IsMatch(l, @"^[GMXYSF0-9.\- ]+$")) return "Line " + no + " has something a burn job may not contain: " + raw.Trim();
        bool laserOn = false;
        foreach (Match m in Regex.Matches(l, @"([GM])\s*(\d+(?:\.\d+)?)")) {
          string c = m.Groups[1].Value; double v = Num(m.Groups[2].Value);
          bool ok = c == "G" ? (v == 0 || v == 1 || v == 21 || v == 90) : (v == 3 || v == 4 || v == 5 || v == 8 || v == 9);
          if (!ok) return "Line " + no + " uses " + c + m.Groups[2].Value + ", which a burn job may not contain.";
        }
        foreach (Match m in Regex.Matches(l, @"([XYS])\s*(-?\d*\.?\d+)")) {
          double v = Num(m.Groups[2].Value);
          if (m.Groups[1].Value == "X") x = v; else if (m.Groups[1].Value == "Y") y = v;
          else { if (v > maxS) maxS = v; if (v > 0) laserOn = true; }
        }
        if (Regex.IsMatch(l, @"[XY]")) { box[0] = Math.Min(box[0], x); box[1] = Math.Min(box[1], y); box[2] = Math.Max(box[2], x); box[3] = Math.Max(box[3], y); }
        if (laserOn) burnt = true;
        lines.Add(Regex.Replace(l, @"\s+", ""));
      }
      if (lines.Count == 0 || box[0] > box[2]) return "The job is empty.";
      if (!burnt) return "The job never turns the laser on.";
      if (box[0] >= -0.01 && box[1] >= -0.01 && (box[0] < ex - 0.01 || box[1] < ey - 0.01))
        return "The job comes closer to the zero corner than this engraver allows (X " + N(ex) + ", Y " + N(ey) + " mm): it starts at " + N(box[0]) + ", " + N(box[1]) + ".";
      if (box[0] < -0.01 || box[1] < -0.01 || box[2] > w + 0.01 || box[3] > h + 0.01)
        return "The job does not fit this engraver's bed (" + N(w) + " x " + N(h) + " mm). It reaches from " + N(box[0]) + ", " + N(box[1]) + " to " + N(box[2]) + ", " + N(box[3]) + ".";
      if (maxS > top + 0.01) return "The job asks for more power (S" + N(maxS) + ") than this engraver's top (S" + N(top) + ").";
      lines.Add("M5"); lines.Add("G0X" + N(ex) + "Y" + N(ey));      // back to where it rests after homing
      return "";
    }
    static string TakeJob(string name, string text, string est, bool save) {
      name = SafeName(name);
      if (name.Length == 0) return Err("The job needs a name.");
      List<string> lines; double[] box; double maxS;
      string bad = Check(text, out lines, out box, out maxS);
      if (bad.Length > 0) return Err(bad);
      lock (S) {
        if (running) return Err("A burn is running. Stop it before loading another job.");
        if (save) { try { File.WriteAllText(Path.Combine(jobsDir, name + ".gcode"), text); } catch (Exception e) { return Err("Could not save the job: " + e.Message); } }
        jobName = name; job = lines; jobBox = box; jobMaxS = maxS; jobEst = Num(est); jobTag = ""; jobNext = jobDone = 0; jobResult = ""; started = ended = DateTime.MinValue;
      }
      Log("job loaded: " + name + " (" + lines.Count + " lines)");
      return Msg("\"" + name + "\" is loaded on the engraver. Start it at the machine.");
    }
    static string OpenJob(string name) {
      name = SafeName(name);
      string f = Path.Combine(jobsDir, name + ".gcode");
      if (!File.Exists(f)) return Err("No job called \"" + name + "\" here.");
      return TakeJob(name, File.ReadAllText(f), "0", false);
    }
    static string JobsJson() {
      StringBuilder b = new StringBuilder("{\"ok\":true,\"jobs\":[");
      try {
        FileInfo[] fs = new DirectoryInfo(jobsDir).GetFiles("*.gcode");
        Array.Sort(fs, delegate(FileInfo a, FileInfo c) { return c.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc); });
        bool first = true;
        foreach (FileInfo fi in fs) {
          if (!first) b.Append(","); first = false;
          b.Append("{\"name\":" + J(Path.GetFileNameWithoutExtension(fi.Name)) + ",\"size\":" + fi.Length + ",\"modified\":" + N((fi.LastWriteTimeUtc - new DateTime(1970, 1, 1)).TotalSeconds) + "}");
        }
      } catch (Exception) { }
      return b.Append("]}").ToString();
    }

    // ---------------------------------------------------------------- what the page may ask for
    static string Ready(bool forJob) {
      if (!connected) return "The engraver is not connected.";
      if (state == "Alarm") return "The engraver is in an alarm. Unlock or Home it first.";
      if (running) return "A burn is running.";
      if (state != "Idle") return "The engraver is busy (" + state + ").";
      if (forJob && !laserMode) return "Laser mode is off on this engraver ($32=0), so the beam would stay on between moves and when paused. Turn laser mode on in Machine settings first.";
      return "";
    }
    static string Start() {
      lock (S) {
        string r = Ready(true); if (r.Length > 0) return Err(r);
        if (job.Count == 0) return Err("No job is loaded.");
        // the sheet is the bed: with homing switches the engraver's zero must be exactly where homing put it
        if (Cn("homing") != 0 && (Math.Abs(wcoX) > 0.005 || Math.Abs(wcoY) > 0.005))
          return Err("The engraver's zero has been shifted by " + N(wcoX) + ", " + N(wcoY) + " mm (another program did this), so the burn would not land where the sheet shows. Press Home to put it back. If that does not clear it, the shift is saved inside the engraver.");
        List<string> lines; double[] box; double maxS;
        // the bed or the top power may have been changed since the job was loaded: check again
        string text = string.Join("\n", job.GetRange(0, job.Count - 2).ToArray());
        string bad = Check(text, out lines, out box, out maxS); if (bad.Length > 0) return Err(bad);
        firing = false; jobNext = jobDone = 0; jobResult = ""; paused = false; running = true; started = DateTime.UtcNow; ended = DateTime.MinValue; message = "";
        Log("START " + jobName);
        return Msg("Started \"" + jobName + "\".");
      }
    }
    static string Pause() {
      lock (S) {
        if (!connected) return Err("The engraver is not connected.");
        Raw(new byte[] { (byte)'!' }); firing = false;
        if (running) paused = true;
        Log("PAUSE"); return Msg(running ? "Paused. Resume at the machine." : "Hold sent.");
      }
    }
    static string Resume() {
      lock (S) {
        if (!connected) return Err("The engraver is not connected.");
        if (!running || !paused) return Err("Nothing is paused.");
        paused = false; Raw(new byte[] { (byte)'~' }); Log("RESUME"); return Msg("Resumed.");
      }
    }
    static string Stop() {
      lock (S) {
        if (!connected) return Err("The engraver is not connected.");
        bool was = running; AbortJob("Stopped.");
        if (!was) { Raw(new byte[] { 0x85 }); todo.Enqueue("M5"); }
        Log("STOP"); return Msg(was ? "Stopped. The job will start from the beginning next time." : "Stopped.");
      }
    }
    // Trace outline: draw round the art with the laser faint, to see where a burn will land.
    // The page sends the outlines (one per line, "x,y x,y ..." in the engraver's own mm); the power is
    // this engraver's test-fire power (never above 5%), in M4 so the beam is out whenever the head stops.
    static string Trace(string body) {
      lock (S) {
        string r = Ready(true); if (r.Length > 0) return Err(r);
        double w = Cn("width"), h = Cn("height"), ex = Cn("edgeX"), ey = Cn("edgeY");
        double f = Math.Min(Cn("jogFeed"), Cn("maxFeed")), pct = Math.Min(5, Cn("firePct"));
        double sv = Math.Max(1, Math.Round(Cn("maxS") * pct / 100));
        List<string> go = new List<string>(); int paths = 0, pts = 0;
        foreach (string raw in body.Split('\n')) {
          string l = raw.Trim(); if (l.Length == 0) continue;
          string[] ps = l.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
          if (ps.Length < 2) return Err("An outline needs at least two points.");
          if (++paths > 300) return Err("That is too many outlines to trace in one go.");
          string first = "";
          for (int i = 0; i < ps.Length; i++) {
            string[] xy = ps[i].Split(','); double x, y;
            if (xy.Length != 2 || !double.TryParse(xy[0], NumberStyles.Float, CultureInfo.InvariantCulture, out x) || !double.TryParse(xy[1], NumberStyles.Float, CultureInfo.InvariantCulture, out y))
              return Err("The outline could not be read.");
            if (x < ex - 0.01 || y < ey - 0.01 || x > w + 0.01 || y > h + 0.01)
              return Err("Part of the outline is off this engraver's bed, or too close to its zero corner (at " + N(x) + ", " + N(y) + ").");
            if (++pts > 6000) return Err("That outline has too many points to trace.");
            string p = "X" + N(x) + "Y" + N(y);
            if (i == 0) { first = p; go.Add("G0" + p); } else go.Add("G1" + p + "F" + N(f) + "S" + N(sv));
          }
          go.Add("G1" + first + "F" + N(f) + "S" + N(sv));      // back to where it began
        }
        if (paths == 0) return Err("There is nothing to trace.");
        todo.Enqueue("M5"); todo.Enqueue("G90G21"); todo.Enqueue("M4S0");
        foreach (string g in go) todo.Enqueue(g);
        todo.Enqueue("M5");
        Log("TRACE " + paths + " outline(s) at S" + N(sv));
        return Msg("Tracing " + (paths == 1 ? "the outline" : paths + " outlines") + " with the laser at " + N(pct) + "%. Stop ends it.");
      }
    }
    static string Move(string q) {
      lock (S) {
        string r = Ready(false); if (r.Length > 0 && state != "Jog") return Err(r);
        double w = Cn("width"), h = Cn("height"), f = Math.Min(Cn("jogFeed"), Cn("maxFeed"));
        double wx = mx - wcoX, wy = my - wcoY, tx, ty;
        if (Query(q, "x").Length > 0 || Query(q, "y").Length > 0) { tx = Query(q, "x").Length > 0 ? Num(Query(q, "x")) : wx; ty = Query(q, "y").Length > 0 ? Num(Query(q, "y")) : wy; }
        else { tx = wx + Num(Query(q, "dx")); ty = wy + Num(Query(q, "dy")); }
        tx = Math.Max(Cn("edgeX"), Math.Min(w, tx)); ty = Math.Max(Cn("edgeY"), Math.Min(h, ty));   // never off the bed, never onto the switches
        todo.Enqueue("$J=G90G21X" + N(tx) + "Y" + N(ty) + "F" + N(f));
        return Msg("Moving to " + N(tx) + ", " + N(ty) + ".");
      }
    }
    static string Simple(string what, string q) {
      lock (S) {
        if (!connected) return Err("The engraver is not connected.");
        if (what == "unlock") { if (running) return Err("A burn is running."); todo.Enqueue("$X"); alarm = ""; message = ""; return Msg("Unlocked. The engraver may not know where it is: Home it, or set zero again."); }
        if (what == "home") {
          if (running) return Err("A burn is running.");
          if (Cn("homing") == 0) return Err("This engraver is set up without homing switches. Move the head to its corner and use Set zero here.");
          // homing only tells the engraver where it is; any shifted zero left by another program is cleared with it
          todo.Enqueue("$H"); todo.Enqueue("G92.1"); alarm = ""; message = ""; return Msg("Homing.");
        }
        string r = Ready(false); if (r.Length > 0) return Err(r);
        if (what == "zero") {
          if (Cn("homing") != 0) return Err("This engraver finds its own zero by homing, and it is never moved: where the art is on the sheet is where it burns.");
          todo.Enqueue("G92X0Y0"); return Msg("This spot is now zero.");
        }
        if (what == "lasermode") { todo.Enqueue("$32=1"); todo.Enqueue("$$"); return Msg("Laser mode turned on."); }
        if (what == "frame") {
          if (job.Count == 0) return Err("No job is loaded.");
          double f = Math.Min(Cn("jogFeed"), Cn("maxFeed"));
          string[] c = { "X" + N(jobBox[0]) + "Y" + N(jobBox[1]), "X" + N(jobBox[2]) + "Y" + N(jobBox[1]), "X" + N(jobBox[2]) + "Y" + N(jobBox[3]), "X" + N(jobBox[0]) + "Y" + N(jobBox[3]), "X" + N(jobBox[0]) + "Y" + N(jobBox[1]) };
          todo.Enqueue("M5"); todo.Enqueue("G90G21");
          foreach (string p in c) todo.Enqueue("G1" + p + "F" + N(f) + "S0");
          return Msg("Tracing the edge of the job with the laser off.");
        }
        if (what == "fire") {
          bool on = Query(q, "on") == "1";
          if (!on) { firing = false; todo.Enqueue("M5"); todo.Enqueue("G0"); return Msg("Laser off."); }
          if (!laserMode) return Err("Laser mode is off on this engraver; turn it on in Machine settings first.");
          double sVal = Math.Max(1, Math.Round(Cn("maxS") * Cn("firePct") / 100.0));
          firing = true; fireUntil = DateTime.UtcNow.AddSeconds(15);
          todo.Enqueue("M3S" + N(sVal)); todo.Enqueue("G1F1000");
          return Msg("Laser on at " + N(Cn("firePct")) + "% for up to 15 seconds.");
        }
        return Err("Unknown.");
      }
    }

    static string StatusJson(bool local) {
      lock (S) {
        StringBuilder b = new StringBuilder("{\"ok\":true,\"version\":\"" + VERSION + "\",\"local\":" + (local ? "true" : "false"));
        b.Append(",\"id\":" + J(C("id")) + ",\"name\":" + J(C("name")) + ",\"connected\":" + (connected ? "true" : "false") + ",\"port\":" + J(connected ? portOpen : C("port")));
        b.Append(",\"sim\":" + (sim != null && connected ? "true" : "false") + ",\"grbl\":" + J(grbl) + ",\"state\":" + J(connected ? state : "Disconnected"));
        b.Append(",\"x\":" + N(mx - wcoX) + ",\"y\":" + N(my - wcoY) + ",\"feed\":" + N(feedNow) + ",\"s\":" + N(sNow));
        b.Append(",\"laserMode\":" + (laserMode ? "true" : "false") + ",\"firing\":" + (firing ? "true" : "false"));
        b.Append(",\"alarm\":" + J(alarm) + ",\"message\":" + J(message));
        b.Append(",\"travel\":[" + N(Num(Setting(130))) + "," + N(Num(Setting(131))) + "],\"grblMaxS\":" + N(Num(Setting(30))) + ",\"grblMaxFeed\":" + N(Math.Min(Num(Setting(110)), Num(Setting(111)))) + ",\"grblHoming\":" + (Setting(22) == "1" ? "true" : "false"));
        double el = started == DateTime.MinValue ? 0 : ((running ? DateTime.UtcNow : ended) - started).TotalSeconds;
        b.Append(",\"job\":{\"name\":" + J(jobName) + ",\"lines\":" + job.Count + ",\"done\":" + jobDone + ",\"running\":" + (running ? "true" : "false") + ",\"paused\":" + (paused ? "true" : "false"));
        b.Append(",\"elapsed\":" + N(el) + ",\"est\":" + N(jobEst) + ",\"result\":" + J(jobResult) + ",\"box\":[" + N(jobBox[0]) + "," + N(jobBox[1]) + "," + N(jobBox[2]) + "," + N(jobBox[3]) + "],\"maxS\":" + N(jobMaxS) + ",\"tag\":" + J(jobTag) + "}");
        return b.Append("}").ToString();
      }
    }
    static string Setting(int n) { string v; return settings.TryGetValue(n, out v) ? v : ""; }

    // ---------------------------------------------------------------- the web side
    static void Send(NetworkStream s, int code, string type, byte[] body) {
      string reason = code == 200 ? "OK" : code == 404 ? "Not Found" : code == 400 ? "Bad Request" : code == 403 ? "Forbidden" : code == 502 ? "Bad Gateway" : "Error";
      string head = "HTTP/1.1 " + code + " " + reason + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.Length +
                    "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
      byte[] h = Encoding.ASCII.GetBytes(head);
      s.Write(h, 0, h.Length);
      s.Write(body, 0, body.Length);
    }
    static void SendJson(NetworkStream s, string json) { Send(s, json.StartsWith("{\"ok\":false") ? 400 : 200, "application/json", Encoding.UTF8.GetBytes(json)); }
    static string Query(string query, string key) {
      foreach (string kv in query.Split('&')) { if (kv.StartsWith(key + "=")) return Uri.UnescapeDataString(kv.Substring(key.Length + 1).Replace('+', ' ')); }
      return "";
    }

    /// <summary>Everything that is not this engraver's own API comes from SnorbStudio.</summary>
    // Tell SnorbStudio this engraver is up, so it shows in SnorbBurn everywhere without being added by
    // hand. Said again every minute: it comes back by itself after SnorbStudio or the network was away.
    static string announced = "";
    static void Announce() {
      Thread.Sleep(1500);      // let the bridge start answering first: SnorbStudio calls back to check
      while (true) {
        if (studio.Length > 0) {
          string now;
          try {
            HttpWebRequest rq = (HttpWebRequest)WebRequest.Create(studio + "/burn-api/announce?port=" + httpPort);
            rq.Method = "POST"; rq.Timeout = 8000; rq.ContentLength = 0; rq.Proxy = null;
            using (WebResponse rs = rq.GetResponse()) { }
            now = "Listed in SnorbBurn on every computer.";
          } catch (WebException e) {
            HttpWebResponse hr = e.Response as HttpWebResponse;
            now = hr != null && (int)hr.StatusCode == 400
              ? "SnorbStudio can not reach this computer (Windows Firewall is probably blocking port " + httpPort + "). SnorbBurn works here, but other computers will not see this engraver."
              : "SnorbStudio is not answering at " + studio + " yet.";
            if (hr != null) hr.Close();
          } catch (Exception) { now = "SnorbStudio is not answering at " + studio + " yet."; }
          if (now != announced) { announced = now; Log(now); }
        }
        Thread.Sleep(60000);
      }
    }
    static void Relay(NetworkStream s, string method, string target, string type, byte[] body) {
      if (studio.Length == 0) {
        string page = "<!doctype html><meta charset=utf-8><title>SnorbBurn bridge</title><body style=\"font:16px system-ui;background:#170e1a;color:#f4e9f5;padding:40px\">" +
          "<h2>SnorbBurn bridge " + VERSION + " is running</h2><p>It does not know where SnorbStudio is yet. Put its address (for example <code>http://office-mac.local</code>) " +
          "in a file called <b>studio.txt</b> in the bridge's folder, then start the bridge again.</p>";
        Send(s, 200, "text/html; charset=utf-8", Encoding.UTF8.GetBytes(page)); return;
      }
      try {
        HttpWebRequest rq = (HttpWebRequest)WebRequest.Create(studio + target);
        rq.Method = method; rq.Timeout = 30000; rq.ReadWriteTimeout = 60000; rq.AllowAutoRedirect = false; rq.Proxy = null; rq.KeepAlive = false;
        if (body.Length > 0 || method == "PUT" || method == "POST") {
          if (type.Length > 0) rq.ContentType = type;
          rq.ContentLength = body.Length;
          using (Stream o = rq.GetRequestStream()) o.Write(body, 0, body.Length);
        }
        HttpWebResponse rs;
        try { rs = (HttpWebResponse)rq.GetResponse(); }
        catch (WebException we) { rs = we.Response as HttpWebResponse; if (rs == null) throw; }
        using (rs) {
          MemoryStream ms = new MemoryStream();
          using (Stream i = rs.GetResponseStream()) { byte[] c = new byte[65536]; int n; while ((n = i.Read(c, 0, c.Length)) > 0) ms.Write(c, 0, n); }
          byte[] data = ms.ToArray();
          string head = "HTTP/1.1 " + (int)rs.StatusCode + " " + rs.StatusDescription + "\r\nContent-Type: " + (rs.ContentType ?? "application/octet-stream") +
                        "\r\nContent-Length: " + data.Length + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
          byte[] h = Encoding.ASCII.GetBytes(head);
          s.Write(h, 0, h.Length); s.Write(data, 0, data.Length);
        }
      } catch (Exception e) {
        Send(s, 502, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("SnorbStudio at " + studio + " did not answer: " + e.Message));
      }
    }

    static void Handle(object o) {
      TcpClient client = (TcpClient)o;
      try {
        client.ReceiveTimeout = 15000; client.SendTimeout = 30000;
        NetworkStream s = client.GetStream();
        MemoryStream buf = new MemoryStream();
        byte[] chunk = new byte[8192];
        int headEnd = -1;
        while (headEnd < 0 && buf.Length < 65536) {
          int n = s.Read(chunk, 0, chunk.Length);
          if (n <= 0) break;
          buf.Write(chunk, 0, n);
          byte[] sofar = buf.GetBuffer();
          for (int i = 0; i + 3 < buf.Length; i++) {
            if (sofar[i] == 13 && sofar[i + 1] == 10 && sofar[i + 2] == 13 && sofar[i + 3] == 10) { headEnd = i + 4; break; }
          }
        }
        if (headEnd < 0) return;
        byte[] all = buf.ToArray();
        string[] lines = Encoding.ASCII.GetString(all, 0, headEnd).Split(new string[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
        string[] rl = lines[0].Split(' ');
        if (rl.Length < 2) return;
        string method = rl[0].ToUpperInvariant();
        string target = rl[1];
        int len = 0;
        string host = "", ctype = ""; bool forwarded = false;
        for (int i = 1; i < lines.Length; i++) {
          if (lines[i].StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)) int.TryParse(lines[i].Substring(15).Trim(), out len);
          if (lines[i].StartsWith("Content-Type:", StringComparison.OrdinalIgnoreCase)) ctype = lines[i].Substring(13).Trim();
          if (lines[i].StartsWith("Host:", StringComparison.OrdinalIgnoreCase)) host = lines[i].Substring(5).Trim().ToLowerInvariant();
          if (lines[i].StartsWith("X-Forwarded", StringComparison.OrdinalIgnoreCase) || lines[i].StartsWith("Forwarded:", StringComparison.OrdinalIgnoreCase)
              || lines[i].StartsWith("X-Real-IP", StringComparison.OrdinalIgnoreCase) || lines[i].StartsWith("Tailscale-", StringComparison.OrdinalIgnoreCase)
              || lines[i].StartsWith("Via:", StringComparison.OrdinalIgnoreCase)) forwarded = true;
          // A page from some other site, open in this PC's browser, must not count as "at the machine".
          if (lines[i].StartsWith("Origin:", StringComparison.OrdinalIgnoreCase)) {
            string og = lines[i].Substring(7).Trim().ToLowerInvariant();
            if (!og.StartsWith("http://localhost:") && !og.StartsWith("http://127.0.0.1:") && og != "http://localhost" && og != "http://127.0.0.1") forwarded = true;
          }
        }
        if (len > 80 * 1024 * 1024) { Send(s, 400, "text/plain", Encoding.ASCII.GetBytes("too large")); return; }
        byte[] body = new byte[len];
        int have = Math.Min(len, all.Length - headEnd);
        Array.Copy(all, headEnd, body, 0, have);
        while (have < len) {
          int n = s.Read(body, have, len - have);
          if (n <= 0) break;
          have += n;
        }
        string path = target, query = "";
        int q = target.IndexOf('?');
        if (q >= 0) { path = target.Substring(0, q); query = target.Substring(q + 1); }
        path = Uri.UnescapeDataString(path);
        // "At the machine" = a browser on this PC, asking for localhost directly (not relayed by anything).
        bool local = false;
        try {
          IPEndPoint rep = client.Client.RemoteEndPoint as IPEndPoint;
          bool hostLocal = host == "localhost" || host.StartsWith("localhost:") || host == "127.0.0.1" || host.StartsWith("127.0.0.1:");
          local = rep != null && IPAddress.IsLoopback(rep.Address) && hostLocal && !forwarded;
        } catch (Exception) { local = false; }

        // the other engravers, and the list of them, are SnorbStudio's business
        if (!path.StartsWith("/burn-api/") || path.StartsWith("/burn-api/m/") || path == "/burn-api/machines") { Relay(s, method, target, ctype, body); return; }
        string what = path.Substring(10);
        if (method == "GET") {
          if (what == "status") { SendJson(s, StatusJson(local)); return; }
          if (what == "here") { lock (S) { SendJson(s, "{\"ok\":true,\"here\":true,\"local\":" + (local ? "true" : "false") + ",\"id\":" + J(C("id")) + ",\"name\":" + J(C("name")) + ",\"color\":" + J(C("color")) + ",\"version\":\"" + VERSION + "\"}"); } return; }
          if (what == "machine") { lock (S) { SendJson(s, "{\"ok\":true,\"machine\":" + CfgJson() + ",\"ports\":[" + string.Join(",", Array.ConvertAll(Ports(), new Converter<string, string>(J))) + "]}"); } return; }
          if (what == "jobs") { SendJson(s, JobsJson()); return; }
          Send(s, 404, "application/json", Encoding.UTF8.GetBytes(Err("not found"))); return;
        }
        if (method == "POST" || method == "PUT") {
          // From anywhere: what only stops things, or stores a job.
          if (what == "pause") { SendJson(s, Pause()); return; }
          if (what == "stop") { SendJson(s, Stop()); return; }
          if (what == "job") {
            string took = TakeJob(Query(query, "name"), Encoding.UTF8.GetString(body), Query(query, "est"), true);
            if (took.IndexOf("\"ok\":true") >= 0) lock (S) { jobTag = Regex.Replace(Query(query, "tag"), "[^A-Za-z0-9]", ""); if (jobTag.Length > 40) jobTag = jobTag.Substring(0, 40); }
            SendJson(s, took); return;
          }
          if (what == "open") { SendJson(s, OpenJob(Query(query, "name"))); return; }
          // Only at the machine: anything that moves the head, lights the laser or changes how the machine is set up.
          string[] atMachine = { "start", "resume", "move", "home", "zero", "unlock", "frame", "trace", "fire", "lasermode", "machine", "connect", "disconnect" };
          if (Array.IndexOf(atMachine, what) >= 0) {
            if (!local) {
              Log("REFUSED " + what + " (not from this computer)");
              Send(s, 403, "application/json", Encoding.UTF8.GetBytes(Err("This only works on the engraver's own computer, with SnorbBurn opened at http://localhost:" + httpPort + "/ there. From anywhere else you can watch, Pause, Stop and send a job."))); return;
            }
            if (what == "start") { SendJson(s, Start()); return; }
            if (what == "resume") { SendJson(s, Resume()); return; }
            if (what == "move") { SendJson(s, Move(query)); return; }
            if (what == "trace") { SendJson(s, Trace(Encoding.UTF8.GetString(body))); return; }
            if (what == "machine") { SendJson(s, SetCfg(Encoding.UTF8.GetString(body))); return; }
            if (what == "connect") { SendJson(s, Connect()); return; }
            if (what == "disconnect") { lock (S) { if (running) { SendJson(s, Err("A burn is running. Stop it first.")); return; } } Drop(""); SendJson(s, Msg("Disconnected.")); return; }
            SendJson(s, Simple(what, query)); return;
          }
        }
        Send(s, 404, "application/json", Encoding.UTF8.GetBytes(Err("not found")));
      } catch (Exception) {
      } finally {
        try { client.Close(); } catch (Exception) { }
      }
    }

    public static void Run(int port, string dir) {
      httpPort = port; baseDir = dir; jobsDir = Path.Combine(dir, "jobs");
      Directory.CreateDirectory(jobsDir);
      LoadCfg();
      if (!File.Exists(CfgFile())) SaveCfg();
      Thread pump = new Thread(Pump); pump.IsBackground = true; pump.Start();
      Thread ann = new Thread(Announce); ann.IsBackground = true; ann.Start();
      TcpListener listener = new TcpListener(IPAddress.Any, port);
      listener.Start();
      Console.WriteLine("SnorbBurn bridge " + VERSION + " is running for \"" + C("name") + "\". Leave this window open.");
      Console.WriteLine("Full control (Start, Resume, moves, laser, Machine settings) only on this computer:  http://localhost:" + port + "/#burn");
      Console.WriteLine(studio.Length > 0 ? "SnorbStudio: " + studio : "SnorbStudio's address is not set yet: put it in studio.txt in this folder.");
      try {
        foreach (IPAddress a in Dns.GetHostAddresses(Dns.GetHostName())) {
          if (a.AddressFamily == AddressFamily.InterNetwork) Console.WriteLine("Add this engraver in SnorbBurn (Machine > Add engraver) as:  " + a + ":" + port);
        }
      } catch (Exception) { }
      if (C("port").Length > 0) Console.WriteLine(Connect().IndexOf("\"ok\":true") >= 0 ? "Connected to " + C("port") + "." : "Could not connect to " + C("port") + " yet; connect from Machine settings.");
      else Console.WriteLine("No COM port chosen yet: pick it in SnorbBurn's Machine settings.");
      Console.WriteLine();
      while (true) {
        TcpClient c = listener.AcceptTcpClient();
        ThreadPool.QueueUserWorkItem(Handle, c);
      }
    }
  }
}
