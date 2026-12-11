"""Each printer's own setup, retraction and size calibration.
Run:  python3 server/test_printers.py   (uses a throwaway home folder)"""
import json
import os
import sys
import tempfile

home = tempfile.mkdtemp(prefix="studio-test-")
os.environ["HOME"] = home
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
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


data = os.path.join(home, "printer_data")
os.makedirs(data)

# one printer, nothing saved: exactly as before
check(S.printer_settings()["feed"] == "direct", "a printer starts as direct drive")
check(S.job_config({"material": "pla"})["retract_length"] == 0.8, "PLA keeps its short retraction", S.job_config({"material": "pla"})["retract_length"])
check(S.known_printer("2") == "1", "a printer this Pi does not have counts as printer 1")
raises(lambda: S.save_printer_settings("2", {"feed": "bowden"}), "no settings for a printer that is not there")

with open(os.path.join(data, "studio_printers.json"), "w") as f:
    json.dump([{"id": "1", "name": "Ender 1", "prefix": ""}, {"id": "2", "name": "Ender 2", "prefix": "/p2", "data": "~/printer_2_data"}], f)

# feed: only the printer it was set on changes
raises(lambda: S.save_printer_settings("2", {"feed": "magic"}), "an unknown feed is refused")
check(S.save_printer_settings("2", {"feed": "bowden"})["feed"] == "bowden", "printer 2 set to a tube feed")
check(S.printer_settings("1")["feed"] == "direct", "printer 1 is still direct drive")
c1, c2 = S.job_config({"material": "pla", "printer": "1"}), S.job_config({"material": "pla", "printer": "2"})
check(c1["retract_length"] == 0.8 and c2["retract_length"] == 5.0, "PLA: 0.8 on printer 1, 5 on printer 2", (c1["retract_length"], c2["retract_length"]))
check(S.job_config({"material": "tpu", "printer": "2"})["retract_length"] == 2.0, "flexible filament gets little retraction through a tube")
check(S.job_config({"material": "petg", "printer": "1"})["retract_length"] == 1, "PETG on printer 1 unchanged")
c = S.job_config({"material": "pla", "printer": "2", "advanced": {"retract_length": "6.5"}})
check(c["retract_length"] == 6.5, "a retraction typed on the Prepare page wins", c["retract_length"])
check(S.materials_info("bowden")["pla"]["retract"] == 5.0 and S.materials_info()["pla"]["retract"] == 0.8, "the page is told each printer's own retraction")
other = {k: v for k, v in c2.items() if k != "retract_length"} == {k: v for k, v in c1.items() if k != "retract_length"}
check(other, "nothing but retraction differs between the two")

# print settings and filament edits: merged, per printer, kept
S.save_printer_settings("1", {"print": {"material": "petg", "quality": "fine"}})
S.save_printer_settings("2", {"print": {"material": "pla"}, "edits": {"pla": {"temperature": "210"}}})
p1, p2 = S.printer_settings("1"), S.printer_settings("2")
check(p1["print"]["material"] == "petg" and p2["print"]["material"] == "pla", "each printer remembers its own filament")
check(p2["feed"] == "bowden" and p2["edits"] == {"pla": {"temperature": "210"}}, "saving print settings keeps the feed and the edits", p2)
check("edits" not in p1, "printer 1 has no edits of printer 2's")
raises(lambda: S.save_printer_settings("1", {"print": "petg"}), "print settings must be a set of values")
raises(lambda: S.save_printer_settings("1", {"print": {"x": "y" * 30000}}), "oversized settings are refused")
with open(S.PRINTER_SETTINGS, "w") as f:
    f.write("not json")
check(S.printer_settings("2")["feed"] == "direct", "a damaged file reads as a fresh start")

# size calibration: own file per printer, printer 1's borrowed until measured
S.SIZE_CAL.save("pla", {"sx": 1.004, "sy": 1.003, "outside": 0.05, "hole_fit": 0.2})
check(S.size_cal_for("2", "pla")["sx"] == 1.004, "printer 2 borrows printer 1's calibration until it has its own")
check(S.size_cal_all("2")["pla"].get("borrowed") is True and "borrowed" not in S.size_cal_all("1")["pla"], "and the page is told it is borrowed")
S.size_cal("2").save("pla", {"sx": 1.001, "sy": 1.0, "outside": 0.1, "hole_fit": 0.3})
check(S.size_cal_for("2", "pla")["sx"] == 1.001 and S.size_cal_for("1", "pla")["sx"] == 1.004, "after measuring, each printer uses its own")
check("borrowed" not in S.size_cal_all("2")["pla"], "its own is not marked borrowed")
check(os.path.exists(os.path.join(data, "size_calibration.printer-2.json")), "printer 2's calibration is its own file")
S.size_cal("2").forget("pla")
check(S.size_cal_for("2", "pla")["sx"] == 1.004 and S.SIZE_CAL.get("pla") is not None, "forgetting printer 2's leaves printer 1's alone")

print("\n%d failed" % len(fails) if fails else "\nall passed")
sys.exit(1 if fails else 0)
