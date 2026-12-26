# SnorbStudio: notes for Claude Code

The shared working notes for this project, kept in the repo so every computer
works from the same picture. Read this first; update it when something here
changes (a decision, a rule, a hardware fact). **This repo is public**: no IP
addresses, account emails, keys, network names or other private details here.

## What it is

SnorbStudio is the owner's web app for their workshop machines, served by a
Raspberry Pi 4 (1 GB) that drives an **original Ender 3** (Creality V4.2.2
board, Klipper + Moonraker). The top bar holds the apps:

- **SnorbCAD** (`design/`): drafting-style CAD (orthographic views build a
  solid; replicad/OpenCASCADE in a web worker). Plan: `design/ROADMAP.md`;
  spec: `design/SPEC.md`.
- **SnorbCAM** (`design/src/cam/`): toolpaths + G-code for the owner's
  ShopBot 4'x8' CNC router.
- **SnorbPrint** (`web/js/`): the printer. Pages Prepare, Print, Control,
  Files, Maintenance. PrusaSlicer CLI slices on the Pi (`server/studio_server.py`).
- **SnorbCut** (`web/cut/index.html`): the ShopBot. One self-contained page
  shown in a frame; see "SnorbCut" below.
- **SnorbBurn** (`design/src/burn/`, `bridge/burn/`): the laser engravers at
  the office; see "SnorbBurn" below. Switched off on the Pi by default.

