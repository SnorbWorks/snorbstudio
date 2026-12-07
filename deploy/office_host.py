#!/usr/bin/env python3
"""SnorbStudio office host: serve SnorbStudio from an ordinary computer (no printer).

The Pi serves SnorbStudio with nginx + studio_server.py next to Klipper. This
does the same job for a computer that has no printer: it hands out web/ and
answers the part of /studio-api/ that keeps saved work (SnorbCAD parts,
footprints, components, SnorbCAM jobs, models). There is no slicing, no
updater and no printer here.

It marks the page as an office copy (data-host="office" on <html>), and the
page then leaves SnorbPrint out. The Pi never runs this file.

  python3 deploy/office_host.py [port]        (default 80, then 8080)

Saved work goes in ~/SnorbStudio-office (or $SNORB_OFFICE_DATA).
"""
import os
import shutil
import sys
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
ss.STORES.update({"designs": ss.DESIGNS, "footprints": ss.FOOTPRINTS,
                  "components": ss.COMPONENTS, "cam": ss.CAMJOBS})

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".json": "application/json", ".webmanifest": "application/manifest+json",
         ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg",
         ".svg": "image/svg+xml", ".ico": "image/x-icon", ".stl": "model/stl",
         ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8"}
# what the Pi passes on to the printer or the ShopBot; nothing answers those here
ELSEWHERE = ("/websocket", "/printer/", "/api/", "/access/", "/machine/", "/server/", "/cut-api/")
# the parts of /studio-api/ that need the printer's Pi
PI_ONLY = ("update", "slice", "jobs", "gcode", "calibration", "printers")


class Office(ss.Handler):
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
        a = self.api()
        if a is None:
            return self.page()
        if a == "host":
            return self.send_json({"mode": "office"})
        if a in PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_GET()

    def do_HEAD(self):
        self.page(head=True)

    def do_PUT(self):
        if self.api() in (None,) + PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_PUT()

    def do_DELETE(self):
        if self.api() in (None,) + PI_ONLY:
            return self.error("not on the office copy", 404)
        return super().do_DELETE()

    def do_POST(self):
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
        if full == os.path.join(WEB, "index.html"):
            with open(full, "rb") as f:
                data = f.read().replace(b"<html", b'<html data-host="office"', 1)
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
    srv.serve_forever()


if __name__ == "__main__":
    main()
