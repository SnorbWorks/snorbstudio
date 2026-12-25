"""Timelapse: stills at the chosen layers, a video once nothing prints, the
printer macros, and the Moonraker link (against a pretend Moonraker socket).
Run:  python3 server/test_timelapse.py   (uses a throwaway home folder)"""
import configparser
import json
import os
import socket
import sys
import tempfile
import threading
import time

home = tempfile.mkdtemp(prefix="studio-test-")
os.environ["HOME"] = home
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import timelapse  # noqa: E402
import studio_server as S  # noqa: E402

fails = []


def check(ok, what, got=None):
    print(("ok    " if ok else "FAIL  ") + what + ("" if ok else "  -> %r" % (got,)))
    if not ok:
        fails.append(what)


def until(fn, secs=3):
    end = time.time() + secs
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.02)
    return False


class FakeLink:
    def __init__(self, pid):
        self.id = pid
        self.state = "standby"
        self.filename = ""
        self.frames = 0
        self.sent = []

    def gcode(self, script):
        self.sent.append(script)

    def set(self, rec, state, frames=None):
        was = self.state
        self.state = state
        if frames is not None:
            self.frames = frames
        rec.changed(self, was)


base = os.path.join(home, "tl")
encoded = []


def encode(d, fps, out):
    encoded.append((sorted(os.listdir(d)), fps))
    open(out, "wb").write(b"mp4")
    return True


rec = timelapse.Recorder(lambda: [], lambda pid: 8102 if pid == "2" else None, base=base,
                         fetch=lambda port: b"jpeg-%d" % port, encode=encode)
rec.watch = lambda port, stop: stop.wait()      # no real camera here
p1, p2 = FakeLink("1"), FakeLink("2")
rec.links = {"1": p1, "2": p2}

# a print on printer 2, recording
p2.filename = "box_PLA_1h.gcode"
p2.set(rec, "printing", frames=150)
check("2" in rec.wakers, "the camera is kept awake while a print records")
p1.set(rec, "printing")
check("1" not in rec.wakers, "not for a printer that does not record")
rec.frame(p2, {"layer": 1, "total": 300, "fps": 24})
rec.frame(p2, {"layer": 3, "total": 300, "fps": 24})
rec.frame(p1, {"layer": 1, "total": 300, "fps": 24})
d2 = rec.frames_dir("2")
check(sorted(os.listdir(d2)) == ["frame_00001.jpg", "frame_00002.jpg", "info.json"], "two stills kept for printer 2", os.listdir(d2))
check(open(os.path.join(d2, "frame_00002.jpg"), "rb").read() == b"jpeg-8102", "from printer 2's camera")
check(not os.path.exists(rec.frames_dir("1")), "none for a printer with no camera")
check(rec.status("2")["recording"] == 2, "status counts the stills", rec.status("2"))

# the print ends while printer 1 still prints: the video waits
p2.set(rec, "complete")
check("2" not in rec.wakers, "the camera may slow down again")
check(p2.sent == ["_TIMELAPSE FRAMES=0"], "the timelapse is switched off at the end", p2.sent)
rec.render_waiting()
check(encoded == [] and rec.status("2")["waiting"] == 1, "no video while another printer prints")
p1.set(rec, "complete")
rec.render_waiting()
check(encoded == [(["frame_00001.jpg", "frame_00002.jpg", "info.json"], 24)], "the video is made once nothing prints", encoded)
vids = rec.videos("2")
check(len(vids) == 1 and vids[0]["name"].startswith("box_PLA_1h 20") and vids[0]["thumb"], "named after the file, with a picture", vids)
check(not [d for d in os.listdir(base) if d.startswith(".frames")], "the stills are deleted afterwards", os.listdir(base))

