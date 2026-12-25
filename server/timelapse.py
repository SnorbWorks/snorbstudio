"""Timelapse: a camera still at chosen layers, made into a video after the print.

Every slice calls TIMELAPSE_FRAME at each layer change (profiles/ender3.ini).
It does nothing unless the Start print box switched the print's timelapse on
(the _TIMELAPSE macro in deploy/studio_macros.cfg).  When it is on, at each
chosen layer the printer parks the head (or not), waits for it to settle and
calls the remote method "timelapse_frame"; this file has registered that method
with the printer's Moonraker (over its unix socket), so the call arrives here
and the camera's current picture is saved.

When the print ends (complete, cancelled or failed) the stills become an MP4,
at the lowest priority and only while no printer prints, then they are deleted.

  ~/printer_data/timelapse/<printer id>/<file> <date>.mp4 (+ .jpg, its last still)
  ~/printer_data/timelapse/.frames-<printer id>/  the stills of the print going on

nginx serves the videos as /timelapse/<printer id>/<name>.
"""
import glob
import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request

HOME = os.path.expanduser("~")
BASE = os.path.join(HOME, "printer_data", "timelapse")
ENDED = ("complete", "cancelled", "error")
BUSY = ("printing", "paused")


def safe_stem(filename):
    stem = os.path.splitext(os.path.basename(filename or "print"))[0]
    return "".join(c if c.isalnum() or c in " -_()." else "_" for c in stem).strip(" .") or "print"


class Link:
    """One printer's Moonraker, over its unix socket (JSON-RPC, messages end in 0x03).
    Registers timelapse_frame (only an "agent" connection may), follows print_stats and the timelapse switch,
    and runs G-code.  Reconnects on its own."""

    def __init__(self, printer_id, sock_path, rec):
        self.id = str(printer_id)
        self.path = sock_path
        self.rec = rec
        self.sock = None
        self.next_id = 0
        self.lock = threading.Lock()
        self.state = "standby"
        self.filename = ""
        self.frames = 0            # the running print's timelapse (0 = off)

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()

    def send(self, method, params=None):
        with self.lock:
            if not self.sock:
                return
            self.next_id += 1
            msg = {"jsonrpc": "2.0", "method": method, "id": self.next_id}
            if params is not None:
                msg["params"] = params
            self.sock.sendall(json.dumps(msg).encode() + b"\x03")

    def gcode(self, script):
        self.send("printer.gcode.script", {"script": script})

    def run(self):
        while True:
            try:
                s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                s.connect(self.path)
                self.sock = s
                self.send("server.connection.identify", {
                    "client_name": "SnorbStudio timelapse", "version": "1",
                    "type": "agent", "url": "https://github.com/SnorbWorks/snorbstudio"})
                self.send("connection.register_remote_method", {"method_name": "timelapse_frame"})
                self.subscribe()
                buf = b""
                while True:
                    chunk = s.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
                    *msgs, buf = buf.split(b"\x03")
                    for m in msgs:
                        if m.strip():
                            self.handle(json.loads(m))
            except (OSError, ValueError):
                pass
            with self.lock:
                if self.sock:
                    try:
                        self.sock.close()
                    except OSError:
                        pass
                self.sock = None
            time.sleep(5)

    def subscribe(self):
        self.send("printer.objects.subscribe", {"objects": {
            "print_stats": ["state", "filename"], "gcode_macro _TIMELAPSE": ["frames"]}})

    def handle(self, msg):
        method = msg.get("method")
        if method == "timelapse_frame":
            p = msg.get("params") or {}
            threading.Thread(target=self.rec.frame, args=(self, p), daemon=True).start()
        elif method == "notify_status_update":
            self.status((msg.get("params") or [{}])[0])
        elif method == "notify_klippy_ready":
            self.subscribe()
        elif "result" in msg and isinstance(msg["result"], dict) and "status" in msg["result"]:
            self.status(msg["result"]["status"])

    def status(self, st):
        ps = st.get("print_stats") or {}
        tl = st.get("gcode_macro _TIMELAPSE") or {}
        was = self.state
        if "filename" in ps:
            self.filename = ps["filename"] or self.filename
        if "frames" in tl:
            self.frames = int(tl["frames"] or 0)
        if "state" in ps:
            self.state = ps["state"]
        self.rec.changed(self, was)


