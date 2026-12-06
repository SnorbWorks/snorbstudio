"""SnorbStudio self-updater: follows the GitHub repo the Pi's copy came from.

The Pi keeps a git checkout (~/snorbstudio, with ~/studio pointing at it).
It looks for updates once per start-up, after the printer services have
settled (and when asked: the page's "Check now", or push.sh).  When there
are new commits and the printer is idle (not printing, heaters off, not
slicing) it fast-forwards
and runs deploy/install.sh in its own systemd unit, so restarting
this service doesn't kill the install.  install.sh checks the result and
rolls back to the previous commit if SnorbStudio or Klipper won't start.

Publishing an update = push to the repo's master branch.
"""
import json
import os
import pwd
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request

HOME = os.path.expanduser("~")
REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
BRANCH = "master"
DATA = os.path.join(HOME, "printer_data")
SETTINGS = os.path.join(DATA, "studio_settings.json")
LAST_RESULT = os.path.join(DATA, "studio_update.json")    # written by install.sh
LOG = os.path.join(DATA, "logs", "studio_update.log")
MOONRAKER = "http://127.0.0.1:7125"
SERVICES = ["klipper", "moonraker", "nginx", "snorbstudio"]
STABLE_FOR = 60              # services must stay up this long before checking
STABLE_MAX = 15 * 60         # ...but check anyway after this long
FETCH_TRIES = 10             # Wi-Fi can come up late: retry a failed fetch
FETCH_RETRY = 60
POLL = 600                   # look for an idle moment to install


class UpdateError(Exception):
    pass


def git(*args, timeout=60):
    r = subprocess.run(["git", "-C", REPO] + list(args), capture_output=True,
                       text=True, timeout=timeout)
    if r.returncode:
        msg = " ".join((r.stderr or r.stdout).split())
        raise UpdateError(msg[:300] or "git %s failed" % args[0])
    return r.stdout.strip()


def moonraker(path, base=MOONRAKER):
    with urllib.request.urlopen(base + path, timeout=5) as r:
        return json.load(r)["result"]


def printer_ports():
    """Every printer's Moonraker port (studio_printers.json; 7125 alone without it)."""
    try:
        with open(os.path.join(DATA, "studio_printers.json")) as f:
            ports = [int(p.get("port") or 7125) for p in json.load(f) if isinstance(p, dict)]
    except (OSError, ValueError, TypeError):
        ports = []
    return ports or [7125]


