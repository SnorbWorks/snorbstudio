#!/usr/bin/env python3
"""SnorbStudio office host: serve SnorbStudio from an ordinary computer (no printer).

The Pi serves SnorbStudio with nginx + studio_server.py next to Klipper. This
does the same job for a computer that has no printer: it hands out web/ and
answers the part of /studio-api/ that keeps saved work (SnorbCAD parts,
footprints, components, SnorbCAM jobs, models). It passes SnorbBurn and
SnorbCut requests on to their bridges. There is no slicing and no printer here. Like the Pi it follows master on GitHub: it looks once when it
starts and when someone presses Check now (Settings), and installs when asked.

It marks the page as an office copy (data-host="office" on <html>), and the
page then leaves SnorbPrint out. The Pi never runs this file.

  python3 deploy/office_host.py [port]        (default 80, then 8080)

Saved work goes in ~/SnorbStudio-office (or $SNORB_OFFICE_DATA).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
WEB = os.path.join(REPO, "web")
sys.path.insert(0, os.path.join(REPO, "server"))

import studio_server as ss  # noqa: E402  (the same store code the Pi runs)

DATA = os.environ.get("SNORB_OFFICE_DATA") or os.path.join(os.path.expanduser("~"), "SnorbStudio-office")
ss.MODELS = os.path.join(DATA, "models")
ss.GCODES = os.path.join(DATA, "gcodes")
ss.DESIGNS = os.path.join(DATA, "design")
ss.CAMJOBS = os.path.join(DATA, "cam")
ss.FOOTPRINTS = os.path.join(DATA, "design-footprints")
ss.COMPONENTS = os.path.join(DATA, "design-components")
ss.SETTINGS = os.path.join(DATA, "settings.json")
ss.BURN = os.path.join(DATA, "burn")
ss.BURN_TEMPLATES = os.path.join(DATA, "burn-templates")
ss.STORES.update({"designs": ss.DESIGNS, "footprints": ss.FOOTPRINTS,
                  "components": ss.COMPONENTS, "cam": ss.CAMJOBS,
                  "burn": ss.BURN, "burntemplates": ss.BURN_TEMPLATES})

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".json": "application/json", ".webmanifest": "application/manifest+json",
         ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg",
         ".svg": "image/svg+xml", ".ico": "image/x-icon", ".stl": "model/stl",
         ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8"}
# what the Pi passes on to the printer; nothing answers those here
ELSEWHERE = ("/websocket", "/printer/", "/api/", "/access/", "/machine/", "/server/")
# the parts of /studio-api/ that need the printer's Pi
PI_ONLY = ("slice", "jobs", "gcode", "calibration", "printers", "printer-settings")


# ---------------------------------------------------------------- updates from GitHub
# The office copy is a checkout of the repo that follows master, like the Pi's. Owner rule: no
# periodic checks. It looks once after starting and when someone presses Check now; it installs
# when someone presses Install now (a fast-forward only, then this program starts itself again).
BRANCH = "master"


class Updates:
    def __init__(self):
        self.lock = threading.Lock()
        self.busy = ""              # "", "checking" or "installing"
        self.error = None
        self.checked = 0
        self.behind = 0
        self.commits = []
        self.installed = 0

    def git(self, *args, timeout=120):
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
        r = subprocess.run(["git", "-C", REPO] + list(args), capture_output=True, text=True, timeout=timeout, env=env)
        if r.returncode:
            raise RuntimeError(" ".join((r.stderr or r.stdout).split())[:300] or "git %s failed" % args[0])
        return r.stdout.strip()

    def version(self):
        try:
            sha, date, subject = self.git("log", "-1", "--format=%h%x09%cI%x09%s", timeout=20).split("\t", 2)
            return {"sha": sha, "date": date, "subject": subject}
        except (RuntimeError, ValueError, OSError, subprocess.TimeoutExpired):
            return None

    def status(self):
        return {"git": os.path.isdir(os.path.join(REPO, ".git")), "version": self.version(), "behind": self.behind,
                "commits": self.commits, "checked": self.checked, "checking": self.busy == "checking",
                "installing": self.busy == "installing", "error": self.error, "installed": self.installed}

    def take(self, what):
        with self.lock:
            if self.busy:
                return False
            self.busy = what
            return True

    def check(self):
        if not self.take("checking"):
            return
        try:
            self.look()
            self.error = None
        except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            self.error = "Could not look for updates: %s" % e
        finally:
            self.busy = ""

    def look(self):
        self.git("fetch", "--quiet", "origin", BRANCH)
        self.behind = int(self.git("rev-list", "--count", "HEAD..origin/" + BRANCH))
        log = self.git("log", "-20", "--format=%h%x09%cI%x09%s", "HEAD..origin/" + BRANCH)
        self.commits = [dict(zip(("sha", "date", "subject"), l.split("\t", 2))) for l in log.splitlines() if l]
        self.checked = time.time()

    def install(self):
        """Move to what is on GitHub. True when something was installed (the caller then restarts)."""
        if not self.take("installing"):
            return False
        try:
            self.look()
            if not self.behind:
                self.error = None
                return False
            if self.git("status", "--porcelain", "--untracked-files=no"):
                raise RuntimeError("this copy has changes of its own that are not on GitHub, so it was left alone")
            self.git("merge", "--ff-only", "--quiet", "origin/" + BRANCH)
            self.behind, self.commits, self.error, self.installed = 0, [], None, time.time()
            return True
        except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
            self.error = "The update was not installed: %s" % e
            return False
        finally:
            self.busy = ""


UPDATES = Updates()


def restart_soon():
    """Start this program again, so new Python code is used too (the pages are read fresh anyway)."""
    def go():
        time.sleep(1.0)
        print("restarting after an update", flush=True)
        os.execv(sys.executable, [sys.executable, os.path.abspath(__file__)] + sys.argv[1:])
    threading.Thread(target=go, daemon=True).start()


# ---------------------------------------------------------------- SnorbBurn: the engravers
# Each laser engraver has a small bridge on its own computer (bridge/burn). This keeps the
# list of them and passes /burn-api/m/<id>/... on to the right one. A request passed on from
# here never counts as "at the machine" there, so starting a burn stays at the engraver.
MACHINES = os.path.join(DATA, "burn-machines.json")
machines_lock = threading.Lock()


def read_machines():
    try:
        with open(MACHINES) as f:
            ms = json.load(f)
        return [m for m in ms if isinstance(m, dict) and isinstance(m.get("id"), str) and isinstance(m.get("address"), str)]
    except (OSError, ValueError):
        return []


def write_machines(ms):
    with open(MACHINES + ".part", "w") as f:
        json.dump(ms, f, indent=1)
    os.replace(MACHINES + ".part", MACHINES)


def bridge(address, path, method="GET", body=None, ctype=None, timeout=6):
    """Ask one engraver's bridge; (status, content type, bytes)."""
    req = urllib.request.Request("http://%s/burn-api/%s" % (address, path), data=body, method=method)
    # say plainly that this was passed on: the bridge then never takes it for someone at the machine,
    # even when this office copy and a bridge share one computer
    req.add_header("X-Forwarded-For", "snorbstudio-office")
    if ctype:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.headers.get("Content-Type", "application/json"), r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("Content-Type", "application/json"), e.read()


