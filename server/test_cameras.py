"""Printer cameras: finding them by USB port, picking one per printer, keeping
a streamer going for each.
Run:  python3 server/test_cameras.py   (uses a throwaway home folder)"""
import json
import os
import sys
import tempfile

home = tempfile.mkdtemp(prefix="studio-test-")
os.environ["HOME"] = home
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cameras  # noqa: E402
import studio_server as S  # noqa: E402

fails = []


def check(ok, what, got=None):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else "  -> %r" % (got,)))
    if not ok:
        fails.append(what)


def raises(fn, what):
    try:
        fn()
        check(False, what, "no error")
    except ValueError:
        check(True, what)


# finding cameras: only each camera's first capture node, known by its USB port
byp = os.path.join(home, "by-path")
os.makedirs(byp)
for n in ("platform-fd500000.pcie-pci-0000:01:00.0-usb-0:1.2:1.0-video-index0",
          "platform-fd500000.pcie-pci-0000:01:00.0-usb-0:1.2:1.0-video-index1",
          "platform-fd500000.pcie-pci-0000:01:00.0-usbv2-0:1.2:1.0-video-index0",
          "platform-fd500000.pcie-pci-0000:01:00.0-usb-0:1.1.3:1.0-video-index0",
          "platform-fe00b840.mailbox-video-index0"):
    open(os.path.join(byp, n), "w").close()
found = cameras.find(byp)
check([c["port"] for c in found] == ["1.1.3", "1.2"], "one entry per camera, by USB port", found)
check(cameras.stream_port("2") == 8102 and cameras.stream_port("x") is None, "printer 2 streams on 8102")

# picking a camera per printer
data = os.path.join(home, "printer_data")
os.makedirs(data)
with open(os.path.join(data, "studio_printers.json"), "w") as f:
    json.dump([{"id": "1", "name": "Ender 1", "prefix": ""}, {"id": "2", "name": "Ender 2", "prefix": "/p2"}], f)
check("camera" not in S.printer_settings("2"), "no camera until one is picked")
S.save_printer_settings("2", {"feed": "bowden"})
S.save_printer_settings("2", {"camera": "1.2"})
check(S.printer_settings("2").get("camera") == "1.2", "printer 2 keeps its camera")
check(S.printer_settings("2")["feed"] == "bowden", "picking a camera keeps the feed")
check(S.wanted_cameras() == {"2": "1.2"}, "only printer 2 wants a stream", S.wanted_cameras())
raises(lambda: S.save_printer_settings("1", {"camera": "../../etc"}), "a camera must be a USB port")
S.save_printer_settings("1", {"camera": "1.2"})
check(S.wanted_cameras() == {"1": "1.2"}, "a camera picked for another printer moves there", S.wanted_cameras())
S.save_printer_settings("1", {"camera": None})
check(S.wanted_cameras() == {}, "No camera clears it")


# the keeper starts, keeps and stops streamers
class Proc:
    def __init__(self):
        self.done = None

    def poll(self):
        return self.done

    def terminate(self):
        self.done = 0

    def wait(self, t=None):
        return 0


plugged = [{"port": "1.2", "device": "/dev/cam-a", "name": "A"}]
want = {"2": "1.2"}
started = []
k = cameras.Keeper(lambda: want, finder=lambda: plugged, binary="/bin/true")
k.launch = lambda dev, port: started.append((dev, port)) or Proc()
k.tick()
check(started == [("/dev/cam-a", 8102)] and k.live("2"), "a streamer starts for printer 2", started)
k.tick()
check(len(started) == 1, "and is left alone while it runs")
k.procs["2"][1].done = 1
k.tick()
check(len(started) == 2 and k.live("2"), "a streamer that stopped is started again")
plugged = []
k.tick()
check(not k.live("2") and "2" not in k.procs, "pulling the camera out stops it")
plugged = [{"port": "1.2", "device": "/dev/cam-a", "name": "A"}]
want = {}
k.tick()
check(not k.procs, "no streamer for a printer with no camera picked")

print("\n%d failed" % len(fails) if fails else "\nall passed")
sys.exit(1 if fails else 0)
