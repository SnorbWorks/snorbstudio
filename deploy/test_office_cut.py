"""The office copy's SnorbCut relay, tried against a pretend ShopBot bridge.

  python3 deploy/test_office_cut.py

The pretend bridge keeps the real one's rule: a request counts as "at the machine" only when it
comes from the same computer AND was not passed on. Everything runs on this computer, so the only
thing that keeps Start away is the office copy saying it passed the request on. That is the test.
"""
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA = tempfile.mkdtemp(prefix="snorb-office-test-")
os.environ["SNORB_OFFICE_DATA"] = DATA
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import office_host as oh  # noqa: E402

seen = []


class PretendBridge(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def answer(self, method):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b""
        local = self.client_address[0] in ("127.0.0.1", "::1") and not any(k.lower().startswith(("x-forwarded", "forwarded")) for k in self.headers.keys())
        path = self.path.split("?")[0]
        seen.append((method, self.path, body, local))
        code, out = 200, {"ok": True}
        if path == "/api/status":
            out = {"local": local, "x": 1.5}
        elif path in ("/api/run", "/api/resume", "/api/command", "/api/home") and not local:
            code, out = 403, {"ok": False, "message": "Only at the ShopBot laptop."}
        elif path == "/api/nothing":
            code, out = 404, {"ok": False}
        raw = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.answer("GET")

    def do_POST(self):
        self.answer("POST")


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def call(base, path, method="GET", body=None):
    req = urllib.request.Request(base + path, data=body, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


count = 0


def check(cond, label):
    global count
    if not cond:
        raise SystemExit("FAILED: " + label)
    count += 1
    print("ok  " + label)


bridge = serve(PretendBridge)
office = serve(oh.Office)
BASE = "http://127.0.0.1:%d" % office.server_address[1]
direct = "http://127.0.0.1:%d" % bridge.server_address[1]

# nobody has said where the ShopBot is
code, out = call(BASE, "/cut-api/status")
check(code == 502 and out.get("offline"), "no cut-bridge.txt: SnorbCut is told the ShopBot isn't reachable")

with open(oh.CUT_BRIDGE, "w") as f:
    f.write("# the ShopBot laptop\n127.0.0.1:%d\n" % bridge.server_address[1])

check(call(direct, "/api/status")[1]["local"] is True, "the pretend bridge takes a direct call from this computer as at the machine")
code, out = call(BASE, "/cut-api/status")
check(code == 200 and out["x"] == 1.5, "status comes through")
check(out["local"] is False, "passed on by the office copy = not at the machine")
check(seen[-1][1] == "/api/status", "/cut-api/status reaches the bridge as /api/status")

code, out = call(BASE, "/cut-api/plan?name=my%20job", "POST", b"PLAN TEXT")
check(code == 200 and seen[-1][:3] == ("POST", "/api/plan?name=my%20job", b"PLAN TEXT"), "a sent plan arrives whole, name and all")
check(call(BASE, "/cut-api/pause", "POST", b"")[0] == 200, "Pause works from the office copy")
check(call(BASE, "/cut-api/stop", "POST", b"")[0] == 200, "Stop works from the office copy")
for p in ("run", "resume", "command", "home"):
    code, out = call(BASE, "/cut-api/" + p, "POST", b"x")
    check(code == 403 and seen[-1][3] is False, "%s is refused through the office copy" % p)
check(call(BASE, "/cut-api/nothing")[0] == 404, "the bridge's own errors come back as they are")

bridge.shutdown()
bridge.server_close()
code, out = call(BASE, "/cut-api/status")
check(code == 502 and out.get("offline"), "laptop off: says so, does not hang")

with open(oh.CUT_BRIDGE, "w") as f:
    f.write("not an address!\n")
check(call(BASE, "/cut-api/status")[0] == 502, "a nonsense address is not used")
check(oh.clean_address("laptop") == "laptop:8766" and oh.clean_address("laptop", "8765") == "laptop:8765", "engravers keep port 8766; the ShopBot gets 8765")
print("\nall %d checks passed" % count)