class Recorder:
    """The stills of each printer's print and the videos made from them."""

    def __init__(self, printers, camera_port, base=BASE, fetch=None, encode=None):
        self.printers = printers          # () -> [{"id", "data", ...}]
        self.camera_port = camera_port    # printer id -> ustreamer port, or None
        self.base = base
        self.fetch = fetch or self.snapshot
        self.encode = encode or self.ffmpeg
        self.links = {}
        self.wakers = {}
        self.queue = []                   # [(printer id, frames dir)] waiting for a video
        self.rendering = None
        self.lock = threading.Lock()
        self.kick = threading.Event()

    # ---------------------------------------------------------------- start
    def start(self):
        for p in self.printers():
            data = os.path.expanduser(p.get("data") or "~/printer_data")
            link = Link(p["id"], os.path.join(data, "comms", "moonraker.sock"), self)
            self.links[link.id] = link
            link.start()
        # stills left from before a restart get their video once nothing prints
        for d in glob.glob(os.path.join(self.base, ".frames-*")):
            self.queue.append((d.rsplit("-", 1)[1], d))
        threading.Thread(target=self.renderer, daemon=True).start()

    def frames_dir(self, pid):
        return os.path.join(self.base, ".frames-" + str(pid))

    def info(self, d):
        try:
            with open(os.path.join(d, "info.json")) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    # --------------------------------------------------------------- stills
    def frame(self, link, params):
        port = self.camera_port(link.id)
        if not port:
            return
        time.sleep(0.25)                      # a picture taken after the head stopped
        try:
            jpg = self.fetch(port)
        except Exception as e:
            print("timelapse: no picture:", e, flush=True)
            return
        with self.lock:
            d = self.frames_dir(link.id)
            info = self.info(d)
            if info and info.get("file") != link.filename:
                self.queue_video(link.id)         # stills of an earlier print: their own video
                info = {}
            if not info:
                os.makedirs(d, exist_ok=True)
                info = {"file": link.filename, "started": time.time(), "count": 0}
            info["count"] += 1
            info["fps"] = int(params.get("fps") or info.get("fps") or 30)
            with open(os.path.join(d, "frame_%05d.jpg" % info["count"]), "wb") as f:
                f.write(jpg)
            with open(os.path.join(d, "info.json"), "w") as f:
                json.dump(info, f)

    @staticmethod
    def snapshot(port):
        with urllib.request.urlopen("http://127.0.0.1:%d/snapshot" % port, timeout=3) as r:
            return r.read()

    def changed(self, link, was):
        """A printer's state or timelapse switch changed."""
        recording = link.state in BUSY and link.frames > 0
        self.waker(link.id, recording)
        if link.state in ENDED and was in BUSY:
            if link.frames:
                link.gcode("_TIMELAPSE FRAMES=0")     # a cancelled print skips PRINT_END
            with self.lock:
                if os.path.isdir(self.frames_dir(link.id)):
                    self.queue_video(link.id)
        if link.state not in BUSY:
            self.kick.set()

    def waker(self, pid, on):
        """While a print records, keep the camera at full speed (it drops to
        about 1 picture a second with nobody watching) so each still is fresh."""
        port = self.camera_port(pid)
        cur = self.wakers.get(pid)
        if on and port and not cur:
            stop = threading.Event()
            self.wakers[pid] = stop
            threading.Thread(target=self.watch, args=(port, stop), daemon=True).start()
        elif not on and cur:
            cur.set()
            del self.wakers[pid]

    @staticmethod
    def watch(port, stop):
        while not stop.is_set():
            try:
                with urllib.request.urlopen("http://127.0.0.1:%d/stream" % port, timeout=10) as r:
                    while not stop.is_set() and r.read(65536):
                        pass
            except Exception:
                stop.wait(5)

    # --------------------------------------------------------------- videos
    def queue_video(self, pid):
        """(lock held) Move the stills aside and line them up for a video."""
        d = self.frames_dir(pid)
        if not os.path.isdir(d):
            return
        held = "%s.%d" % (d, int(time.time() * 1000))
        os.rename(d, held)
        self.queue.append((str(pid), held))
        self.kick.set()

    def anything_printing(self):
        return any(l.state in BUSY for l in self.links.values())

    def renderer(self):
        while True:
            self.kick.wait(60)
            self.kick.clear()
            self.render_waiting()

    def render_waiting(self):
        while self.queue and not self.anything_printing():
            with self.lock:
                pid, d = self.queue.pop(0)
            self.rendering = pid
            try:
                self.make_video(pid, d)
            finally:
                self.rendering = None

    def make_video(self, pid, d):
        info = self.info(d)
        frames = sorted(glob.glob(os.path.join(d, "frame_*.jpg")))
        if len(frames) >= 2:
            out_dir = os.path.join(self.base, str(pid))
            os.makedirs(out_dir, exist_ok=True)
            when = time.strftime("%Y-%m-%d %H.%M", time.localtime(info.get("started") or time.time()))
            name = "%s %s" % (safe_stem(info.get("file")), when)
            out = os.path.join(out_dir, name + ".mp4")
            if self.encode(d, int(info.get("fps") or 30), out + ".part"):
                os.replace(out + ".part", out)
                shutil.copyfile(frames[-1], os.path.join(out_dir, name + ".jpg"))
            else:
                print("timelapse: the video could not be made; stills kept in", d, flush=True)
                return False
        shutil.rmtree(d, ignore_errors=True)
        return True

    @staticmethod
    def ffmpeg(d, fps, out):
        """Stills -> MP4 (H.264), the last still held a second.  The Pi's video
        hardware first, the processor (2 cores) if that fails; lowest priority."""
        if not shutil.which("ffmpeg"):
            return False
        src = ["-framerate", str(fps), "-i", os.path.join(d, "frame_%05d.jpg"),
               "-vf", "tpad=stop_mode=clone:stop_duration=1,format=yuv420p"]
        tail = ["-movflags", "+faststart", "-f", "mp4", out]
        for codec in (["-c:v", "h264_v4l2m2m", "-b:v", "8M"],
                      ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-threads", "2"]):
            cmd = ["nice", "-n", "19", "ionice", "-c", "3",
                   "ffmpeg", "-y", "-loglevel", "error"] + src + codec + tail
            try:
                if subprocess.run(cmd, timeout=3600).returncode == 0 and os.path.getsize(out) > 0:
                    return True
            except (OSError, subprocess.TimeoutExpired):
                pass
        return False

    # ------------------------------------------------------------------ API
    def videos(self, pid):
        out_dir = os.path.join(self.base, str(pid))
        out = []
        for path in glob.glob(os.path.join(out_dir, "*.mp4")):
            name = os.path.basename(path)
            st = os.stat(path)
            thumb = name[:-4] + ".jpg"
            out.append({"name": name, "size": st.st_size, "time": st.st_mtime,
                        "thumb": thumb if os.path.exists(os.path.join(out_dir, thumb)) else None})
        out.sort(key=lambda v: -v["time"])
        return out

    def status(self, pid):
        pid = str(pid)
        info = self.info(self.frames_dir(pid))
        return {"videos": self.videos(pid),
                "recording": info.get("count", 0) if info else 0,
                "waiting": sum(1 for p, _ in self.queue if p == pid),
                "rendering": self.rendering == pid}

    def delete(self, pid, name):
        if not name.endswith(".mp4") or "/" in name or name.startswith("."):
            raise ValueError("bad name")
        out_dir = os.path.join(self.base, str(pid))
        path = os.path.join(out_dir, name)
        if not os.path.isfile(path):
            raise FileNotFoundError(name)
        os.remove(path)
        try:
            os.remove(path[:-4] + ".jpg")
        except OSError:
            pass