Brand: Snorb bunny logo (`web/img/snorb*.png`), **dark plum** theme
(bg #170e1a, bar #211427, cards #2a1a30/#33213a, line #452d4d, text #f4e9f5,
muted #a893ab, accent lilac #d9a3d8, pink #f7b6c8). The CAD sheet stays
white (selection orchid #b04aa5, hover #e58fc0); projection lines are blue
on purpose.

## Layout

| Path | What |
|---|---|
| `web/` | Static site nginx serves on the Pi (`index.html`, `js/`, `css/`) |
| `web/design/` | **Built** SnorbCAD/SnorbCAM bundles + wasm, **committed** (the Pi never builds) |
| `design/` | SnorbCAD/SnorbCAM TypeScript source, tests (`design/test/`), `build.mjs` |
| `server/` | `studio_server.py` (slicing + file API at `/studio-api/`), `updater.py` |
| `deploy/` | `install.sh`, `push.sh`, nginx + systemd files, `studio_macros.cfg` (PRINT_START etc.), `office_host.py` (the office copy) |
| `profiles/` | PrusaSlicer profiles / filament presets |
| `klipper_extras/` | `z_guard.py` (Z safety switch extra) |
| `bridge/burn/` | SnorbBurn bridge for an engraver's Windows computer (C# built on the spot by PowerShell), its start files and `test_bridge.py` |

## Build, test, publish

- `cd design && npm test`: builds the bundles into `web/design/` and runs the
  node tests. **Chain it** (`npm test && git commit ...`): a failing test was
  pushed once. If the cache errors, use `npm --cache <some temp dir>`.
- Changing `design/src` means **committing the rebuilt** `web/design/*.js` too.
- **Never `git add -A`**: add the files you changed by name.
- Commits end with the co-author line the session asks for.
- Print files (STL/3MF/G-code) don't go in this repo.
- Local test: `python3 -m http.server 8765` in `web/`, then open
  `http://127.0.0.1:8765/index.html#design`. Hard-reload after builds
  (Chrome caches `design.js`). Debug handle: `window.__design = {st, sheet, checkPrint}`.

## How updates reach the printer

The Pi keeps a git checkout of this repo and follows **master on GitHub**.

- Publishing = commit, push to master. From the owner's home network,
  `sh deploy/push.sh` also pokes the Pi to check right away.
- **Owner rule: no periodic update checks.** The Pi checks once per start-up
  (after its services settle), when someone presses **Check now**
  (Settings, the gear > Software updates; owner, 2026-12-11: the same place as
  on the office copy, no longer under Maintenance), or when `push.sh` pokes it. From another
  network the poke can't reach the Pi: tell the owner to press Check now.
- It installs only when the printer is idle (not printing, heaters off, not
  slicing), via `deploy/install.sh`, which rolls back if SnorbStudio or
  Klipper won't start. Never copy files into the Pi's checkout by hand: a
  dirty checkout blocks updates.
- So **every push to master goes live on the printer**: test first.
- After an update the open page **reloads itself** (owner, 2026-12-18: like the
  office copy): a 10 s count on the update banner, with Not now. It waits
  while a reload would lose something (`reloadHold()` in `web/js/ui.js`:
  typing in a box, a dialog open, slicing, a plate model not in the Library).

## Office copy and Settings

- **Office copy** (`deploy/office_host.py`): serves SnorbStudio from an ordinary
  computer with no printer (the owner runs one on an office Mac, as a login
  service; plan: a shared server later, and a SnorbBurn app for laser
  engravers). One Python program hands out `web/` and the saved-work part of
  `/studio-api/` (the Pi's own handler, pointed at `~/SnorbStudio-office`); no
  slicing, nothing for the printer. It passes `/cut-api/` on to the ShopBot's
  bridge, as the Pi does (see "SnorbCut"). **Owner rule: GitHub holds
  the main copy and the office copy follows it, like the Pi.** The office copy
  is its own checkout (not the folder work is done in); it looks for updates
  once at start-up and on **Check now** in Settings, and **Install now** does a
  fast-forward and restarts the host (`Updates` in the file; a checkout with
  its own changes is left alone). So work shows there only after a push and
  an install. To try unpushed work, run `office_host.py <port>` from the
  working folder. It adds
  `data-host="office"` to `<html>`: the page then hides SnorbPrint, the
  temperatures and STOP, and doesn't open the printer connection. It also
  calls itself **SnorbOffice** (tab title, bar, update banner, home-screen
  name: `office_name()` rewrites the page and manifest, `BRAND` in `app.js`)
  so it can't be mixed up with the Pi's SnorbStudio in another tab. **The Pi
  never runs this file and must behave the same with or without it.**
- **Settings** (the gear at the end of the bar, `web/js/settings.js`): which
  apps show on this copy. Kept by whichever computer serves it
  (`GET/PUT /studio-api/settings`, `~/printer_data/studio-settings.json` on the
  Pi), so each copy has its own choice and every browser on it sees the same.
  The server only stores `{app id: shown?}`; the list of apps is in the page.
  A new app gets a row in `APPS` there. **Owner rule:** a new app that the
  printer's Pi has no use for (SnorbBurn) starts switched off, and switched on
  on the office copy: give its row `startsOn: 'office'`. The printer's STOP and status stay in
  the bar on the Pi even with SnorbPrint switched off.

## Phone page

- **A phone gets `web/m/index.html`** (owner, 2026-12-13: "from a phone you can't do any design
  or CAD work"; all they want there is how a print or cut is going). The main page's first
  script sends a phone there (shorter screen side < 600 px and a touch pointer; tablets and
  computers stay). Its **Full site** link sets `sessionStorage studio.fullsite` so the main
  page lets that visit through; the next visit is the phone page again.
- One card per machine, working ones first, every 2 s: each printer (Moonraker HTTP under its
  prefix: progress, time left, finish time, layer, temperatures, thumbnail), the ShopBot
  (`/cut-api/status` + `/cut-api/job`) and the engravers (`/burn-api/machines`, office copy only).
  Each kind is asked on its own, so one that doesn't answer never holds up the others.
- **The gear** (owner, 2026-12-13: hide the ShopBot on the phone, it belongs to the office
  copy): show/hide each printer, the ShopBot and each engraver. Kept in the phone's browser
  (localStorage `studio.m.hidden`: `printer:<id>`, `cut`, `laser:<id>`); a hidden machine
  isn't asked at all. An app switched off in the copy's Settings doesn't show either.
- Controls, each behind a confirm box: Pause / Resume / Cancel a print; Pause / Stop a cut or a
  burn. Resuming a cut or a burn stays at the machine (the owner's safety rule).
- **A printer's own page** (owner, 2026-12-13): tap its card (`#p/<id>`; the ‹ arrow or the
  phone's back gesture returns). Its status card with Pause / Resume / Cancel, then Heat (nozzle
  and bed targets, a filament to heat for, Cool down), Filament (Load / Unload at the picked
  filament's temperature, +10 / +50 / −10 mm) and Move (steps 0.1–50 mm, X/Y/Z pad, ⌂ = G28,
  Home X Y, Home Z, Motors off). Same G-code as the full site's Control page
  (`web/js/control.js`), sent to `<prefix>/printer/gcode/script`. Moving is off while a print
  runs or is paused; heat presets and filament are off while printing (allowed when paused).
  The picked filament is kept per printer in the phone (`studio.m.material.printer-<id>`),
  starting from the printer's own Prepare choice. A tube printer gets a note that Load/Unload
  only move ~7 cm (the macros are written for direct drive).
- Self-contained like `web/cut/index.html` (plain JS, no build). The ShopBot's progress uses a
  trimmed copy of that page's `parseJob` / `track` / `doneTime`: change them together.

## Owner preferences

- Plain, everyday language in the UI and in explanations.
- Mac with mouse/trackpad. SnorbCAD follows design-app conventions
  (Photoshop / Illustrator / InDesign shortcuts and feel).
- **One name, one part**: a design `X.json` and a library `X.stl` are the
  same part; never let two files share a name.
- **Menus like a desktop app** (owner, 2026-12-15: SnorbCAD should match
  SnorbBurn, "much more industry standard"): both bars start with drop-down
  menus (`design/src/menu.ts`, shared). SnorbCAD: File (new, open, close,
  save, import SVG, export STL / DXF), Edit, Insert, View; Undo/Redo next to
  them, the part name in the middle, Check and the Send buttons on the right,
  and the hint / numbers row (`#ds-ctx`) on its own line below, as in SnorbBurn.
- **Tab goes to the next typing box** (owner, 2026-12-15: "click in the X
  field, make a change, press tab and have it put me in the Y field"):
  `web/js/tabnext.js`, on for the whole page (SnorbCAD, CAM, Burn, Print).
  Number boxes rebuild their panel on change, which used to throw the cursor
  out; the helper notes the next box, lets the change run, then puts the
  cursor there (by id, `data-f` or place) with the number selected. It skips
  buttons and tick boxes, stays inside a dialog, and leaves the first and last
  box to the browser. SnorbCut (its own page in a frame) never rebuilds its
  boxes, so plain Tab already works there.
- **Library folders** (owner, 2026-12-15; `design/src/libfolders.ts`): every
  shelf of SnorbCAD's library (My parts, Models, Footprints, Components) and
  SnorbBurn's (Designs, Templates), on the Pi and the office copy alike. A
  tick box in each tile's top left corner; with some ticked, a bar offers
  Move to, New folder from these, and Delete (clicking a tile then ticks it
  instead of opening it). Tiles and folders drag onto a folder or a name in
  the path above. Folders only group names: they live in `.folders` beside
  each library (`/studio-api/folders/<library>`, `server/test_folders.py`)
  and **nothing on disk moves**, so templates, linked copies and plates that
  point at a name keep working. Removing a folder moves what was in it up a
  level; it never deletes parts. Built-in footprints can go in folders
  (as `builtin:<name>`) but not be deleted. The drag uses pointer events,
  not the browser's drag and drop (works the same in Safari, and stays clear
  of the pages' file-drop catchers).
- **Paste into another view turns the copy** (owner, 2026-12-17): copy in
  Top, paste in Front, and the whole copy turns as one solid so what faced
  you in Top faces you in Front (`viewTurn`/`turnFeature` in model.ts). Copy
  remembers the active view; every shape turns, whichever view it was drawn
  in, with its roundings, patterns, mirrors and dimensions. It lands in the
  middle of the view, the same depth in from the **body's** face as it was
  (`faceDepth` in state.ts). Same view: steps down/right as before.
  `design/test/paste.test.mjs`.
- **Layers** (owner, 2026-12-17; `layers.ts`, `layerpanel.ts`, Layers tab
  beside Properties and Views): object layers (shapes; eye = shown on the
  sheet and in 3D, printer = printed/exported/sent on, own line colour and
  opacity) and sketch layers (one picture per view, each shown only in its
  own view's box, under the drawing; never printed). Shapes have `layer`;
  none = the first object layer; new and pasted shapes go on `p.layer`
  (stamped in `State.change`; ⌘D keeps its layer). The worker builds
  `forView(p)`; STL, Prepare and SnorbCAM get `forPrint(p)`. Pictures:
  `p.images` (data URLs, shrunk to ≤2000 px) are **kept out of undo
  snapshots and the localStorage autosave** (`st.text()`/`st.restore()`),
  stored in IndexedDB (`imgstore.ts`), and saved into library/.snorbcad
  files (only the used ones, `forSave`). With the sketch layer picked (and
  the select tool), pictures drag and size on the sheet; edges snap to ruler
  guides (Option: free, ⇧: stretch). Just outside a corner turns it (`rot`,
  degrees anticlockwise; ⇧ 15° steps), or type it in the ∠ box.
  Each picture has **Calibrate** (drag across something of known size, type
  its real size: scaled about where the drag began) and **Straighten** (drag
  along an edge, then pick ↻ clockwise / ↺ counterclockwise to the next
  level/upright, or type the angle the line should be at; turned about the
  line's middle); `sheet.startCalib`, Esc cancels.
- **Layers work like Illustrator, in SnorbCAD and SnorbCAM alike** (owner,
  2026-12-18; `design/src/laybox.ts`): each object / cutting layer row ends in
  a small square in the layer's colour. A layer holding something selected is
  highlighted and its square is filled; the others are open. Drag a filled
  square onto another layer's row to move the selection there (the layer is
  shown if it was hidden); click a square to select everything on that layer.
  CAM: outlines go only to cutting layers, targets only to setup layers. CAM
  layers have a colour (`layerColor`), also used for their Cut Order group.
- **D shaft holes** (owner, 2026-12-17): hole kind `shaft` (holes.ts
  `SHAFTS` presets: N20, NEMA 17/23, 28BYJ-48 double D, pots) with `flats`
  1 or 2 and `flatAF` (one flat: flat to far side; two: flat to flat, the
  usual shaft spec), turned by `nutRot` (0 = flat on the left). Printer fit
  grows the Ø and the across-flats alike. `shaftPoints` makes the outline for
  the sheet and the cutter. Drawing on a hidden layer turns it back on. Views tab: Show the grid + its spacing
  (= the snap, `p.grid`). `design/test/layers.test.mjs`.

## Two printers on one Pi (since 2026-12-06)

- Each printer has its **own Klipper + Moonraker**: printer 1 = `~/printer_data`,
  services `klipper`/`moonraker`, port 7125; printer 2 = `~/printer_2_data`,
  services `klipper-printer2`/`moonraker-printer2`, port 7126, reached through
  nginx as `/p2/websocket` and `/p2/server/...`.
- The list is `~/printer_data/studio_printers.json` on the Pi (id, name, prefix,
  data, port). `/studio-api/printers` serves it; with no file there is one printer.
- Both boards are CH340s **without serial numbers**: `printer.cfg` finds each by
  **USB port** (`/dev/serial/by-path/...usb-0:1.3...` = printer 1, `1.4` = printer 2).
  Swapping the cables swaps the printers.
- SnorbPrint: the top bar picker (`app.js initPrinters`) stores the choice in
  localStorage `studio.printer` and reloads; `mr.base` is the prefix, `mr.printerId`
  goes with slice/calibration requests so G-code lands in that printer's files.
- `install.sh` copies the macros to every `~/printer_*_data` with its own
  variables file; the updater waits until **every** printer is idle.
- Printer 2 is a stock Ender 3 (V4.2.2), no probe yet: Z homes on the switch.
  Its config is mirrored in the ender3-pi repo (`printer2/`).
- **Each printer has its own space** (owner, 2026-12-11; "really have their own
  spaces", e.g. one normally prints PETG and the other PLA):
  - **On the Pi, per printer** (`~/printer_data/studio_printer_settings.json`,
    `GET/PUT /studio-api/printer-settings/<id>`, PUT merges): `feed`, the last
    `print` settings (quality, filament, supports...) and the filament `edits`.
    The Prepare page loads them at start (the Pi's copy replaces the browser's)
    and sends changes back, so every device sees the same.
  - **Filament feed** (Maintenance > Printer): `direct` or `bowden` (tube).
    A tube printer slices with `BOWDEN_RETRACT` (5 mm, PETG 5.5, TPU 2) instead
    of the presets' short direct-drive retraction; a retraction typed on the
    Prepare page still wins. Every printer starts as `direct`: **the owner sets
    printer 2 to Tube by hand if it still feeds through a tube.**
  - **Size calibration** is per printer (`size_calibration.printer-<id>.json`;
    `?printer=` on the calibration calls). A printer with none for a filament
    borrows printer 1's (`"borrowed": true`) until it is measured.
  - **In the browser, per printer** (`printerKey()` in `moonraker.js`; printer 1
    keeps the plain keys, others get `.printer-<id>`): the plate
    (`studio.plate`) and bed-knob rates (`studio.knobs`), both starting empty.
    Another printer's settings start once as a copy of printer 1's, minus
    retraction edits (those belong to the machine).
  - Prepare: the Slice button reads "Slice for <name>" in the printer's colour,
    and "Send plate to <other>" copies the library parts and their layout to
    the other printer's plate and switches to it.
  - SnorbCAD's **Send to Prepare** asks which printer when there are two
    (`sendFromDesign` in `prepare.js`). The picked one: straight onto the
    plate. The other: the part is saved to the library, added to that
    printer's plate (an item with no place yet, `{lib}`), and the page
    switches to it with a reload; SnorbCAD keeps its open parts.
  - Tests: `python3 server/test_printers.py`.
- **Printer cameras** (owner, 2026-12-25: a USB camera per printer, two planned):
  `server/cameras.py`. A camera is known by its **USB port** (`/dev/v4l/by-path`,
  "1.2"): two of the same model share a name and serial. The pick is `camera`
  in each printer's settings (Maintenance > Printer > Camera; one camera, one
  printer). The helper keeps one `ustreamer` per picked camera (installed by
  `install.sh`; the camera's own MJPEG passed on, 1280x720 at 15 fps, ~1 fps
  with nobody watching, nice 10) on 127.0.0.1:810<id>; nginx serves
  `/camera/<id>/stream` and `/snapshot`. Print page: **Camera** next to Watch
  in 3D (shown when the printer has one) opens it in a window; closing it ends
  the stream. **Control page** (owner, 2026-12-25: "even if the printer isnt
  printing", where Macros was): a live Camera card takes Macros' place (Macros
  moves below the console), streaming only while the Control page is open
  and the tab visible; a click opens the big window (`web/js/camera.js`). Tests: `python3 server/test_cameras.py`.
- **Timelapse** (owner, 2026-12-25: "the printer sitting still but the part
  growing"; chosen per print, with video length and frames per second):
  `server/timelapse.py`, `web/js/timelapse.js`. **Every slice** calls
  `TIMELAPSE_FRAME LAYER= TOTAL=` at each layer (`layer_gcode` in
  `profiles/ender3.ini`); it does nothing unless the **Start print box**
  ticked "Record a timelapse", which sends `_TIMELAPSE FRAMES=<length x fps>
  FPS PARK RETRACT` just before starting (shown only for a printer with a
  camera; a file sliced before the hook says to slice again). The macro works
  out the layers between stills from the file's layer count (every layer when
  there are fewer layers than stills, always the last). Parked: retract, hop
  0.6, head to X/Y max - 10, settle, M400, then `_TIMELAPSE_SHOOT`, its own
  macro so the remote call goes out after the park (an action in
  TIMELAPSE_FRAME would fire when the macro is first read). PRINT_END and the
  helper (on a cancel) switch it off; prints started elsewhere don't record.
  The helper is an **agent** on each printer's `comms/moonraker.sock` (only
  agents may register remote methods), saves the camera's still 0.25 s after
  the call (keeping the camera at full rate while a print records), and after
  the print makes an MP4 with ffmpeg (Pi video hardware, else libx264 on 2
  cores; nice 19, idle I/O) **only while no printer prints**. Videos:
  `~/printer_data/timelapse/<id>/`, served by nginx as `/timelapse/<id>/...`;
  Print page > **Timelapses** lists, plays, downloads, deletes. The macros
  are checked against Klipper's Jinja2 in `python3 server/test_timelapse.py`
  (skipped where Jinja2 is missing). **Not yet run on a real print.**
- Not per printer yet: filament squish defaults and the model library are
  shared; SnorbCAD's "Use calibrated" hole fit reads printer 1's calibration.
- **Slicing never starves a print** (`server/slicelimit.py`, since 2026-12-08, after a
  62 MB slice stopped printer 1 with "Timer too close"): while any printer prints, the
  slicer runs on 2 cores at nice 19 / idle I/O, a brake SIGSTOPs it when a printing
  Klipper's move buffer drops under 0.7 s, and the G-code goes to the SD card in synced
  1 MB pieces at ~4 MB/s. `install.sh` gives every klipper*.service Nice −10 + top
  best-effort I/O (drop-in `deploy/klipper-priority.conf`, renices running ones in
  place) and sets the SD card to the BFQ scheduler so I/O priorities count.
  The copy is paced even with nothing printing (~8 MB/s): a print started seconds after a
  53 MB file landed in one burst also died. `install.sh` caps kernel write-back
  (`deploy/99-snorbstudio-writeback.conf`: 8 MB background, 32 MB max). The Pi kernel has
  the memory cgroup disabled, so systemd memory protection isn't available.

## Printer facts (Klipper)

- Probe: CR Touch, offsets x −43, y −10. Bed travel 0–235 in X and Y;
  Z `position_min` −3.
- **Z offset convention:** calibrated hot (bed 75 °C, nozzle 150 °C) with a
  **0.05 mm feeler gauge**: "snug" = Z 0. Current probe `z_offset` 3.47
  (2026-11-15, new thinner mat).
- **Per-filament squish:** PRINT_START applies a Z offset per filament,
  relative to PLA (PLA = 0 = the probe offset; `+` = nozzle higher). Saved as
  `SAVE_VARIABLE squish_<material>`; clamped to ±0.3 mm. PETG is −0.05.
  A bigger change belongs in the probe `z_offset`, not the squish.
- **Z safety switch** (`z_guard`, pin PA7): set to click ~0.8 mm above the
  bed surface; refuses to home/probe if pressed (prints cancel with
  "Z guard switch is pressed"). It's also a **physical stop**: after a bed
  mat change, re-set its height or the gantry lands on it before the nozzle
  reaches the mat.
- **Levelling:** always with the bed **hot (75 °C)**, since the plate bows cold.
  The bed is twisted-prone: read heights at each knob (not a plane fit).
  Knobs: clockwise seen from above = raise. They move the bed different
  amounts per turn (two measured ~0.2–0.35 mm/turn, others ~0.67), so the
  Maintenance assistant learns each knob's rate. `SCREWS_TILT_CALCULATE` works
  now (right-hand points at X 235). The saved mesh is 9×9.
- Klipper refuses `BED_MESH_PROFILE SAVE=default` ("reserved"): calibrate
  straight into the default profile, then `SAVE_CONFIG`.
- **Size calibration** (Maintenance › Size calibration, `server/sizecal.py`):
  an L-shaped test plate (X arm 120, Y arm 100, 20 wide, 3 thick; holes 5/10/14
  round + 11 hex across the flats) sliced with **no** corrections (`raw_size`).
  The owner types 8 caliper readings; the server works out per filament the X/Y
  scale, the outside offset and the hole fit, saved in
  `~/printer_data/size_calibration.json`. Every slice (unless the Prepare
  page's Size fix box is off) scales the STLs by 1/scale in X/Y about each
  part's centre and sets `xy_size_compensation = -outside` (an Advanced
  Hole/size fix typed by hand wins). Holes: the hole fit becomes SnorbCAD's
  printer fit (new parts start with it; Sheet panel offers "Use calibrated").
  First owner numbers (2026-11-18, before the plate): an outside 51.75 printed
  51.51 (−0.46 %), an 11 mm hex nut trap with no fit printed 10.59.
- SnorbCAD printer fit: Hole shapes and cut slots take it by default; any other
  cut only when its "Add printer fit" box is ticked (rect/polygon grow, other
  outlines are offset outward; before 2026-11-18 only circles and slots grew).
- Extruder: direct drive kit (since 2026-11-11), rotation_distance 32.15,
  retraction 0.5–1 mm. Older G-code files have 5 mm retraction: re-slice.
- `SAVE_CONFIG` restarts Klipper and **turns the heaters off**.

## SnorbCAM / ShopBot

The ShopBot is a router (no RPM control: no M3/S). Output matches the
Easel files the owner already runs: `G20`, `G90`, only `G0`/`G1` (arcs
linearised), no comments or M codes, 5 decimals, cuts F160, plunges F60,
safety Z 0.25", start/end Z 2.0", end `G0 X0 Y0` + `G4 P0.1`. Zero: X/Y at
the sheet's lower-left, Z on top of the material. Mostly 1/4" compression
bits. Tested in `design/test/cam.test.mjs`; **not yet air-cut on the real
machine**.

**Cut Order** (`design/src/cam/sequence.ts`, the side panel's second tab):
every cut in the order it runs, with **steps** between (pause, tool change,
material change, other). A step can send the head to Machine Home, Project
Home or a saved spot (names come from SnorbCut's `/cut-api/status`), ask for
a new Z zero, and always waits for the person at the machine. The automatic
order is holes, pockets, lines, inside cuts, then cut-outs last, with the
fewest bit changes; arranging by hand stores `job.seq`. A run of cuts between
steps is a **stage**: one bit, one G-code file. A tool change always sits
where the bit changes (added automatically). Tests: `design/test/sequence.test.mjs`.
**Groups** (`job.groups`, ⌘G / ⇧⌘G, right-click menu on the sheet or in
the Cut Order): cuts that stay together as one row and move as one;
`sequence()` gathers a group's cuts where the first stands. Properties shows
"Apply to entire group" (copies one cut's settings to the rest). Selection is
a set of `placed id:outline id` keys and can span parts.

**Layers, targets, preflight** (owner, 2026-12-18; `job.layers`, `job.targets`,
the Layers tab, `preflight.ts`, `design/test/camlayers.test.mjs`): a CAM layer
has a name, **Cut** (off = left out of the job, drawn grey) and show. Outlines
have `layer` (none = the first cutting layer). **Every layer is a group**
(owner, 2026-12-18; group id `layer:<id>`, even with one layer) in the Cut
Order, opened by default, collapsed with the chevron at its left; steps placed
between two of a group's cuts stay inside it (`sequence()` carries them) and
show nested as step cards; a cut split out on purpose goes in `job.loose` (owner: keep together
unless deliberately split). SnorbCAD object layers arrive by name
(`forCam`, `cadLayer` on import; a part with one layer brings its name too, the body outline on the first object layer). **Setup layers** hold **targets** (the ⊕ tool
on the sheet's left toolbar, T): a centre plunge with the default bit, depth
0.0125–0.125", just to mark where a hold-down screw goes. Setup runs first and
gets an automatic **"Screw the sheet down"** pause after it. Each target keeps
cuts `screwClear` (default 1/4") away beyond the bit; **Preflight** (button,
and run on Send) stops the send if a cut's bit comes inside that, or a target
or part is off the sheet, or a cut was skipped; warnings (target inside a part,
cut into the spoilboard, cut-free order, a layer switched off) can be sent.
Steps and setup show as smaller indented cards, one colour each (pause amber,
tool change blue, material green, other coral, setup cyan).
Inside a block the cuts keep their own order (▲▼ on each, stored in
`job.seq`). The automatic order puts layers with no cut-outs before layers
that cut parts free, whatever the list order.
**Pieces move on their own** (owner, 2026-12-21; `pieces`/`splitPlaced` in
job.ts, `design/test/campieces.test.mjs`): an SVG / DXF holding several pieces comes
in as one placed part per piece (each **outside** cut, islands in holes
included, with everything inside it: only an outside cut frees a piece, so a
SnorbCAD part's through cuts inside pockets stay with it), each exactly
where it was; cut order, groups and `loose` keys follow. Edit > Split into
pieces (and a button in the part's panel) does the same for jobs made before
and for SnorbCAD parts, which come in whole (owner, 2026-12-21: auto-splitting
them broke a part the owner sent; kept as before).
Dragging on the empty sheet draws a selection box (touching selects the whole
piece; Shift adds); dragging any selected piece moves everything selected,
targets too, and the arrow keys do the same. Pan: Space-drag, middle button,
Option-drag, or two-finger scroll; pinch or ⌘-scroll zooms (as in SnorbBurn).
**Bar like SnorbCAD / SnorbBurn** (owner, 2026-12-18): File (New job, Open,
Close = a blank sheet, Save, Add SVG / DXF, Add SnorbCAD part, Export G-code),
Edit, Insert (Target, layers, steps, parts), View (fit, zoom, toolpaths,
units), Undo/Redo; the job name centred; units, Preflight, Send on the right.

**Send to SnorbCut** posts the whole job as one text to `/cut-api/plan`
(`planText`: `SNORBPLAN 1`, then `#stage|label` + that stage's G-code and
`#step|kind|name|goto|rezero|note` lines). The bridge (0.5+) keeps it as
`NAME.snorb`, runs each stage in SB3, and at a step moves the head and waits
for Continue. Sending and cancelling work from anywhere; Start and Continue
only at the laptop. **Not yet run on the real machine.**

## SnorbCut

The ShopBot keeps its own control software (SB3, on a Windows laptop at the
shop, on another network). A small bridge program on that laptop reads SB3's
position and state and can press its Stop/Pause; it is **not in this repo**.
The Pi relays `/cut-api/` to the bridge over Tailscale (`deploy/nginx-studio.conf`;
the laptop's address is only in `/etc/nginx/snippets/studio-cut.conf` on the Pi).
The office copy relays it too (`cut()` in `deploy/office_host.py`; the address
is one line in `cut-bridge.txt` in its saved-work folder, never in the repo;
test: `python3 deploy/test_office_cut.py`). **Owner: the Pi copy and the office
copy are two separate installs of the same app**, each with its own SnorbCut
library and Settings; both can watch the one bridge at once.

- `web/cut/index.html` is the **same file** the bridge serves on the laptop
  (there it talks to `/api/` directly). Keep it self-contained: plain JS, no
  imports, no build. Change it in one place and copy it to the other.
- **SnorbCut library** (owner: cut jobs do not share space with SnorbPrint's
  files): SnorbCAM's Save and Send to SnorbCut store the job in
  `/studio-api/cam` with its plan text in a `plan` field (stripped on open).
  The SnorbCut page's Library button (only inside SnorbStudio) opens them as a
  list with Load on the ShopBot / Open in SnorbCAM / Delete. Nothing CNC goes in Files.
- **Owner safety rule:** from anywhere: watch, Pause, Stop, send a job file.
  **Only on the laptop itself** (the bridge checks the request is local, not
  the page): Start, Resume after a pause, moves, zeroing, router on/off.
  Never add a way around that through the Pi or the office copy (both say the
  request was passed on; the office copy sends `X-Forwarded-For`).
- **Bed limit** (owner, 2026-12-18, after a mistyped Go to hit the end stop;
  bridge 0.8): the bridge refuses any move, saved spot, step move, trace or
  job start that would take the head outside X 0..bed length, Y 0..bed width
  from Machine Home (from the current zero until X/Y are homed this session).
  The bed size in SnorbCut's Settings is that limit: kept by the bridge
  (`bed|` in `snorbcut_places.txt`, default 96 x 48), changed only on the laptop.
- **Trace outline / Trace targets** (owner, 2026-12-18; bridge 0.7, under
  Start): a dry run like SnorbBurn's. After a confirm, the bit rises to 2 in
  above the material (never moved down); with no Z zero, Z stays where it is
  (owner: moving must not need a zero, the confirm asks about the height),
  then fast J2 moves go round the box of the job's feed moves (target plunges
  left out), or to each target with a 1 s stop. SnorbCAM's plan lists targets
  as `#targets|x,y;...` (inches; older bridges skip it). Laptop only, like
  every move; Stop also clears the remaining moves.
- **Start needs a Z zero** (owner, 2026-12-18; bridge 0.9): refused until Z
  on plate / Z here has been done since the bridge started (Preview mode
  excepted). Jogs, Go to, Send to and Trace never need one.
- **Click or key stops it** (owner, 2026-12-18: out of sight, SB3 never sees
  its own "click or Space to stop"; bridge 0.9): while the machine moves
  (running, queued moves or homing, and SB3 is not showing a prompt), the
  bridge's low-level hooks on the laptop catch a mouse click, Space, Enter or
  Esc, swallow it and pause SB3 (its space-bar stop) and drop queued moves.
  Status has `estop` (hooks in place) and `motion`.
- **Router** (owner, 2026-12-18): one button right under Start / Pause /
  Resume / Stop (handy while a job runs). Only output 1 matters: it arms and
  turns the router on; red while on, asks before turning on; no outputs row.
  **SB3 turns output 1 off at the end of every file.** Bridge 1.1 (owner,
  2026-12-21: a cut should never run without the router): **Start arms the
  router** in Move/Cut mode (not Preview). A single job sends SO,1,1, waits
  5 s, checks output 1 (`#ROUTER` queue item; still off = job dropped), then
  FP. A plan sets `planRouter` at Start and switches the router on 5 s before
  every stage, the first included (still off = plan stops there). Each step
  switches it off (SO,1,0) and parks the head at the step's spot, so Continue
  just runs the next stage: SB3 only ever sees separate files. New steps and
  the automatic setup pause / tool change park at Machine Home by default.
  After a stop the page's Start at picks the item it stopped at.
- **STOP window** (owner, 2026-12-18; bridge 1.0): SB3 holds the mouse still
  while moving, so a red topmost STOP box (WinForms, no activate) sits under
  the pointer while `motion`; the click hook does the stopping. The start
  files reference System.Windows.Forms and System.Drawing for it.
- **Side panel (owner, 2026-12-10):** everything used often stays in view with
  no scrolling: Start / Pause / Resume / Stop in one row, then Send a file,
  Jobs on ShopBot and Library as buttons (the last two open lists over the
  page), then the move pad with Step and Speed beside it, Go to X/Y
  (Enter sends, Go does too), Zero, Send to (homes and saved spots) and Cut
  from. Explanations live in tooltips and the confirm boxes, not in the panel.

## SnorbBurn

Replaces LightBurn for the owner's two diode laser engravers (GRBL, each on its
own Windows computer on the office network; different bed sizes and zero
corners). **Built and tested only against the pretend engraver so far; never
run on Windows or a real laser.**

- **Bridge** (`bridge/burn/BurnBridge.cs`, port 8766, one per engraver
  computer): speaks GRBL over the COM port (port `SIM` / `SIMx30` = a pretend
  engraver inside the bridge). Keeps that engraver's own settings in
  `machine.json` beside it (name, colour, COM port, baud, bed size, zero corner,
  homing, top power/speed). C# 5 only (PowerShell's compiler). It serves
  `/burn-api/*` and **passes everything else on to SnorbStudio** (address in
  `studio.txt`), so the page opened at `http://localhost:8766/#burn` on the
  engraver's computer is the ordinary SnorbStudio page.
- **Owner safety rule, same as SnorbCut, enforced by the bridge:** from anywhere:
  watch, Pause, Stop, send a job. Only at the engraver's own computer (request
  from localhost with no forwarding marks): Start, Resume, moves, home, zero,
  fire, Machine settings, connect. Never add a way round it through the relay.
  The bridge also checks every job (plain moves and laser words only, inside
  the bed, within top power), refuses to start with GRBL laser mode off, caps
  test fire at 5% for 15 s. `bridge/burn/test_bridge.py` checks all of it.
- **Owner rule: the sheet is the bed.** Where the art sits on the sheet is
  exactly where it burns; homing only tells the engraver where it is. So on an
  engraver with homing switches Set zero is refused, Home also clears any
  shifted zero (`G92.1`), and Start is refused while a work offset is in force.
- What the owner's two engravers reported (`bridge/burn/investigate/`, run on
  each PC): GRBL 1.1h, CH340 at 115200, homing on (`$22=1`), laser mode on,
  `$30=1000`, positive coordinates from the home corner, soft limits off. One
  rests ~6 mm from zero after homing (its zero is on the switches), hence the
  per-engraver **keep clear** margin (`edgeX`/`edgeY`): jobs and moves stay out
  of it and a job ends there instead of at 0,0. LightBurn leaves DTR off for
  them, so the bridge does too (`dtr` in machine.json).
- Controls: **Trace outline** is the one check before a burn (owner,
  2026-12-15: Frame and Trace outline were the same thing, and a frame with
  the laser off shows nothing, so there is no Frame button). It draws round
  what is on the sheet (selected, or everything; whole art = one box, each
  object = its own edge) with the laser at the test-fire power, never above
  5%, in M4, prepared or not; only with an empty sheet and a job loaded does
  it go round that job. The bridge checks it like a job (`/burn-api/trace`,
  machine-only). The bridge still has a `frame` action; the page no longer
  uses it.
- **Prepare / Start is one button** (owner's choice; there is no Send button).
  Prepare makes the job from the sheet and loads it (from anywhere); the page
  sends a fingerprint of the sheet as the job's `tag`, and while the loaded
  job's tag matches the sheet the button reads Start (machine-only). Change
  the sheet and it is Prepare again. A summary (time, size, corner, top
  power) shows above the buttons.
- **Design / Monitor** (owner: like CAD and Print in one app; switch in the
  bar). Monitor opens by itself when a burn starts on the picked engraver and
  (a burn found already running shows the Prepare button as In progress,
  which leads there). It
  has only progress, Pause / Resume, Stop, Clear trail and Back to Design; the
  drawing tools are hidden and the sheet can't be changed. The trail is kept
  only for a burn and drawn only in Monitor; the art shows under it only when
  the job was made from this sheet.
- **Office host** (`deploy/office_host.py`): keeps the list of engravers
  (`burn-machines.json`) and relays `/burn-api/m/<id>/...` to each bridge,
  marked as forwarded so it never counts as local. A bridge lists itself:
  it posts `/burn-api/announce` every minute, the host calls back at the
  address the request came from and lists it only if a bridge answers there
  (the entry follows a changed address). The page re-reads the list every few
  seconds and watches the engravers that are not picked too, so all of them
  can be seen, paused and stopped from one place. The Pi has none of this:
  there the page just shows "No engraver".
- **Lasers shown on this computer** (owner, 2026-12-11): Settings (the gear)
  lists the engravers with a tick each when there are two or more. Unlike the
  apps, the choice is kept **in the browser** (localStorage `studio.burn.hidden`,
  ids), so each engraver's computer can show just its own. A hidden engraver
  leaves the picker, the "other engravers" panel and the Machine list in that
  browser only. The engraver on this computer can't be hidden and the list is
  never emptied (`shownEngravers` in `model.ts`, tested).
- **Page** (`design/src/burn/`: `model.ts` pure and tested, `raster.ts` canvas
  scanning, `machine.ts` picker / controls / Machine tab, `ui.ts` the rest;
  built to `web/design/burn.js`). SnorbCAD's layout: toolbox (Select,
  Rectangle, Circle, Polygon, Pen, Text, Zoom, Picture; no gears or holes),
  the bed as the sheet, and on the right the **laser controls where SnorbCAD
  has its 3D view**, then Properties (follows the selection) / Layers / Machine.
  Millimetres inside; drawn x right, y down from the bed's rear-left;
  `toMachine` flips for the engraver's zero corner. A layer (colour) holds the
  burn settings: Line / Fill / Picture, power %, speed, passes, line spacing.
  Text and pictures are scanned (canvas), outlines are traced; G-code uses
  `M4` (power follows speed). Debug handle: `window.__burn`.
  Bar: File, Edit and Objects menus on the left, the name centred; under it a row
  that follows the selection (reference-point dots, X/Y/W/H, line up, space
  out, Group), mirrored with more detail in Properties. X/Y are measured at the
  picked reference dot of the selection's box, from the engraver's zero corner.
  Objects sharing `group` are picked, lined up and spaced as one. The sheet has
  rulers; grid lines at 1 / 10 / 50 / 100 mm, each darker (owner's choice).
- **Go to** (owner, 2026-12-15): X and Y boxes and a Go button above Fire in
  the controls (`goRow` in `machine.ts`). Type X, Tab, type Y, Tab lands on Go
  (`data-tabstop`, see `web/js/tabnext.js`), Return sends the head. The panel
  redraws with each status, so what was typed is kept (`goX`/`goY`) and the
  cursor is put back on Go after a redraw. Only on the engraver's own computer
  (greyed out elsewhere; the bridge refuses it too). The X / Y by the status
  is now a plain readout.
- **Library** (owner: apart from SnorbCAD's): two shelves, Designs
  (`/studio-api/burn`) and Templates (`/studio-api/burntemplates`). Save as…
  asks which.
- **Guide layer** (owner: "its own zero layer"): every design has one, first
  in the list (`GUIDE`, `guide: true`); what is on it shows dashed and is
  never engraved, and it can't be switched on, renamed or removed. Other
  layers are ticked on or off for the burn. `mainLayer()` is the first real
  layer: never assume `layers[0]`.
- **Templates are linked** (owner: the template is the master). A placed copy
  is ONE object (`kind: 'template'`, `tpl` = the template's name) holding no
  contents; it moves, turns, copies and pastes, and can't be stretched. The
  page reads each used template from the shelf (`tpls`), draws from it, and
  `expand()` flattens the sheet for the job, the bed check and the
  fingerprint; Prepare reads templates fresh. The **Template** view (third
  button, or double-click a copy) opens a template with the design stashed
  behind it; leaving saves it and every copy follows, on every design.
  **Unlink** turns a copy into ordinary objects (layers `free.<name>~…`). A
  template can't hold another template.
- Not built yet: outline-only lettering, node editing, the live trail is drawn
  from position polls (coarse on fast scans), real-machine tests.

## Open items

- SnorbCAD: angled faces (ROADMAP "Later"; an STL opened as a part steps them, `stlpart.ts`); a sphere tool in the shapes flyout (Insert › Sphere exists); owner feedback on recent rounds.
- Known bug: a gear whose hub diameter **equals** the tooth OD, plus a bore,
  loses most of its hub (coincident faces in `gearExtras`). Workaround: hub 0.1 mm smaller.
- Print page **Save**: when a live Z adjustment is beyond ±0.3, offer to move
  the probe `z_offset` instead of refusing.
- Printer: re-fit the Z safety switch for the thinner mat; pressure advance
  not tuned yet.
