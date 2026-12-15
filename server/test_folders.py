"""Library folders: kept beside each library, tidied when saved, nothing on disk moves.
Run:  python3 server/test_folders.py   (uses a throwaway home folder)"""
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


for store in ("designs", "models", "footprints", "components", "burn", "burntemplates", "cam"):
    check(S.folders_dir(store) is not None, "%s can have folders" % store)
check(S.folders_dir("gcodes") is None and S.folders_dir("../x") is None, "nothing else can")
check(S.read_folders("designs") == {"folders": [], "in": {}}, "no folders to begin with")

t = S.clean_folders({
    "folders": [{"id": "a", "name": " Brackets "}, {"id": "b", "name": "Small", "parent": "a"},
                {"id": "c", "name": "Lost", "parent": "gone"}, {"id": "a", "name": "twice"},
                {"id": "d", "name": ""}, {"id": "x", "name": "X", "parent": "y"}, {"id": "y", "name": "Y", "parent": "x"}],
    "in": {"bracket 1": "a", "tiny": "b", "nowhere": "zz", "5": 5}})
names = {f["id"]: f for f in t["folders"]}
check(sorted(names) == ["a", "b", "c", "x", "y"], "unnamed and repeated folders are dropped", sorted(names))
check(names["a"]["name"] == "Brackets" and names["a"]["parent"] is None, "names are trimmed; top level has no parent")
check(names["b"]["parent"] == "a", "a folder inside a folder")
check(names["c"]["parent"] is None, "a folder whose parent is gone moves to the top")
check(names["x"]["parent"] is None or names["y"]["parent"] is None, "a loop is broken", (names["x"], names["y"]))
check(t["in"] == {"bracket 1": "a", "tiny": "b"}, "items only point at folders that exist", t["in"])
try:
    S.clean_folders([1, 2])
    check(False, "a list is refused")
except ValueError:
    check(True, "a list is refused")

# the file sits beside the parts with no .json ending, so the library list never shows it
os.makedirs(S.DESIGNS, exist_ok=True)
with open(os.path.join(S.DESIGNS, "part.json"), "w") as f:
    json.dump({"name": "part"}, f)
with open(os.path.join(S.DESIGNS, S.FOLDERS_FILE), "w") as f:
    json.dump(t, f)
check(S.read_folders("designs")["in"]["tiny"] == "b", "folders are read back")
listed = [n for n in os.listdir(S.DESIGNS) if n.lower().endswith(".json")]
check(listed == ["part.json"], "the folder file is not a library item", listed)
check(S.read_folders("burn") == {"folders": [], "in": {}}, "each library has its own folders")

print("\nall passed" if not fails else "\n%d FAILED" % len(fails))
sys.exit(1 if fails else 0)