# stills from an earlier print are not mixed into the next one
p2.filename = "a.gcode"
p2.set(rec, "printing", frames=50)
rec.frame(p2, {"layer": 1, "total": 10, "fps": 30})
p2.filename = "b.gcode"
rec.frame(p2, {"layer": 1, "total": 10, "fps": 30})
check(rec.status("2")["recording"] == 1 and rec.status("2")["waiting"] == 1, "a new file starts its own stills", rec.status("2"))
p2.set(rec, "cancelled")
rec.render_waiting()
check(len(rec.videos("2")) == 1, "a single still makes no video (and is cleared)", rec.videos("2"))

# delete
name = rec.videos("2")[0]["name"]
try:
    rec.delete("2", "../x.mp4")
    check(False, "a name with a path is refused")
except ValueError:
    check(True, "a name with a path is refused")
rec.delete("2", name)
check(rec.videos("2") == [], "a video can be deleted")

# settings and the slice check
data = os.path.join(home, "printer_data")
os.makedirs(os.path.join(data, "gcodes"), exist_ok=True)
check(S.printer_settings("1")["timelapse"] == {"seconds": 10, "fps": 30, "park": True}, "timelapse starts at 10 s, 30 fps, parked")
S.save_printer_settings("1", {"timelapse": {"seconds": 20, "fps": 24, "park": False}})
check(S.printer_settings("1")["timelapse"] == {"seconds": 20, "fps": 24, "park": False}, "the last choice is kept")
for bad in ({"fps": 7}, {"seconds": 0}, {"seconds": "x"}):
    try:
        S.save_printer_settings("1", {"timelapse": bad})
        check(False, "refused: %r" % bad)
    except ValueError:
        check(True, "refused: %r" % bad)
open(os.path.join(data, "gcodes", "new.gcode"), "w").write("G28\nSET_PRINT_STATS_INFO CURRENT_LAYER=1\nTIMELAPSE_FRAME LAYER=1 TOTAL=5\n")
open(os.path.join(data, "gcodes", "old.gcode"), "w").write("G28\nSET_PRINT_STATS_INFO CURRENT_LAYER=1\n")
check(S.timelapse_ready("1", "new.gcode") and not S.timelapse_ready("1", "old.gcode"), "tells files sliced with the hook from older ones")
check(not S.timelapse_ready("1", "../printer_data/gcodes/new.gcode"), "no reading outside the printer's files")
ini = open(os.path.join(os.path.dirname(HERE), "profiles", "ender3.ini")).read()
check("TIMELAPSE_FRAME LAYER={layer_num + 1} TOTAL=[total_layer_count]" in ini, "every slice calls TIMELAPSE_FRAME at each layer")

# the Moonraker link, against a pretend Moonraker on a unix socket
sock_path = os.path.join(tempfile.mkdtemp(prefix="mr"), "m.sock")
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(sock_path)
srv.listen(1)
got = []
conn_box = []


def moonraker():
    c, _ = srv.accept()
    conn_box.append(c)
    buf = b""
    while True:
        chunk = c.recv(65536)
        if not chunk:
            return
        buf += chunk
        *msgs, buf = buf.split(b"\x03")
        for m in msgs:
            msg = json.loads(m)
            got.append(msg["method"])
            if msg["method"] == "printer.objects.subscribe":
                c.sendall(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": {"status": {
                    "print_stats": {"state": "printing", "filename": "x.gcode"},
                    "gcode_macro _TIMELAPSE": {"frames": 99}}}}).encode() + b"\x03")


threading.Thread(target=moonraker, daemon=True).start()
frames_seen = []


class Rec:
    def changed(self, link, was):
        pass

    def frame(self, link, params):
        frames_seen.append(params)


