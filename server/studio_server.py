#!/usr/bin/env python3
"""SnorbStudio helper: model library + slicing (PrusaSlicer CLI) for the web UI.

Everything printer-related goes straight from the browser to Moonraker; this
only does what Moonraker can't: keep the original model files and slice.

Listens on 127.0.0.1:8091; nginx exposes it as /studio-api/.

  GET    /studio-api/info                 slicer version, presets
  GET    /studio-api/printer-settings/<id>   one printer's own setup (feed, last print
  PUT    /studio-api/printer-settings/<id>   settings, filament edits); PUT merges
  GET    /studio-api/models               model library
  PUT    /studio-api/models/<name>        store a model (raw body); a name
                                           already used by a different model or
                                           design gets " (2)" etc. unless ?replace=1
  GET    /studio-api/models/<name>        fetch a model
  DELETE /studio-api/models/<name>
  POST   /studio-api/slice                start a slice job (see read_slice_body)
  GET    /studio-api/jobs/<id>            job progress / result
  POST   /studio-api/jobs/<id>/cancel
  GET    /studio-api/update               version + update status
  POST   /studio-api/update/check         look for updates now
  POST   /studio-api/update/install       install the waiting update now
  POST   /studio-api/update/auto          {"auto": true|false}
  GET    /studio-api/designs              saved Design-tab projects
  GET    /studio-api/designs/<name>.json  one project
  PUT    /studio-api/designs/<name>.json  save one (JSON body); 409 if the name
                                           is already used, unless ?replace=1
  DELETE /studio-api/designs/<name>.json
  GET/PUT/DELETE /studio-api/cam[/<name>.json]   SnorbCAM jobs, the same way
  GET/PUT/DELETE /studio-api/footprints[/<name>.json]   SnorbCAD footprints (Save › Footprints)
  GET/PUT/DELETE /studio-api/components[/<name>.json]   SnorbCAD components (Save › Components)
  GET    /studio-api/calibration/size     saved size calibrations, per filament
  POST   /studio-api/calibration/size     {"material", "measured", "save"}: work out
                                          (and save) the size corrections
  DELETE /studio-api/calibration/size/<material>
  POST   /studio-api/calibration/size_test {"material"}: slice the test plate
  GET/PUT /studio-api/settings            {"apps": {id: shown?}}: the gear's choice of apps
  GET    /studio-api/cameras              cameras plugged in + which printer has which
                                          (a printer's camera is "camera" in printer-settings)
  GET    /studio-api/timelapse/<id>       a printer's timelapse videos + what is recording
  DELETE /studio-api/timelapse/<id>/<name.mp4>
  GET    /studio-api/timelapse-check?printer=<id>&file=<path>   {"ready"}: was the file
                                          sliced with the timelapse hook
"""
import base64
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import sizecal
import slicelimit
import cameras
import timelapse
import updater

HOME = os.path.expanduser("~")
GCODES = os.path.join(HOME, "printer_data", "gcodes")


def printers():
    """The printers this Pi drives, from ~/printer_data/studio_printers.json:
    [{"id": "1", "name": "...", "prefix": "", "data": "~/printer_data",
    "port": 7125}, ...].  Printer 1 is always the main printer_data; with no
    file there is just that one."""
    one = {"id": "1", "name": "Printer", "prefix": "", "data": "~/printer_data", "port": 7125}
    try:
        with open(os.path.join(HOME, "printer_data", "studio_printers.json")) as f:
            got = [p for p in json.load(f) if isinstance(p, dict) and p.get("id")]
    except (OSError, ValueError):
        got = []
    return got or [one]


def gcodes_dir(printer_id=None):
    """Where a printer's G-code files live (printer 1 when not given)."""
    for p in printers():
        if str(p["id"]) == str(printer_id or "1"):
            return os.path.join(os.path.expanduser(p.get("data") or "~/printer_data"), "gcodes")
    raise ValueError("unknown printer")
MODELS = os.path.join(HOME, "printer_data", "models")
HERE = os.path.dirname(os.path.abspath(__file__))
PROFILES = os.path.join(os.path.dirname(HERE), "profiles")
SLICER = shutil.which("prusa-slicer") or "/usr/bin/prusa-slicer"
MODEL_EXT = (".stl", ".3mf", ".obj")
DESIGNS = os.path.join(HOME, "printer_data", "design")
CAMJOBS = os.path.join(HOME, "printer_data", "cam")
FOOTPRINTS = os.path.join(HOME, "printer_data", "design-footprints")
COMPONENTS = os.path.join(HOME, "printer_data", "design-components")
# Settings (the gear in the top bar): which apps this copy of SnorbStudio shows
SETTINGS = os.path.join(HOME, "printer_data", "studio-settings.json")


def clean_apps(apps):
    """{app id: shown?}; the page knows the apps, this only keeps the choice."""
    if not isinstance(apps, dict):
        return {}
    return {k: v for k, v in list(apps.items())[:40]
            if isinstance(k, str) and re.fullmatch(r"[a-z]{1,20}", k) and isinstance(v, bool)}


def read_settings():
    apps = {}
    try:
        with open(SETTINGS) as f:
            apps = clean_apps(json.load(f).get("apps"))
    except (OSError, ValueError, AttributeError):
        pass
    return {"apps": apps}


# JSON stores: SnorbCAD parts, SnorbCAD footprints the owner saved, SnorbCAM jobs
SIZE_CAL = sizecal.Store(os.path.join(HOME, "printer_data", "size_calibration.json"))


def known_printer(printer_id):
    """The id as a string if this Pi has that printer, else "1"."""
    pid = str(printer_id or "1")
    return pid if any(str(p["id"]) == pid for p in printers()) else "1"


def size_cal(printer_id=None):
    """A printer's own size calibrations.  Printer 1 keeps the first file;
    another printer has its own beside it."""
    pid = known_printer(printer_id)
    if pid == "1":
        return SIZE_CAL
    return sizecal.Store(os.path.join(HOME, "printer_data",
                                      "size_calibration.printer-%s.json" % re.sub(r"[^\w-]", "_", pid)))


def size_cal_for(printer_id, material):
    """The calibration a slice uses: the printer's own for this filament, or
    printer 1's until this printer has been measured (most of the error is the
    filament shrinking, which is the same on both)."""
    return size_cal(printer_id).get(material) or SIZE_CAL.get(material)


def size_cal_all(printer_id):
    """Every filament's calibration as the pages show it; one borrowed from
    printer 1 says so ("borrowed": true)."""
    own = size_cal(printer_id).all()
    if known_printer(printer_id) == "1":
        return own
    out = {k: dict(v, borrowed=True) for k, v in SIZE_CAL.all().items() if isinstance(v, dict)}
    out.update(own)
    return out