class Updater:
    def __init__(self, slicing):
        self.slicing = slicing            # () -> True while a slice job runs
        self.lock = threading.Lock()
        self.checking = self.installing = False
        self.error = None
        self.checked = 0
        self.behind = 0
        self.commits = []
        self.startup = "waiting"      # waiting -> checking -> done

    # ------------------------------------------------------------ state
    @property
    def is_git(self):
        return os.path.isdir(os.path.join(REPO, ".git"))

    def settings(self):
        try:
            with open(SETTINGS) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    @property
    def auto(self):
        return self.settings().get("auto_update", True)

    def set_auto(self, on):
        s = self.settings()
        s["auto_update"] = bool(on)
        tmp = SETTINGS + ".tmp"
        with open(tmp, "w") as f:
            json.dump(s, f)
        os.replace(tmp, SETTINGS)

    def version(self):
        try:
            sha, date, subject = git("log", "-1", "--format=%h%x09%cI%x09%s").split("\t", 2)
            return {"sha": sha, "date": date, "subject": subject}
        except (UpdateError, ValueError, OSError):
            return None

    def status(self):
        try:
            with open(LAST_RESULT) as f:
                last = json.load(f)
        except (OSError, ValueError):
            last = None
        url = None
        if self.is_git:
            try:
                url = git("remote", "get-url", "origin")
            except UpdateError:
                pass
        return {"git": self.is_git, "repo": url, "version": self.version(),
                "behind": self.behind, "commits": self.commits,
                "checked": self.checked, "checking": self.checking,
                "installing": self.installing, "error": self.error,
                "startup": self.startup,
                "auto": self.auto, "last": last}

    # ------------------------------------------------------------ check
    def check(self):
        if not self.is_git:
            raise UpdateError("This copy wasn't installed from GitHub, so it can't update itself.")
        with self.lock:
            if self.checking or self.installing:
                return
            self.checking = True
        try:
            git("fetch", "--quiet", "origin", BRANCH, timeout=120)
            self.behind = int(git("rev-list", "--count", "HEAD..origin/" + BRANCH))
            log = git("log", "-20", "--format=%h%x09%cI%x09%s", "HEAD..origin/" + BRANCH)
            self.commits = [dict(zip(("sha", "date", "subject"), l.split("\t", 2)))
                            for l in log.splitlines() if l]
            self.error = None
        except (UpdateError, subprocess.TimeoutExpired, OSError) as e:
            self.error = "Couldn't check for updates: %s" % e
        finally:
            self.checked = time.time()
            self.checking = False

    # ------------------------------------------------------------ install
    def printer_idle(self, strict):
        """strict (automatic installs): also wait for the heaters to be off,
        so nobody is mid-preheat or loading filament."""
        if self.slicing():
            return False, "a slice is running"
        # every printer on this Pi must be idle (an update restarts their services)
        many = len(printer_ports()) > 1
        for n, port in enumerate(printer_ports(), 1):
            who = " on printer %d" % n if many else ""
            base = "http://127.0.0.1:%d" % port
            try:
                info = moonraker("/printer/info", base)
            except Exception:
                # Moonraker down: nothing can be printing, but only a person
                # should decide to update in that state.
                if strict:
                    return False, "can't reach Moonraker%s" % who
                continue
            if info.get("state") != "ready":
                continue
            try:
                st = moonraker("/printer/objects/query?print_stats=state"
                               "&extruder=target&heater_bed=target", base)["status"]
            except Exception:
                return False, "can't read the printer state%s" % who
            if st.get("print_stats", {}).get("state") in ("printing", "paused"):
                return False, "a print is running%s" % who
            if strict and (st.get("extruder", {}).get("target") or
                           st.get("heater_bed", {}).get("target")):
                return False, "the heaters are on%s" % who
        return True, ""

    def install(self, manual=False):
        ok, why = self.printer_idle(strict=not manual)
        if not ok:
            raise UpdateError("Not now - %s." % why)
        with self.lock:
            if self.installing:
                raise UpdateError("Already updating.")
            self.installing = True
        try:
            if git("status", "--porcelain", "--untracked-files=no"):
                raise UpdateError("The Pi's copy has local edits - they'd be overwritten, so it won't update.")
            if not int(git("rev-list", "--count", "HEAD..origin/" + BRANCH)):
                raise UpdateError("Already up to date.")
            prev = git("rev-parse", "HEAD")
            git("merge", "--ff-only", "--quiet", "origin/" + BRANCH)
            # Run a copy of install.sh: the rollback rewrites the checkout,
            # and a shell script being edited while it runs misbehaves.
            fd, script = tempfile.mkstemp(prefix="snorbstudio-install-", suffix=".sh")
            os.close(fd)
            shutil.copy(os.path.join(REPO, "deploy", "install.sh"), script)
            os.makedirs(os.path.dirname(LOG), exist_ok=True)
            with open(LOG, "a") as f:
                f.write("\n==== %s update %s -> %s\n" % (
                    time.strftime("%Y-%m-%d %H:%M:%S"), prev[:7], git("rev-parse", "--short", "HEAD")))
            user = pwd.getpwuid(os.getuid()).pw_name
            cmd = ["sudo", "-n", "systemd-run", "--quiet", "--collect",
                   "--unit=snorbstudio-update-%d" % int(time.time()),
                   "-p", "User=" + user,
                   "-p", "StandardOutput=append:" + LOG,
                   "-p", "StandardError=append:" + LOG,
                   "--setenv=REPO=" + REPO, "--setenv=PREV=" + prev,
                   "/bin/sh", script]
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
            if r.returncode:
                git("reset", "--hard", "--quiet", prev)
                raise UpdateError("Couldn't start the installer: %s" % (r.stderr.strip() or r.returncode))
            self.behind, self.commits = 0, []
            # install.sh restarts this service; until then report "installing".
        except Exception:
            self.installing = False
            raise

    def known_bad(self):
        """The waiting update already failed and was rolled back: don't
        retry it on its own (a newer push, or Install now, still works)."""
        try:
            with open(LAST_RESULT) as f:
                bad = json.load(f).get("bad")
            return bool(bad) and git("rev-parse", "origin/" + BRANCH).startswith(bad)
        except (OSError, ValueError, UpdateError):
            return False

    # ------------------------------------------------------------ loop
    def services_stable(self):
        """Every printer service is running (not starting or restarting)
        and Klipper has finished starting up (ready, or stopped with an
        error such as the printer being switched off)."""
        r = subprocess.run(["systemctl", "is-active"] + SERVICES,
                           capture_output=True, text=True)
        if r.returncode:
            return False
        try:
            return moonraker("/printer/info").get("state") != "startup"
        except Exception:
            return False

    def wait_until_stable(self):
        start, since = time.time(), None
        while time.time() - start < STABLE_MAX:
            if self.services_stable():
                since = since or time.time()
                if time.time() - since >= STABLE_FOR:
                    return
            else:
                since = None
            time.sleep(5)

    def startup_check(self):
        self.wait_until_stable()
        self.startup = "checking"
        for _ in range(FETCH_TRIES):
            self.check()
            if not self.error:
                break
            time.sleep(FETCH_RETRY)
        self.startup = "done"

    def run_forever(self):
        if not self.is_git:
            return
        try:
            self.startup_check()
        except Exception as e:
            self.error, self.startup = str(e), "done"
        # Wait for an idle moment to install what was found (no more
        # GitHub checks until the next start-up or a "Check now").
        while True:
            try:
                if self.behind and self.auto and not self.installing \
                        and not self.known_bad():
                    try:
                        self.install(manual=False)
                    except UpdateError as e:
                        if not str(e).startswith("Not now"):
                            self.error = str(e)   # (not idle: retry later)
            except Exception as e:        # never let the loop die
                self.error = str(e)
            time.sleep(POLL)

    def start(self):
        threading.Thread(target=self.run_forever, daemon=True).start()