link = timelapse.Link("2", sock_path, Rec())
link.start()
check(until(lambda: "printer.objects.subscribe" in got), "the link identifies, registers and subscribes", got)
check(got[:2] == ["server.connection.identify", "connection.register_remote_method"], "in that order", got)
check(until(lambda: link.state == "printing" and link.frames == 99 and link.filename == "x.gcode"), "and reads the print's state", (link.state, link.frames))
conn_box[0].sendall(json.dumps({"jsonrpc": "2.0", "method": "timelapse_frame", "params": {"layer": 4, "total": 9, "fps": 30}}).encode() + b"\x03")
check(until(lambda: frames_seen == [{"layer": 4, "total": 9, "fps": 30}]), "the printer's call reaches the recorder", frames_seen)
conn_box[0].sendall(json.dumps({"jsonrpc": "2.0", "method": "notify_status_update", "params": [{"print_stats": {"state": "complete"}}, 1.0]}).encode() + b"\x03")
check(until(lambda: link.state == "complete"), "and follows the print's state")

# the printer macros (rendered the way Klipper does, when Jinja2 is here)
try:
    import jinja2
except ImportError:
    jinja2 = None
if jinja2 is None:
    print("skip  macros (no Jinja2 here; the Pi's klippy-env has it)")
else:
    from types import SimpleNamespace as NS
    cp = configparser.RawConfigParser(strict=False, comment_prefixes=("#", ";"))
    cp.read(os.path.join(os.path.dirname(HERE), "deploy", "studio_macros.cfg"))
    env = jinja2.Environment("{%", "%}", "{", "}")
    calls = []

    def render(name, params, tl):
        printer = {"gcode_macro _TIMELAPSE": tl,
                   "gcode_move": {"gcode_position": NS(x=100.0, y=80.0, z=12.2, e=55.0)},
                   "toolhead": {"axis_maximum": {"x": 235.0, "y": 235.0, "z": 250.0}}}
        out = env.from_string(cp.get("gcode_macro " + name, "gcode")).render(
            params=params, printer=printer,
            action_call_remote_method=lambda m, **k: calls.append((m, k)) or "")
        return [l.strip() for l in out.splitlines() if l.strip()]

    tl = {"frames": 100, "fps": 30, "park": 1, "retract": 1.0}
    shot = [n for n in range(1, 251) if render("TIMELAPSE_FRAME", {"LAYER": str(n), "TOTAL": "250"}, tl)]
    check(shot[:3] == [1, 4, 7] and shot[-1] == 250 and len(shot) == 84, "100 stills over 250 layers: every 3rd layer and the last", shot[:5])
    g = render("TIMELAPSE_FRAME", {"LAYER": "4", "TOTAL": "250"}, tl)
    check(g.index("M400") < g.index("_TIMELAPSE_SHOOT LAYER=4 TOTAL=250") < g.index("G1 X100.0 Y80.0 F9000"), "parks, waits, shoots, goes back", g)
    check(g[1:3] == ["M83", "G1 E-1.0 F2400"] and "G1 E1.0 F2400" in g, "pulls the filament back and pushes it again")
    check(g[0].startswith("SAVE_GCODE_STATE") and g[-1].startswith("RESTORE_GCODE_STATE"), "leaves the print's own modes as they were")
    check(render("TIMELAPSE_FRAME", {"LAYER": "4", "TOTAL": "250"}, dict(tl, park=0)) == ["_TIMELAPSE_SHOOT LAYER=4 TOTAL=250"], "no parking: just the still")
    check(render("TIMELAPSE_FRAME", {"LAYER": "1", "TOTAL": "250"}, dict(tl, frames=0)) == [], "off: nothing at all")
    check(render("TIMELAPSE_FRAME", {"LAYER": "2", "TOTAL": "10"}, dict(tl, frames=300)) != [], "fewer layers than stills: every layer")
    render("_TIMELAPSE_SHOOT", {"LAYER": "4", "TOTAL": "250"}, tl)
    check(calls == [("timelapse_frame", {"layer": 4, "total": 250, "fps": 30})], "the still is asked for by remote call", calls)
    check("_TIMELAPSE FRAMES=0" in cp.get("gcode_macro PRINT_END", "gcode"), "PRINT_END switches it off")

print("\n%d failed" % len(fails) if fails else "\nall passed")
sys.exit(1 if fails else 0)