# Each printer's own setup, kept on the Pi so every device sees the same:
#   feed    how the filament is pushed: "direct" (motor on the head, short
#           retraction) or "bowden" (motor on the frame, through a tube: long)
#   print   what the Prepare page had chosen last (quality, filament, ...)
#   edits   the owner's changes to filament presets on this printer
#   camera  the USB port of the camera watching it ("1.2"), see cameras.py
#   timelapse  the Start print box's last timelapse choice {"seconds", "fps", "park"}
PRINTER_SETTINGS = os.path.join(HOME, "printer_data", "studio_printer_settings.json")
FEEDS = ("direct", "bowden")
printer_settings_lock = threading.Lock()


def all_printer_settings():
    try:
        with open(PRINTER_SETTINGS) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def printer_settings(printer_id=None):
    got = all_printer_settings().get(known_printer(printer_id))
    got = got if isinstance(got, dict) else {}
    out = {"feed": got.get("feed") if got.get("feed") in FEEDS else "direct"}
    for k in ("print", "edits"):
        if isinstance(got.get(k), dict):
            out[k] = got[k]
    if isinstance(got.get("camera"), str) and cameras.GOOD_PORT.match(got["camera"]):
        out["camera"] = got["camera"]
    out["timelapse"] = clean_timelapse(got.get("timelapse"))
    return out


TIMELAPSE_FPS = (10, 15, 24, 30, 60)


def clean_timelapse(t, strict=False):
    """{"seconds": 1..600, "fps": one of TIMELAPSE_FPS, "park": bool}; strict raises on junk."""
    t = t if isinstance(t, dict) else {}
    out = {"seconds": 10, "fps": 30, "park": True}
    try:
        if "seconds" in t:
            sec = float(t["seconds"])
            if not 1 <= sec <= 600:
                raise ValueError
            out["seconds"] = round(sec, 1)
        if "fps" in t:
            if int(t["fps"]) not in TIMELAPSE_FPS:
                raise ValueError
            out["fps"] = int(t["fps"])
        if "park" in t:
            out["park"] = bool(t["park"])
    except (TypeError, ValueError):
        if strict:
            raise ValueError("bad timelapse")
        return {"seconds": 10, "fps": 30, "park": True}
    return out


def camera_stream_port(printer_id):
    """The ustreamer port of a printer that has a camera picked, else None."""
    return cameras.stream_port(printer_id) if str(printer_id) in wanted_cameras() else None


def timelapse_ready(printer_id, file):
    """Was this G-code file sliced with the timelapse hook (TIMELAPSE_FRAME)?"""
    root = os.path.realpath(gcodes_dir(printer_id))
    path = os.path.realpath(os.path.join(root, file))
    if not path.startswith(root + os.sep) or not os.path.isfile(path):
        return False
    with open(path, "rb") as f:
        return b"\nTIMELAPSE_FRAME " in f.read(8 << 20)


def wanted_cameras():
    """{printer id: usb port} for every printer with a camera picked."""
    out = {}
    for p in printers():
        port = printer_settings(p["id"]).get("camera")
        if port:
            out[str(p["id"])] = port
    return out


def camera_list():
    has = wanted_cameras()
    by_port = {port: pid for pid, port in has.items()}
    return {
        "cameras": [{"port": c["port"], "name": c["name"], "printer": by_port.get(c["port"])}
                    for c in cameras.find()],
        "printers": {str(p["id"]): {"camera": has.get(str(p["id"])),
                                    "live": CAMERAS.live(p["id"])} for p in printers()},
    }


def save_printer_settings(printer_id, patch):
    """Merge feed / print / edits into one printer's setup. Raises ValueError."""
    pid = str(printer_id)
    if known_printer(pid) != pid:
        raise ValueError("unknown printer")
    if not isinstance(patch, dict):
        raise ValueError("bad settings")
    with printer_settings_lock:
        data = all_printer_settings()
        cur = data.get(pid) if isinstance(data.get(pid), dict) else {}
        if "feed" in patch:
            if patch["feed"] not in FEEDS:
                raise ValueError("unknown feed")
            cur["feed"] = patch["feed"]
        if "camera" in patch:
            cam = patch["camera"] or None
            if cam is not None and not (isinstance(cam, str) and cameras.GOOD_PORT.match(cam)):
                raise ValueError("bad camera")
            if cam is None:
                cur.pop("camera", None)
            else:
                # one camera watches one printer: it moves off any other
                for other in data.values():
                    if isinstance(other, dict) and other.get("camera") == cam:
                        other.pop("camera")
                cur["camera"] = cam
        if "timelapse" in patch:
            cur["timelapse"] = clean_timelapse(patch["timelapse"], strict=True)
        for k in ("print", "edits"):
            if k in patch:
                if not isinstance(patch[k], dict) or len(json.dumps(patch[k])) > 20000:
                    raise ValueError("bad " + k)
                cur[k] = patch[k]
        data[pid] = cur
        os.makedirs(os.path.dirname(PRINTER_SETTINGS), exist_ok=True)
        with open(PRINTER_SETTINGS + ".part", "w") as f:
            json.dump(data, f, indent=1)
        os.replace(PRINTER_SETTINGS + ".part", PRINTER_SETTINGS)
    return printer_settings(pid)
# SnorbBurn keeps its own library, apart from SnorbCAD's: designs and templates
BURN = os.path.join(HOME, "printer_data", "burn")
BURN_TEMPLATES = os.path.join(HOME, "printer_data", "burn-templates")
FOLDERS_FILE = ".folders"     # in each library's own folder; no .json ending, so lists never show it
FOLDERS_MAX = 200_000


def folders_dir(store):
    """Where a library's folders are kept: the saved parts, models, footprints, components, CAM and
    SnorbBurn shelves. None for anything else."""
    if store == "models":
        return MODELS
    return STORES.get(store)


def read_folders(store):
    d = folders_dir(store)
    try:
        with open(os.path.join(d, FOLDERS_FILE)) as f:
            data = json.load(f)
        if isinstance(data, dict):
            return {"folders": data.get("folders") or [], "in": data.get("in") or {}}
    except (OSError, ValueError, TypeError):
        pass
    return {"folders": [], "in": {}}


