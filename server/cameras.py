"""Printer cameras: USB webcams on this Pi, one per printer at most.

A camera is known by the USB port it is plugged into ("1.2"), not by its name
or serial: two of the same model look identical, so moving a camera to another
port means picking it again (Maintenance > Printer > Camera).

For each printer with a camera this keeps one ustreamer running, which passes
the camera's own MJPEG frames on without re-encoding (cheap on a Pi 4) and
drops to about 1 frame a second while nobody watches.  Printer <n> streams on
127.0.0.1:810<n>; nginx serves it as /camera/<n>/stream and /camera/<n>/snapshot.
"""
import glob
import os
import re
import shutil
import subprocess
import threading
import time

BY_PATH = "/dev/v4l/by-path"
PORT_RE = re.compile(r"-usb-0:([0-9.]+):1\.0-video-index0$")
GOOD_PORT = re.compile(r"^[0-9]+(\.[0-9]+)*$")


def stream_port(printer_id):
    """ustreamer's port for a printer, or None for an id that has none."""
    pid = str(printer_id)
    return 8100 + int(pid) if pid.isdigit() and 1 <= int(pid) <= 9 else None


def find(by_path=BY_PATH):
    """The cameras plugged in now: [{"port": "1.2", "name": "...", "device": path}]."""
    out = []
    for path in sorted(glob.glob(os.path.join(by_path, "*-usb-0:*-video-index0"))):
        m = PORT_RE.search(os.path.basename(path))
        if not m:
            continue
        name = "USB camera"
        try:
            node = os.path.basename(os.path.realpath(path))
            with open(f"/sys/class/video4linux/{node}/name") as f:
                name = f.read().strip().split(":")[0] or name
        except OSError:
            pass
        out.append({"port": m.group(1), "name": name, "device": path})
    return out


class Keeper:
    """Keeps a ustreamer going for every printer that has a camera picked.
    wanted() returns {printer id: usb port}; it is asked again every few seconds,
    so plugging a camera in, pulling it out or picking another one just works."""

    def __init__(self, wanted, every=5, finder=find, binary=None):
        self.wanted = wanted
        self.every = every
        self.finder = finder
        self.binary = binary or shutil.which("ustreamer")
        self.procs = {}          # printer id -> (device, Popen)
        self.lock = threading.Lock()

    def start(self):
        if not self.binary:
            return
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as e:  # keep watching whatever went wrong
                print("cameras:", e, flush=True)
            time.sleep(self.every)

    def live(self, printer_id):
        with self.lock:
            got = self.procs.get(str(printer_id))
            return bool(got and got[1].poll() is None)

    def tick(self):
        devices = {c["port"]: c["device"] for c in self.finder()}
        want = {}
        for pid, port in (self.wanted() or {}).items():
            if port in devices and stream_port(pid):
                want[str(pid)] = devices[port]
        with self.lock:
            for pid, (dev, proc) in list(self.procs.items()):
                if want.get(pid) != dev or proc.poll() is not None:
                    self.stop(proc)
                    del self.procs[pid]
            for pid, dev in want.items():
                if pid not in self.procs:
                    self.procs[pid] = (dev, self.launch(dev, stream_port(pid)))

    def launch(self, device, port):
        return subprocess.Popen(
            [self.binary, f"--device={device}", "--format=MJPEG", "--encoder=HW",
             "--resolution=1280x720", "--desired-fps=15", "--slowdown",
             "--host=127.0.0.1", f"--port={port}"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            preexec_fn=lambda: os.nice(10))    # well below Klipper and slicing

    @staticmethod
    def stop(proc):
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(3)
            except subprocess.TimeoutExpired:
                proc.kill()