def clean_address(a, port="8766"):
    a = re.sub(r"^https?://", "", str(a).strip()).split("/")[0]
    if not re.fullmatch(r"[A-Za-z0-9.\-]{1,80}(:\d{2,5})?", a):
        return None
    return a if ":" in a else a + ":" + port


# ---------------------------------------------------------------- SnorbCut: the ShopBot
# The ShopBot laptop runs its own bridge (not in this repo). Like the Pi, this copy passes
# /cut-api/... on to it. The laptop's address is private, so it is kept beside the saved work,
# never in the repo: one line in cut-bridge.txt, a computer's name or address (port 8765 unless
# given). Without that file SnorbCut just says the ShopBot isn't reachable.
CUT_BRIDGE = os.path.join(DATA, "cut-bridge.txt")


def cut_address():
    try:
        with open(CUT_BRIDGE) as f:
            lines = [l.strip() for l in f if l.strip() and not l.lstrip().startswith("#")]
    except OSError:
        return None
    return clean_address(lines[0], "8765") if lines else None


def cut_bridge(address, path, method="GET", body=None, ctype=None, timeout=30):
    """Ask the ShopBot's bridge; (status, content type, bytes)."""
    req = urllib.request.Request("http://%s/api/%s" % (address, path), data=body, method=method)
    # Owner safety rule: starting, resuming and moving happen only at the ShopBot laptop. The bridge
    # decides that itself; this header says plainly the request was passed on, so it can never be
    # taken for someone at the machine, even if this copy and the bridge ever share a computer.
    req.add_header("X-Forwarded-For", "snorbstudio-office")
    if ctype:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.headers.get("Content-Type", "application/json"), r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("Content-Type", "application/json"), e.read()