def clean_folders(data):
    """Folders only name things: nothing on disk moves, so links, templates and plates keep working.
    Folders: id, name, parent (another folder's id or null). in: item name -> folder id."""
    if not isinstance(data, dict):
        raise ValueError("not a folder list")
    out, ids = [], set()
    for f in data.get("folders") or []:
        if not isinstance(f, dict):
            continue
        fid, name = str(f.get("id") or "")[:40], str(f.get("name") or "").strip()[:80]
        if not fid or not name or fid in ids:
            continue
        ids.add(fid)
        par = f.get("parent")
        out.append({"id": fid, "name": name, "parent": str(par)[:40] if par else None})
    for f in out:                        # a parent that is gone (or itself) puts it at the top
        if f["parent"] not in ids or f["parent"] == f["id"]:
            f["parent"] = None
    parent = {f["id"]: f["parent"] for f in out}
    for f in out:                        # and a loop (a inside b inside a) is broken at the top too
        seen, p = {f["id"]}, f["parent"]
        while p:
            if p in seen:
                f["parent"] = None
                parent[f["id"]] = None
                break
            seen.add(p)
            p = parent.get(p)
    where = {}
    for k, v in (data.get("in") or {}).items():
        if isinstance(k, str) and v in ids:
            where[k[:200]] = v
    return {"folders": out, "in": where}


STORES = {"designs": DESIGNS, "footprints": FOOTPRINTS, "components": COMPONENTS, "cam": CAMJOBS,
          "burn": BURN, "burntemplates": BURN_TEMPLATES}

# What the UI offers.  Values are PrusaSlicer config keys.
QUALITY = {
    "draft":    {"label": "Draft (0.28 mm, fast)", "layer_height": 0.28,
                 "first_layer_height": 0.28, "perimeters": 2,
                 "top_solid_layers": 3, "bottom_solid_layers": 3},
    "standard": {"label": "Standard (0.20 mm)", "layer_height": 0.2,
                 "first_layer_height": 0.2, "perimeters": 2,
                 "top_solid_layers": 4, "bottom_solid_layers": 4},
    "fine":     {"label": "Fine (0.12 mm, slow)", "layer_height": 0.12,
                 "first_layer_height": 0.2, "perimeters": 3,
                 "top_solid_layers": 7, "bottom_solid_layers": 5},
    "strong":   {"label": "Strong (0.20 mm, thick walls)", "layer_height": 0.2,
                 "first_layer_height": 0.2, "perimeters": 4,
                 "top_solid_layers": 5, "bottom_solid_layers": 5},
}
# Filament presets (direct drive extruder since 2026-11-11: short retraction).  Slicer keys are PrusaSlicer config keys; the rest:
#   A printer whose feed is "bowden" (see PRINTER_SETTINGS) gets BOWDEN_RETRACT instead of the preset's retract_length.
#   squish      default first-layer nozzle height change in mm vs. PLA
#               (+ = higher = less squish).  PRINT_START applies it with
#               SET_GCODE_OFFSET; a value saved on the printer (SAVE_VARIABLE
#               squish_<key>, from the Print page) wins over this default.
#               PLA is the reference: its "squish" is the probe Z offset.
#   speed_pct   default print speed (% of the base profile's speeds)
#   note        one line shown under the dropdown
#   tower       temperature tower range (hot -> cool, 5 degree steps)
# max_volumetric_speed (mm3/s) caps how fast the stock hotend can melt it.
MATERIAL = {
    "pla": {"label": "PLA", "squish": 0.0, "speed_pct": 100,
            "tower": (220, 190),
            "note": "The reference filament. Easy, no smell.",
            "filament_type": "PLA",
            "temperature": 205, "first_layer_temperature": 210,
            "bed_temperature": 60, "first_layer_bed_temperature": 60,
            "min_fan_speed": 100, "max_fan_speed": 100,
            "disable_fan_first_layers": 1, "retract_length": 0.8,
            "retract_speed": 35, "deretract_speed": 35,
            "max_volumetric_speed": 10, "first_layer_speed": 20},
    "pla_plus": {"label": "PLA+ / Tough PLA", "squish": 0.0, "speed_pct": 100,
            "tower": (230, 205),
            "note": "Like PLA but a bit hotter; tougher, less brittle.",
            "filament_type": "PLA",
            "temperature": 215, "first_layer_temperature": 220,
            "bed_temperature": 60, "first_layer_bed_temperature": 60,
            "min_fan_speed": 100, "max_fan_speed": 100,
            "disable_fan_first_layers": 1, "retract_length": 0.8,
            "retract_speed": 35, "deretract_speed": 35,
            "max_volumetric_speed": 10, "first_layer_speed": 20},
    "silk": {"label": "Silk PLA", "squish": 0.0, "speed_pct": 70,
            "tower": (230, 205),
            "note": "Shiny PLA. Slower and hotter keeps the shine.",
            "filament_type": "PLA",
            "temperature": 215, "first_layer_temperature": 220,
            "bed_temperature": 60, "first_layer_bed_temperature": 60,
            "min_fan_speed": 100, "max_fan_speed": 100,
            "disable_fan_first_layers": 1, "retract_length": 0.8,
            "retract_speed": 35, "deretract_speed": 35,
            "max_volumetric_speed": 8, "first_layer_speed": 20},
    "petg": {"label": "PETG", "squish": 0.05, "speed_pct": 80,
            "tower": (250, 230),
            "note": "Strong and heat-resistant. Less squish, less fan; a bit stringy.",
            "filament_type": "PETG",
            "temperature": 235, "first_layer_temperature": 240,
            "bed_temperature": 75, "first_layer_bed_temperature": 75,
            "min_fan_speed": 30, "max_fan_speed": 50,
            "disable_fan_first_layers": 3, "retract_length": 1,
            "retract_speed": 30, "deretract_speed": 25,
            # PETG oozes and sticks to the nozzle: wipe as it retracts, and keep
            # travel moves inside the part so strings don't cross open gaps
            "wipe": 1, "avoid_crossing_perimeters": 1,
            "max_volumetric_speed": 8, "first_layer_speed": 20},
    "tpu": {"label": "TPU (flexible)", "squish": 0.03, "speed_pct": 40,
            "tower": (240, 215),
            "note": "Rubbery. Prints slowly with very little retraction.",
            "filament_type": "FLEX",
            "temperature": 225, "first_layer_temperature": 230,
            "bed_temperature": 50, "first_layer_bed_temperature": 50,
            "min_fan_speed": 50, "max_fan_speed": 50,
            "disable_fan_first_layers": 1, "retract_length": 0.5,
            "retract_speed": 20, "deretract_speed": 20,
            "max_volumetric_speed": 2.5, "first_layer_speed": 15},
    "abs": {"label": "ABS / ASA", "squish": 0.0, "speed_pct": 80,
            "tower": (250, 230),
            "note": "Needs a draft-free enclosure and ventilation (fumes). Bed 100 °C.",
            "filament_type": "ABS",
            "temperature": 240, "first_layer_temperature": 245,
            "bed_temperature": 100, "first_layer_bed_temperature": 100,
            "min_fan_speed": 0, "max_fan_speed": 15,
            "disable_fan_first_layers": 3, "retract_length": 0.8,
            "retract_speed": 35, "deretract_speed": 35,
            "max_volumetric_speed": 10, "first_layer_speed": 20},
}
MATERIAL_META = ("label", "squish", "speed_pct", "note", "tower")
# Retraction through a tube (a stock Ender 3): starting points, tuned per filament on the Prepare page.
# Flexible filament stretches in the tube, so it gets little.
BOWDEN_RETRACT = {"tpu": 2.0, "petg": 5.5}
BOWDEN_RETRACT_DEFAULT = 5.0


