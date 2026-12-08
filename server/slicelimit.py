"""Keep slicing from starving a running print.

A 1 GB Pi 4 runs Klipper for every printer, their Moonrakers and PrusaSlicer.
On 2026-12-08 a 62 MB slice for one printer stopped the other printer's
print with "Timer too close": the slicer took all four cores and the finished
file was then copied from /tmp (RAM) to the SD card in one burst, which
stalled Klipper's own reads of the G-code it was printing.

So while any printer is printing (or paused):
  * the slicer runs on two cores only, at the lowest CPU and disk priority;
  * a brake watches each printing Klipper's move buffer and freezes the
    slicer (SIGSTOP) until the buffer refills;
  * the finished file goes to the SD card in small synced pieces, at a
    gentle rate, also with the brake.
With nothing printing, everything runs at full speed as before.
"""

import json
import os
import shutil
import signal
import threading
import time
import urllib.request

HOME = os.path.expanduser("~")
PRINTERS_FILE = os.path.join(HOME, "printer_data", "studio_printers.json")

LOW_BUFFER = 0.7        # s of queued moves: below this, freeze the slicer
RESUME_BUFFER = 1.0     # s: let it run again once back above this
MAX_FREEZE = 3.0        # s: never hold the slicer longer than this in one go
COPY_CHUNK = 1 << 20    # bytes per synced write to the SD card
COPY_RATE = 4 << 20     # bytes per second while printing
IDLE_RATE = 8 << 20     # bytes per second otherwise (a print may start any moment)


def _ports():
    try:
        with open(PRINTERS_FILE) as f:
            ports = [int(p.get("port") or 7125) for p in json.load(f) if isinstance(p, dict)]
    except (OSError, ValueError, TypeError):
        ports = []
    return ports or [7125]


def _query(port, objs):
    url = "http://127.0.0.1:%d/printer/objects/query?%s" % (port, objs)
    with urllib.request.urlopen(url, timeout=2) as r:
        return json.load(r)["result"]["status"]


def printing_ports():
    """Ports of the printers that are printing or paused right now."""
    out = []
    for port in _ports():
        try:
            st = _query(port, "print_stats=state")["print_stats"]["state"]
        except Exception:
            continue
        if st in ("printing", "paused"):
            out.append(port)
    return out


def lowest_buffer(ports):
    """Seconds of moves queued ahead, the smallest over these printers (None if unknown)."""
    low = None
    for port in ports:
        try:
            th = _query(port, "toolhead=print_time,estimated_print_time")["toolhead"]
            buf = float(th["print_time"]) - float(th["estimated_print_time"])
        except Exception:
            continue
        low = buf if low is None else min(low, buf)
    return low


def slicer_command(cmd, busy):
    """Wrap the slicer command line: gentle while a print runs."""
    if not busy:
        return ["nice", "-n", "15"] + cmd
    pre = ["nice", "-n", "19"]
    if shutil.which("ionice"):
        pre = ["ionice", "-c", "3"] + pre
    if shutil.which("taskset") and (os.cpu_count() or 1) >= 4:
        pre = ["taskset", "-c", "2,3"] + pre
    return pre + cmd


def be_gentle():
    """Lower this thread's own CPU priority (post-processing big G-code)."""
    try:
        os.setpriority(os.PRIO_PROCESS, threading.get_native_id(), 19)
    except (OSError, AttributeError):
        pass


class Brake:
    """Freezes a process while a printing Klipper's move buffer runs low."""

    def __init__(self, proc, ports):
        self.proc, self.ports = proc, ports
        self.stop = threading.Event()
        self.frozen_s = 0.0
        self.t = threading.Thread(target=self.run, daemon=True)

    def __enter__(self):
        if self.ports:
            self.t.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        if self.t.is_alive():
            self.t.join(timeout=3)
        self._signal(signal.SIGCONT)

    def _signal(self, sig):
        try:
            self.proc.send_signal(sig)
        except (OSError, ProcessLookupError):
            pass

    def run(self):
        while not self.stop.wait(0.25) and self.proc.poll() is None:
            buf = lowest_buffer(self.ports)
            if buf is None or buf >= LOW_BUFFER:
                continue
            self._signal(signal.SIGSTOP)
            t0 = time.monotonic()
            while not self.stop.is_set() and time.monotonic() - t0 < MAX_FREEZE:
                time.sleep(0.2)
                b = lowest_buffer(self.ports)
                if b is None or b >= RESUME_BUFFER:
                    break
            self._signal(signal.SIGCONT)
            self.frozen_s += time.monotonic() - t0


def gentle_copy(src, dst, busy):
    """Copy src to dst in 1 MB synced pieces (never one big burst: on
    2026-12-08 a print started seconds after a 53 MB file landed at full speed
    and stopped with "Timer too close"). ~8 MB/s, or ~4 MB/s while printing
    and pausing whenever a printer's move buffer is low. Then remove src."""
    rate = COPY_RATE if busy else IDLE_RATE
    tmp = dst + ".part"
    try:
        with open(src, "rb") as a, open(tmp, "wb") as b:
            t0, done = time.monotonic(), 0
            while True:
                chunk = a.read(COPY_CHUNK)
                if not chunk:
                    break
                b.write(chunk)
                b.flush()
                getattr(os, "fdatasync", os.fsync)(b.fileno())
                done += len(chunk)
                ahead = done / rate - (time.monotonic() - t0)
                if ahead > 0:
                    time.sleep(ahead)
                waited = 0.0
                while busy and waited < MAX_FREEZE:
                    buf = lowest_buffer(busy)
                    if buf is None or buf >= RESUME_BUFFER:
                        break
                    time.sleep(0.2)
                    waited += 0.2
        os.replace(tmp, dst)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    os.remove(src)