def office_name(data):
    """The office copy goes by SnorbOffice (tab, bar, home-screen icon), so it can't be mixed up
    with the printer Pi's SnorbStudio in another tab."""
    for a, b in ((b"<title>SnorbStudio</title>", b"<title>SnorbOffice</title>"),
                 (b'content="SnorbStudio"', b'content="SnorbOffice"'),
                 (b'alt="">SnorbStudio</div>', b'alt="">SnorbOffice</div>'),
                 (b"<b>SnorbStudio was updated</b>", b"<b>SnorbOffice was updated</b>"),
                 (b'"name": "SnorbStudio"', b'"name": "SnorbOffice"'),
                 (b'"short_name": "SnorbStudio"', b'"short_name": "SnorbOffice"')):
        data = data.replace(a, b)
    return data


class Office(ss.Handler):
    def cut(self, method):
        address = cut_address()
        if not address:
            return self.send_json({"ok": False, "offline": True, "message": "This copy of SnorbStudio has not been told where the ShopBot is."}, 502)
        rest = self.path[len("/cut-api/"):]
        body = self.body() if method == "POST" else None
        try:
            code, ctype, raw = cut_bridge(address, rest, method, body, self.headers.get("Content-Type"), timeout=30 if body else 8)
        except (OSError, ValueError):
            return self.send_json({"ok": False, "offline": True, "message": "The ShopBot laptop is not answering. Is it on, with the bridge running?"}, 502)
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)
        return None

    def burn(self, method):
        parts = [p for p in self.path.split("?")[0].split("/") if p][1:]
        query = self.path.split("?", 1)[1] if "?" in self.path else ""
        if parts == ["here"] and method == "GET":
            return self.send_json({"ok": True, "here": False})
        if parts == ["machines"] and method == "GET":
            out = []
            for m in read_machines():
                item = dict(m, online=False)
                try:
                    code, _, raw = bridge(m["address"], "here", timeout=1.5)
                    h = json.loads(raw)
                    if code == 200 and h.get("id") == m["id"]:
                        item.update(online=True, name=h.get("name", m.get("name")), color=h.get("color", m.get("color")))
                except (OSError, ValueError):
                    pass
                out.append(item)
            return self.send_json({"ok": True, "machines": out})
        if parts == ["machines"] and method in ("PUT", "POST"):
            try:
                address = clean_address(json.loads(self.body() or b"{}").get("address", ""))
            except (ValueError, AttributeError):
                address = None
            if not address:
                return self.send_json({"ok": False, "message": "That doesn't look like a computer's name or address."}, 400)
            try:
                code, _, raw = bridge(address, "here", timeout=4)
                h = json.loads(raw)
                if code != 200 or not h.get("here") or not h.get("id"):
                    raise ValueError("not a bridge")
            except (OSError, ValueError):
                return self.send_json({"ok": False, "message": "No SnorbBurn bridge answered at %s. Is the bridge running on that computer?" % address}, 400)
            with machines_lock:
                ms = [m for m in read_machines() if m["id"] != h["id"] and m["address"] != address]
                ms.append({"id": str(h["id"]), "name": str(h.get("name", address)), "color": str(h.get("color", "")), "address": address})
                write_machines(ms)
            return self.send_json({"ok": True, "message": "Added %s." % h.get("name", address), "id": h["id"]})
        if parts == ["announce"] and method == "POST":
            # A bridge saying "I am running" (it knows this address from its studio.txt). It is called back
            # at the address the request came from, and listed only if a bridge really answers there:
            # so nothing can be put on the list that is not a bridge on that very computer. If its
            # address has changed since last time, the entry follows it.
            m = re.search(r"(?:^|&)port=(\d{2,5})(?:&|$)", query)
            address = "%s:%s" % (self.client_address[0], m.group(1) if m else "8766")
            try:
                code, _, raw = bridge(address, "here", timeout=4)
                h = json.loads(raw)
                if code != 200 or not h.get("here") or not h.get("id"):
                    raise ValueError("not a bridge")
            except (OSError, ValueError):
                return self.send_json({"ok": False, "message": "SnorbStudio could not reach this bridge at %s (is a firewall in the way?)." % address}, 400)
            with machines_lock:
                ms = read_machines()
                mine = next((x for x in ms if x["id"] == str(h["id"])), None)
                if mine is None:
                    ms = [x for x in ms if x["address"] != address]
                    ms.append({"id": str(h["id"]), "name": str(h.get("name", address)), "color": str(h.get("color", "")), "address": address})
                    write_machines(ms)
                elif mine["address"] != address:
                    ms = [x for x in ms if x["address"] != address or x is mine]
                    mine["address"] = address
                    write_machines(ms)
            return self.send_json({"ok": True, "message": "Listed in SnorbBurn as %s." % h.get("name", address)})
        if len(parts) == 2 and parts[0] == "machines" and method == "DELETE":
            with machines_lock:
                write_machines([m for m in read_machines() if m["id"] != parts[1]])
            return self.send_json({"ok": True, "message": "Removed from the list."})
        if len(parts) >= 3 and parts[0] == "m":
            m = next((x for x in read_machines() if x["id"] == parts[1]), None)
            if not m:
                return self.send_json({"ok": False, "message": "That engraver is not in the list any more."}, 404)
            rest = "/".join(parts[2:]) + ("?" + query if query else "")
            body = self.body() if method in ("PUT", "POST") else None
            try:
                code, ctype, raw = bridge(m["address"], rest, method, body, self.headers.get("Content-Type"), timeout=30 if body else 5)
            except OSError:
                return self.send_json({"ok": False, "offline": True, "message": "%s's computer is not answering. Is it on, with the bridge running?" % m.get("name", "The engraver")}, 502)
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)
            return
        return self.send_json({"ok": False, "message": "not found"}, 404)

    def log_message(self, *a):
        pass

    def api(self):
        """The /studio-api/ call's first word, or None when this is a page request."""
        path = self.path.split("?")[0]
        if not path.startswith("/studio-api"):
            return None
        parts = self.route()
        return parts[0] if parts else ""

    def do_GET(self):
        if self.path.startswith("/burn-api/"):
            return self.burn("GET")
        if self.path.startswith("/cut-api/"):
            return self.cut("GET")
        a = self.api()
        if a is None:
            return self.page()
        if a == "host":
            return self.send_json({"mode": "office"})
        if a == "update":
            return self.send_json(UPDATES.status())
        if a in PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_GET()

    def do_HEAD(self):
        self.page(head=True)

    def do_PUT(self):
        if self.path.startswith("/burn-api/"):
            return self.burn("PUT")
        if self.api() in (None,) + PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_PUT()

    def do_DELETE(self):
        if self.path.startswith("/burn-api/"):
            return self.burn("DELETE")
        if self.api() in (None,) + PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_DELETE()

    def do_POST(self):
        if self.path.startswith("/burn-api/"):
            return self.burn("POST")
        if self.path.startswith("/cut-api/"):
            return self.cut("POST")
        parts = self.route() if self.api() == "update" else []
        if parts == ["update", "check"]:
            UPDATES.check()
            return self.send_json(UPDATES.status())
        if parts == ["update", "install"]:
            done = UPDATES.install()
            out = dict(UPDATES.status(), restarting=done)
            self.send_json(out)
            if done:
                restart_soon()
            return None
        return self.error("not on the office copy", 404)

    def page(self, head=False):
        path = self.path.split("?")[0].split("#")[0]
        if path.startswith(ELSEWHERE):
            return self.error("not on the office copy", 404)
        full = os.path.realpath(os.path.join(WEB, ss.unquote(path).lstrip("/")))
        if full != WEB and not full.startswith(WEB + os.sep):
            return self.error("not found", 404)
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            return self.error("not found", 404)
        ext = os.path.splitext(full)[1].lower()
        self.send_response(200)
        self.send_header("Content-Type", TYPES.get(ext, "application/octet-stream"))
        if ext in (".html", ".js", ".css"):
            self.send_header("Cache-Control", "no-cache")
        page = full == os.path.join(WEB, "index.html")
        if page or full == os.path.join(WEB, "manifest.webmanifest"):
            with open(full, "rb") as f:
                data = f.read()
            if page:
                data = data.replace(b"<html", b'<html data-host="office"', 1)
            data = office_name(data)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if not head:
                self.wfile.write(data)
            return
        self.send_header("Content-Length", str(os.path.getsize(full)))
        self.end_headers()
        if not head:
            with open(full, "rb") as f:
                shutil.copyfileobj(f, self.wfile)


def main():
    ports = [int(sys.argv[1])] if len(sys.argv) > 1 else [80, 8080]
    os.makedirs(DATA, exist_ok=True)
    srv = None
    for port in ports:
        try:
            srv = ThreadingHTTPServer(("0.0.0.0", port), Office)
            break
        except OSError as e:
            print("port %d: %s" % (port, e), flush=True)
    if not srv:
        sys.exit(1)
    srv.slicer_version = "none"
    print("SnorbStudio office host on port %d, saved work in %s" % (srv.server_address[1], DATA), flush=True)
    # one look for updates after starting (never on a timer)
    threading.Timer(20, UPDATES.check).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