def retract_for(key, feed):
    if feed == "bowden":
        return BOWDEN_RETRACT.get(key, BOWDEN_RETRACT_DEFAULT)
    return MATERIAL[key]["retract_length"]
SUPPORTS = {
    "none":      {"label": "No supports"},
    "auto":      {"label": "Supports everywhere"},
    "buildplate": {"label": "Supports from the bed only"},
    "tree":      {"label": "Tree supports (easy to remove)"},
}

# Advanced overrides the UI may send: key -> (type, min, max) or a list of
# allowed values.  Anything else is ignored.
ADVANCED = {
    "layer_height": (float, 0.06, 0.32),
    "perimeters": (int, 1, 10),
    "top_solid_layers": (int, 0, 30),
    "bottom_solid_layers": (int, 0, 30),
    "fill_pattern": ["gyroid", "grid", "rectilinear", "honeycomb", "cubic",
                     "lightning", "adaptivecubic", "triangles", "line"],
    "temperature": (int, 150, 250),
    "first_layer_temperature": (int, 150, 250),
    "bed_temperature": (int, 0, 100),
    "first_layer_bed_temperature": (int, 0, 100),
    "max_fan_speed": (int, 0, 100),
    "seam_position": ["aligned", "nearest", "random", "rear"],
    "ironing": (int, 0, 1),
    "fuzzy_skin": ["none", "external", "all"],
    "raft_layers": (int, 0, 6),
    "spiral_vase": (int, 0, 1),
    "retract_length": (float, 0, 10),
    "retract_lift": (float, 0, 2),
    "elefant_foot_compensation": (float, 0, 1),
    "xy_size_compensation": (float, -1, 1),
    "support_material_interface_layers": (int, 0, 6),
    "support_material_contact_distance": (float, 0, 0.5),
}
SPEED_KEYS = ["perimeter_speed", "external_perimeter_speed",
              "small_perimeter_speed", "infill_speed", "solid_infill_speed",
              "top_solid_infill_speed", "gap_fill_speed", "bridge_speed",
              "support_material_speed", "support_material_interface_speed"]
BASE_SPEEDS = {}


def base_speeds():
    """Speeds from the base profile, so a speed % can scale them."""
    if not BASE_SPEEDS:
        with open(os.path.join(PROFILES, "ender3.ini")) as f:
            for line in f:
                k, _, v = line.partition("=")
                if k.strip() in SPEED_KEYS:
                    BASE_SPEEDS[k.strip()] = float(v)
    return BASE_SPEEDS


def materials_info(feed="direct"):
    """What the UI shows about each filament preset, for a printer's feed."""
    return {k: {"label": v["label"], "note": v["note"], "squish": v["squish"],
                "speed_pct": v["speed_pct"],
                "temp": v["first_layer_temperature"],
                "nozzle": v["temperature"], "bed_print": v["bed_temperature"],
                "bed": v["first_layer_bed_temperature"],
                "fan": v["max_fan_speed"], "retract": retract_for(k, feed),
                "flow": v["max_volumetric_speed"], "tower": v["tower"]}
            for k, v in MATERIAL.items()}


def advanced_config(adv, material=None):
    cfg = {}
    for key, val in (adv or {}).items():
        spec = ADVANCED.get(key)
        if spec is None or val in ("", None):
            continue
        if isinstance(spec, list):
            if val in spec:
                cfg[key] = val
            continue
        typ, lo, hi = spec
        try:
            cfg[key] = max(lo, min(hi, typ(val)))
        except (TypeError, ValueError):
            continue
    # One nozzle temperature implies the first layer too, unless given.
    if "temperature" in cfg and "first_layer_temperature" not in cfg:
        cfg["first_layer_temperature"] = min(250, cfg["temperature"] + 5)
    if "bed_temperature" in cfg and "first_layer_bed_temperature" not in cfg:
        cfg["first_layer_bed_temperature"] = cfg["bed_temperature"]
    if "max_fan_speed" in cfg:
        cfg["min_fan_speed"] = cfg["max_fan_speed"]
    try:
        pct = float((adv or {}).get("speed_pct")
                    or (material or {}).get("speed_pct") or 100)
    except ValueError:
        pct = 100
    pct = max(30, min(200, pct))
    if pct != 100:
        for k, v in base_speeds().items():
            cfg[k] = round(v * pct / 100, 1)
    if cfg.get("spiral_vase"):
        # Vase mode needs a single wall, no top and no infill.
        cfg.update(perimeters=1, top_solid_layers=0, fill_density="0%",
                   support_material=0)
    return cfg


jobs = {}
jobs_lock = threading.Lock()


def slicing():
    return any(j["state"] in ("queued", "slicing") for j in jobs.values())


UPDATER = updater.Updater(slicing)
CAMERAS = cameras.Keeper(wanted_cameras)
TIMELAPSE = timelapse.Recorder(printers, camera_stream_port)


def safe_name(name, exts=None):
    name = os.path.basename(unquote(name)).strip()
    name = re.sub(r"[^\w.\- ()]+", "_", name)
    if not name or name.startswith("."):
        raise ValueError("bad file name")
    if exts and not name.lower().endswith(exts):
        raise ValueError("unsupported file type")
    return name


def name_taken(stem, model=None):
    """A part name is one name: the design <stem>.json and the library's
    <stem>.stl are the same part, so either one being there takes it."""
    if os.path.isfile(os.path.join(DESIGNS, stem + ".json")):
        return True
    for ext in MODEL_EXT:
        p = os.path.join(MODELS, stem + ext)
        if os.path.isfile(p) and (model is None or os.path.basename(p) != model):
            return True
    return False


def unique_path(folder, name):
    base, ext = os.path.splitext(name)
    path, n = os.path.join(folder, name), 2
    while os.path.exists(path):
        path = os.path.join(folder, "%s (%d)%s" % (base, n, ext))
        n += 1
    return path


def slicer_version():
    try:
        out = subprocess.run([SLICER, "--help"], capture_output=True,
                             text=True, timeout=30).stdout
        m = re.search(r"PrusaSlicer-([\w.+-]+)", out)
        return m.group(1) if m else "unknown"
    except Exception:
        return None


# Infill patterns PrusaSlicer accepts at 100% density.
SOLID_OK = ("rectilinear", "monotonic", "monotoniclines", "alignedrectilinear",
            "concentric", "hilbertcurve", "archimedeanchords", "octagramspiral")


def job_config(opts):
    """The per-job PrusaSlicer settings layered over profiles/ender3.ini."""
    cfg = {}
    cfg.update({k: v for k, v in QUALITY[opts.get("quality", "standard")].items()
                if k != "label"})
    key = opts.get("material", "pla")
    mat = MATERIAL[key]
    cfg.update({k: v for k, v in mat.items() if k not in MATERIAL_META})
    # this printer's own retraction (an edit on the Prepare page still wins, below)
    cfg["retract_length"] = retract_for(key, printer_settings(opts.get("printer"))["feed"])
    # PRINT_START applies the filament's first-layer squish (a value saved on
    # the printer for this filament wins over the default passed here).
    cfg["start_gcode"] = (
        "SET_PRINT_STATS_INFO TOTAL_LAYER=[total_layer_count]\\n"
        "PRINT_START BED=[first_layer_bed_temperature] "
        "HOTEND=[first_layer_temperature] MATERIAL=%s SQUISH=%.3f "
        # first layer's box, so PRINT_START can purge right next to the part
        "AREA={first_layer_print_min[0]},{first_layer_print_min[1]},"
        "{first_layer_print_max[0]},{first_layer_print_max[1]}"
        % (key, mat["squish"]))
    sup = opts.get("supports", "none")
    cfg["support_material"] = int(sup != "none")
    cfg["support_material_auto"] = 1
    cfg["support_material_buildplate_only"] = int(sup == "buildplate")
    cfg["support_material_style"] = "organic" if sup == "tree" else "snug"
    cfg["support_material_threshold"] = int(opts.get("overhang", 45))
    cfg["fill_density"] = "%d%%" % max(0, min(100, int(opts.get("infill", 15))))
    brim = float(opts.get("brim", 0))
    cfg["brim_width"] = brim
    cfg["skirts"] = 0 if brim > 0 else 1
    cfg.update(advanced_config(opts.get("advanced"), mat))
    # PrusaSlicer refuses 100% with gyroid, honeycomb, cubic... ("not supposed
    # to work at 100% density"); solid parts get the solid-capable pattern.
    if cfg["fill_density"] == "100%" and cfg.get("fill_pattern", "gyroid") not in SOLID_OK:
        cfg["fill_pattern"] = "rectilinear"
    return cfg


def add_thumbnail(gcode_path, png_b64):
    """Embed a PNG preview the way PrusaSlicer does, so Moonraker shows it."""
    png = base64.b64decode(png_b64)
    w, h = struct.unpack(">II", png[16:24])
    lines = [png_b64[i:i + 78] for i in range(0, len(png_b64), 78)]
    block = ["; thumbnail begin %dx%d %d" % (w, h, len(png_b64))]
    block += ["; " + line for line in lines]
    block += ["; thumbnail end", ";", ""]
    tmp = gcode_path + ".tmp"
    with open(gcode_path) as src, open(tmp, "w") as dst:
        first = src.readline()          # "; generated by PrusaSlicer ..."
        dst.write(first + ";\n" + "\n".join(block))
        shutil.copyfileobj(src, dst)
    os.replace(tmp, gcode_path)


def gcode_stats(path):
    """PrusaSlicer writes its estimates as comments at the end of the file."""
    stats = {}
    with open(path, "rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - 400000))
        tail = f.read().decode("utf-8", "replace")
    pats = {"time": r"estimated printing time \(normal mode\) = (.+)",
            "filament_m": r"filament used \[mm\] = ([\d.]+)",
            "filament_g": r"filament used \[g\] = ([\d.]+)",
            "layers": None}
    for key, pat in pats.items():
        if pat:
            m = re.search(pat, tail)
            if m:
                stats[key] = m.group(1).strip()
    if "filament_m" in stats:
        stats["filament_m"] = "%.2f" % (float(stats["filament_m"]) / 1000)
    return stats


def boxes_stl(path, boxes):
    """Binary STL of axis-aligned boxes (x0, y0, z0, x1, y1, z1)."""
    faces = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4),
             (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]
    normals = [(0, 0, -1), (0, 0, -1), (0, 0, 1), (0, 0, 1), (0, -1, 0),
               (0, -1, 0), (1, 0, 0), (1, 0, 0), (0, 1, 0), (0, 1, 0),
               (-1, 0, 0), (-1, 0, 0)]
    with open(path, "wb") as f:
        f.write(b"SnorbStudio calibration".ljust(80, b" "))
        f.write(struct.pack("<I", 12 * len(boxes)))
        for x0, y0, z0, x1, y1, z1 in boxes:
            v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
                 (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
            for (a, b, c), n in zip(faces, normals):
                f.write(struct.pack("<12fH", *n, *v[a], *v[b], *v[c], 0))


def temp_tower(start, end, step):
    """Tower boxes (one block per temperature) and the Z where each begins.

    Each 10 mm block is two pillars joined by a bridge, so stringing,
    bridging and surface finish can be compared block by block."""
    step = abs(step) if end >= start else -abs(step)
    temps = list(range(start, end + (1 if step > 0 else -1), step))
    w, d, base = 30.0, 12.0, 1.0
    x0, y0 = 117.5 - w / 2, 117.5 - d / 2
    boxes = [(x0 - 3, y0 - 3, 0, x0 + w + 3, y0 + d + 3, base)]
    steps = []
    for i, t in enumerate(temps):
        z = base + 10 * i
        steps.append((z, t))
        boxes += [(x0, y0, z, x0 + 6, y0 + d, z + 8),
                  (x0 + w - 6, y0, z, x0 + w, y0 + d, z + 8),
                  (x0, y0, z + 8, x0 + w, y0 + d, z + 10)]
    return boxes, steps, temps


def apply_temp_steps(gcode_path, steps):
    """Insert an M104 at the first layer at or above each step's Z."""
    steps = sorted(steps)
    tmp = gcode_path + ".tmp"
    i = 0
    with open(gcode_path) as src, open(tmp, "w") as dst:
        for line in src:
            dst.write(line)
            if i < len(steps) and line.startswith(";Z:"):
                z = float(line[3:])
                temp = None
                while i < len(steps) and z >= steps[i][0] - 1e-6:
                    temp = steps[i][1]
                    i += 1
                if temp is not None:
                    dst.write("M104 S%d ; temperature tower block\n" % temp)
    os.replace(tmp, gcode_path)


def run_slice(job_id, stl_paths, opts, workdir):
    job = jobs[job_id]
    try:
        cfg_path = os.path.join(workdir, "job.ini")
        cfg = job_config(opts)
        # The filament's size calibration (scale + outsides); the test plate
        # itself is sliced without it.
        if opts.get("size_fix", True) and not opts.get("raw_size"):
            sizecal.apply(size_cal_for(opts.get("printer"), opts.get("material", "pla")), stl_paths, cfg)
        with open(cfg_path, "w") as f:
            for k, v in cfg.items():
                f.write("%s = %s\n" % (k, v))
        out_path = os.path.join(workdir, "out.gcode")
        # Each model arrives already placed in bed coordinates; --merge keeps
        # them as separate objects (so one can be skipped mid-print) and
        # --dont-arrange keeps them where the user put them.
        # A print running on any printer: slice gently (see slicelimit.py).
        busy = slicelimit.printing_ports()
        if busy:
            slicelimit.be_gentle()
        cmd = slicelimit.slicer_command(
              [SLICER, "--export-gcode",
               "--load", os.path.join(PROFILES, "ender3.ini"),
               "--load", cfg_path, "--merge", "--dont-arrange",
               "--output", out_path] + stl_paths, busy)
        job.update(state="slicing", progress=2, message="Starting slicer" +
                   (" (gently: a print is running)" if busy else ""))
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True,
                                cwd=workdir)
        job["proc"] = proc
        log = []
        with slicelimit.Brake(proc, busy):
            for line in proc.stdout:
                line = line.strip()
                log.append(line)
                m = re.match(r"(\d+) => (.+)", line)
                if m:
                    job.update(progress=max(job["progress"], int(m.group(1))),
                               message=m.group(2))
            proc.wait()
        if job.get("cancelled"):
            job.update(state="cancelled", message="Cancelled")
            return
        if proc.returncode != 0 or not os.path.exists(out_path):
            err = [l for l in log if l and "=>" not in l][-6:]
            job.update(state="error", message="\n".join(err) or
                       "Slicer failed (exit %d)" % proc.returncode)
            return
        if opts.get("temp_steps"):
            apply_temp_steps(out_path, opts["temp_steps"])
        if opts.get("thumbnail"):
            try:
                add_thumbnail(out_path, opts["thumbnail"])
            except Exception as e:
                log.append("thumbnail: %s" % e)
        name = safe_name(opts.get("name") or "model")
        name = os.path.splitext(name)[0] + ".gcode"
        out_dir = gcodes_dir(opts.get("printer"))
        os.makedirs(out_dir, exist_ok=True)
        final = unique_path(out_dir, name)
        stats = gcode_stats(out_path)
        if busy:
            job.update(message="Saving to the printer (gently)")
        slicelimit.gentle_copy(out_path, final, slicelimit.printing_ports())
        job.update(state="done", progress=100, message="Done",
                   file=os.path.basename(final), stats=stats)
    except Exception as e:
        job.update(state="error", message=str(e))
    finally:
        job.pop("proc", None)
        shutil.rmtree(workdir, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "SnorbStudio/1"

    def log_message(self, fmt, *args):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def error(self, msg, code=400):
        self.send_json({"error": msg}, code)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        data, chunks = n, []
        while data > 0:
            c = self.rfile.read(min(data, 1 << 20))
            if not c:
                break
            chunks.append(c)
            data -= len(c)
        return b"".join(chunks)

    def query(self):
        return self.path.split("?", 1)[1].split("&") if "?" in self.path else []

    def asked_printer(self):
        """?printer=<id> on the address (printer 1 when not given or unknown)."""
        return known_printer((parse_qs(urlparse(self.path).query).get("printer") or ["1"])[0])

    def route(self):
        path = self.path.split("?")[0]
        if path.startswith("/studio-api"):
            path = path[len("/studio-api"):]
        return [p for p in path.split("/") if p]

    # ------------------------------------------------------------- GET
    def do_GET(self):
        parts = self.route()
        try:
            if len(parts) == 2 and parts[0] == "folders":
                if not folders_dir(parts[1]):
                    return self.error("not found", 404)
                return self.send_json(read_folders(parts[1]))
            if parts == ["cameras"]:
                return self.send_json(camera_list())
            if len(parts) == 2 and parts[0] == "timelapse":
                if known_printer(parts[1]) != parts[1]:
                    return self.error("unknown printer", 404)
                return self.send_json(TIMELAPSE.status(parts[1]))
            if parts == ["timelapse-check"]:
                q = parse_qs(urlparse(self.path).query)
                return self.send_json({"ready": timelapse_ready(self.asked_printer(), (q.get("file") or [""])[0])})
            if parts == ["printers"]:
                return self.send_json([{k: p.get(k) for k in ("id", "name", "prefix", "color")}
                                       for p in printers()])
            if len(parts) == 2 and parts[0] == "printer-settings":
                if known_printer(parts[1]) != parts[1]:
                    return self.error("unknown printer", 404)
                return self.send_json(printer_settings(parts[1]))
            if parts == ["info"]:
                feed = printer_settings(self.asked_printer())["feed"]
                return self.send_json({
                    "feed": feed,
                    "slicer": self.server.slicer_version,
                    "quality": {k: v["label"] for k, v in QUALITY.items()},
                    "material": {k: v["label"] for k, v in MATERIAL.items()},
                    "materials": materials_info(feed),
                    "supports": {k: v["label"] for k, v in SUPPORTS.items()},
                })
            if parts == ["update"]:
                return self.send_json(UPDATER.status())
            if parts == ["calibration", "size"]:
                return self.send_json({
                    "saved": size_cal_all(self.asked_printer()),
                    "measures": [{"key": k, "label": v[0], "size": v[1]}
                                 for k, v in sizecal.MEASURES.items()]})
            if parts == ["settings"]:
                return self.send_json(read_settings())
            if parts == ["models"]:
                os.makedirs(MODELS, exist_ok=True)
                out = []
                for n in sorted(os.listdir(MODELS)):
                    p = os.path.join(MODELS, n)
                    if n.lower().endswith(MODEL_EXT) and os.path.isfile(p):
                        st = os.stat(p)
                        out.append({"name": n, "size": st.st_size,
                                    "modified": st.st_mtime})
                out.sort(key=lambda m: -m["modified"])
                return self.send_json({"models": out})
            if len(parts) == 2 and parts[0] == "models":
                p = os.path.join(MODELS, safe_name(parts[1], MODEL_EXT))
                if not os.path.isfile(p):
                    return self.error("not found", 404)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(os.path.getsize(p)))
                self.end_headers()
                with open(p, "rb") as f:
                    shutil.copyfileobj(f, self.wfile)
                return
            if len(parts) == 1 and parts[0] in STORES:
                store = STORES[parts[0]]
                os.makedirs(store, exist_ok=True)
                out = []
                for n in os.listdir(store):
                    p = os.path.join(store, n)
                    if n.lower().endswith(".json") and os.path.isfile(p):
                        st = os.stat(p)
                        item = {"name": n[:-5], "size": st.st_size,
                                "modified": st.st_mtime}
                        # SnorbCAD keeps a small picture in each saved part (the library shows it)
                        if store in (DESIGNS, BURN, BURN_TEMPLATES):
                            try:
                                with open(p, "rb") as f:
                                    thumb = json.load(f).get("thumb")
                                if isinstance(thumb, str) and thumb.startswith("data:image/") and len(thumb) < 300000:
                                    item["thumb"] = thumb
                            except (OSError, ValueError, AttributeError):
                                pass
                        out.append(item)
                out.sort(key=lambda m: -m["modified"])
                return self.send_json({parts[0]: out})
            if len(parts) == 2 and parts[0] in STORES:
                p = os.path.join(STORES[parts[0]], safe_name(parts[1], (".json",)))
                if not os.path.isfile(p):
                    return self.error("not found", 404)
                with open(p, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
                return
            if len(parts) == 2 and parts[0] == "jobs":
                job = jobs.get(parts[1])
                if not job:
                    return self.error("no such job", 404)
                return self.send_json({k: v for k, v in job.items()
                                       if k != "proc"})
            return self.error("not found", 404)
        except ValueError as e:
            return self.error(str(e))

    # ------------------------------------------------------------- PUT
    def do_PUT(self):
        parts = self.route()
        try:
            if len(parts) == 2 and parts[0] == "folders":
                d = folders_dir(parts[1])
                if not d:
                    return self.error("not found", 404)
                data = self.body()
                if len(data) > FOLDERS_MAX:
                    return self.error("too many folders")
                try:
                    tidy = clean_folders(json.loads(data or b"{}"))
                except ValueError:
                    return self.error("not a folder list")
                os.makedirs(d, exist_ok=True)
                path = os.path.join(d, FOLDERS_FILE)
                with open(path + ".part", "w") as f:
                    json.dump(tidy, f)
                os.replace(path + ".part", path)
                return self.send_json(tidy)
            if len(parts) == 2 and parts[0] == "printer-settings":
                try:
                    patch = json.loads(self.body() or b"{}")
                except ValueError:
                    return self.error("bad settings")
                return self.send_json(save_printer_settings(parts[1], patch))
            if parts == ["settings"]:
                try:
                    apps = clean_apps(json.loads(self.body() or b"{}").get("apps"))
                except (ValueError, AttributeError):
                    return self.error("bad settings")
                os.makedirs(os.path.dirname(SETTINGS), exist_ok=True)
                with open(SETTINGS + ".part", "w") as f:
                    json.dump({"apps": apps}, f)
                os.replace(SETTINGS + ".part", SETTINGS)
                return self.send_json(read_settings())
            if len(parts) == 2 and parts[0] == "models":
                os.makedirs(MODELS, exist_ok=True)
                name = safe_name(parts[1], MODEL_EXT)
                data = self.body()
                if not data:
                    return self.error("empty file")
                path = os.path.join(MODELS, name)
                if "replace=1" not in self.query():
                    if os.path.isfile(path):
                        with open(path, "rb") as f:
                            same = f.read() == data
                        if same:
                            return self.send_json({"name": name, "size": len(data), "same": True})
                    base, ext = os.path.splitext(name)
                    if os.path.isfile(path) or name_taken(base, name):
                        n = 2
                        while os.path.isfile(os.path.join(MODELS, "%s (%d)%s" % (base, n, ext))) or name_taken("%s (%d)" % (base, n)):
                            n += 1
                        name = "%s (%d)%s" % (base, n, ext)
                        path = os.path.join(MODELS, name)
                with open(path + ".part", "wb") as f:
                    f.write(data)
                os.replace(path + ".part", path)
                return self.send_json({"name": name, "size": len(data)})
            if len(parts) == 2 and parts[0] in STORES:
                store = STORES[parts[0]]
                os.makedirs(store, exist_ok=True)
                name = safe_name(parts[1], (".json",))
                data = self.body()
                try:
                    json.loads(data)
                except ValueError:
                    return self.error("not a project")
                path = os.path.join(store, name)
                taken = name_taken(name[:-5]) if store == DESIGNS else os.path.isfile(path)
                if "replace=1" not in self.query() and taken:
                    return self.error("taken", 409)
                with open(path + ".part", "wb") as f:
                    f.write(data)
                os.replace(path + ".part", path)
                return self.send_json({"name": name[:-5], "size": len(data)})
            return self.error("not found", 404)
        except ValueError as e:
            return self.error(str(e))

    # ------------------------------------------------------------- DELETE
    def do_DELETE(self):
        parts = self.route()
        try:
            if len(parts) == 3 and parts[:2] == ["calibration", "size"]:
                size_cal(self.asked_printer()).forget(unquote(parts[2]))
                return self.send_json({"ok": True})
            if len(parts) == 3 and parts[0] == "timelapse":
                if known_printer(parts[1]) != parts[1]:
                    return self.error("unknown printer", 404)
                try:
                    TIMELAPSE.delete(parts[1], unquote(parts[2]))
                except FileNotFoundError:
                    return self.error("not found", 404)
                return self.send_json({"ok": True})
            if len(parts) == 2 and parts[0] == "models":
                p = os.path.join(MODELS, safe_name(parts[1], MODEL_EXT))
                if os.path.isfile(p):
                    os.remove(p)
                return self.send_json({"ok": True})
            if len(parts) == 2 and parts[0] in STORES:
                p = os.path.join(STORES[parts[0]], safe_name(parts[1], (".json",)))
                if os.path.isfile(p):
                    os.remove(p)
                return self.send_json({"ok": True})
            return self.error("not found", 404)
        except ValueError as e:
            return self.error(str(e))

    # ------------------------------------------------------------- POST
    def do_POST(self):
        parts = self.route()
        if parts == ["slice"]:
            return self.start_slice()
        if parts == ["calibration", "temp_tower"]:
            return self.start_temp_tower()
        if parts == ["calibration", "size_test"]:
            return self.start_size_test()
        if parts == ["calibration", "size"]:
            return self.size_calibration()
        if parts == ["gcode", "color_changes"]:
            return self.color_changes()
        if parts[:1] == ["update"]:
            return self.update_action(parts[1:])
        if len(parts) == 3 and parts[0] == "jobs" and parts[2] == "cancel":
            job = jobs.get(parts[1])
            if not job:
                return self.error("no such job", 404)
            job["cancelled"] = True
            proc = job.get("proc")
            if proc:
                proc.kill()
            return self.send_json({"ok": True})
        return self.error("not found", 404)

    def start_slice(self):
        """Body: 4-byte big-endian JSON length, JSON options, then the binary
        STLs of every model back to back.

        options.parts lists [{"name", "bytes"}] in the same order.  Each STL
        is already rotated/scaled/moved into bed coordinates by the browser."""
        if not self.server.slicer_version:
            return self.error("PrusaSlicer is not installed on the Pi", 500)
        data = self.body()
        if len(data) < 4:
            return self.error("empty request")
        n = struct.unpack(">I", data[:4])[0]
        try:
            opts = json.loads(data[4:4 + n])
        except ValueError:
            return self.error("bad options")
        parts = opts.get("parts") or []
        if not parts:
            return self.error("no models on the bed")
        if sum(int(p["bytes"]) for p in parts) != len(data) - 4 - n:
            return self.error("model data is incomplete")
        for key, table in (("quality", QUALITY), ("material", MATERIAL),
                           ("supports", SUPPORTS)):
            if opts.get(key, next(iter(table))) not in table:
                return self.error("unknown %s" % key)
        try:
            gcodes_dir(opts.get("printer"))
        except ValueError:
            return self.error("unknown printer")
        workdir = tempfile.mkdtemp(prefix="studio-slice-")
        paths, pos = [], 4 + n
        for i, part in enumerate(parts):
            try:
                base = os.path.splitext(safe_name(part.get("name") or ""))[0]
            except ValueError:
                base = "part"
            # The file name becomes the object name Klipper shows.
            path = unique_path(workdir, "%s.stl" % (base or "part%d" % i))
            with open(path, "wb") as f:
                f.write(data[pos:pos + int(part["bytes"])])
            pos += int(part["bytes"])
            paths.append(path)
        job_id = self.new_job(opts, paths, workdir)
        if not job_id:
            return self.error("Already slicing - wait for it to finish", 409)
        return self.send_json({"id": job_id})

    def update_action(self, parts):
        try:
            if parts == ["check"]:
                UPDATER.check()
            elif parts == ["install"]:
                UPDATER.install(manual=True)
            elif parts == ["auto"]:
                UPDATER.set_auto(json.loads(self.body() or b"{}").get("auto", True))
            else:
                return self.error("not found", 404)
        except updater.UpdateError as e:
            return self.error(str(e), 409)
        return self.send_json(UPDATER.status())

    def new_job(self, opts, paths, workdir):
        """Start slicing in the background; None if a slice is running."""
        with jobs_lock:
            if any(j["state"] in ("queued", "slicing") for j in jobs.values()):
                shutil.rmtree(workdir, ignore_errors=True)
                return None
            # Forget old jobs so the dict doesn't grow forever.
            cutoff = time.time() - 3600
            for k in [k for k, j in jobs.items() if j["started"] < cutoff]:
                jobs.pop(k, None)
            job_id = uuid.uuid4().hex[:12]
            jobs[job_id] = {"id": job_id, "state": "queued", "progress": 0,
                            "message": "Queued", "started": time.time(),
                            "name": opts.get("name")}
        threading.Thread(target=run_slice, daemon=True,
                         args=(job_id, paths, opts, workdir)).start()
        return job_id

    def color_changes(self):
        """Add/remove M600 filament changes in a sliced file.

        Body: {"file": "x.gcode", "z": [list of layer Z heights]} - the file
        ends up with exactly those changes (an empty list removes them)."""
        try:
            req = json.loads(self.body() or b"{}")
            name = req["file"]
            zs = sorted({round(float(z), 3) for z in req.get("z", [])})
        except (KeyError, ValueError, TypeError):
            return self.error("bad request")
        try:
            gdir = gcodes_dir(req.get("printer"))
        except ValueError:
            return self.error("unknown printer")
        path = os.path.realpath(os.path.join(gdir, name))
        if not path.startswith(os.path.realpath(gdir) + os.sep) or \
                not os.path.isfile(path):
            return self.error("no such file", 404)
        tmp = path + ".studio-tmp"
        added = 0
        with open(path) as src, open(tmp, "w") as dst:
            for line in src:
                if line.startswith("M600 ; studio filament change"):
                    continue
                dst.write(line)
                if line.startswith(";Z:"):
                    try:
                        z = round(float(line[3:]), 3)
                    except ValueError:
                        continue
                    if z in zs:
                        dst.write("M600 ; studio filament change\n")
                        added += 1
        os.replace(tmp, path)
        return self.send_json({"ok": True, "changes": added})

    def start_temp_tower(self):
        try:
            req = json.loads(self.body() or b"{}")
            material = req.get("material", "pla")
            if material not in MATERIAL:
                return self.error("unknown material")
            hot, cool = MATERIAL[material]["tower"]
            start, end = int(req.get("start", hot)), int(req.get("end", cool))
            step = int(req.get("step", 5)) or 5
        except ValueError:
            return self.error("bad request")
        if not 150 <= min(start, end) <= max(start, end) <= 250:
            return self.error("temperatures must be between 150 and 250")
        boxes, steps, temps = temp_tower(start, end, step)
        workdir = tempfile.mkdtemp(prefix="studio-cal-")
        path = os.path.join(workdir, "temp_tower.stl")
        boxes_stl(path, boxes)
        opts = {"name": "temp_tower_%s_%d-%d" % (material, temps[0], temps[-1]),
                "quality": "standard", "material": material, "supports": "none",
                "infill": 15, "brim": 0, "temp_steps": steps,
                "printer": str(req.get("printer") or "1")}
        job_id = self.new_job(opts, [path], workdir)
        if not job_id:
            return self.error("Already slicing - wait for it to finish", 409)
        return self.send_json({"id": job_id, "temps": temps})

    def start_size_test(self):
        try:
            req = json.loads(self.body() or b"{}")
            material = req.get("material", "pla")
        except ValueError:
            return self.error("bad request")
        if material not in MATERIAL:
            return self.error("unknown material")
        workdir = tempfile.mkdtemp(prefix="studio-cal-")
        path = os.path.join(workdir, "size_test.stl")
        sizecal.plate_stl(path)
        opts = {"name": "size_test_%s" % material, "quality": "standard",
                "material": material, "supports": "none", "infill": 20,
                "brim": 0, "raw_size": True, "printer": str(req.get("printer") or "1")}
        job_id = self.new_job(opts, [path], workdir)
        if not job_id:
            return self.error("Already slicing - wait for it to finish", 409)
        return self.send_json({"id": job_id})

    def size_calibration(self):
        try:
            req = json.loads(self.body() or b"{}")
        except ValueError:
            return self.error("bad request")
        material = req.get("material", "pla")
        if material not in MATERIAL:
            return self.error("unknown material")
        try:
            result = sizecal.compute(req.get("measured") or {})
        except sizecal.CalError as e:
            return self.error(str(e))
        if req.get("save"):
            result = size_cal(req.get("printer")).save(material, result)
        return self.send_json(result)


def main():
    srv = ThreadingHTTPServer(("127.0.0.1", 8091), Handler)
    srv.slicer_version = slicer_version()
    UPDATER.start()
    CAMERAS.start()
    TIMELAPSE.start()
    print("SnorbStudio server on 127.0.0.1:8091, slicer:",
          srv.slicer_version, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
