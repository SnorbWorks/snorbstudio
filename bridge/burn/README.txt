SnorbBurn bridge
================

A small program for the Windows computer that a laser engraver is plugged into.
It talks to the engraver (GRBL, over its COM port) and lets SnorbBurn, a tab in
SnorbStudio, send jobs to it and watch it. One copy per engraver computer; each
copy keeps its own engraver's settings (machine.json, made on first start).

Setting up an engraver computer
-------------------------------
1. Copy this whole folder onto the computer (anywhere, e.g. the Desktop).
2. Make a text file in it called studio.txt holding one line: the address of
   SnorbStudio on your network, for example   http://name-of-that-computer
3. Close LightBurn (only one program can use the COM port at a time).
4. Double-click start_burn_bridge.cmd. A window opens and stays open.
   The first time, Windows Firewall asks whether to allow it: allow it on
   private networks, or other computers cannot see this engraver.
5. On this computer open   http://localhost:8766/#burn
   Go to the Machine tab: pick the COM port, press Connect, then set the bed
   size and the zero corner (or press "Use what the engraver reports").
6. The engraver now shows up in SnorbBurn on every computer by itself, within
   a few seconds: the bridge tells SnorbStudio it is running. (If the bridge
   window says SnorbStudio can not reach this computer, Windows Firewall is
   blocking it: SnorbBurn still works on this computer. It can also be added
   by hand: Machine tab, Add engraver, with the address the window shows.)
7. To have it start by itself with Windows: double-click autostart_on.cmd.

Trying it with no engraver: pick the COM port "SIM". That is a pretend
engraver inside the bridge; nothing real moves.

What can be done from where
---------------------------
From any computer: watch, Pause, Stop, and Prepare (load) a job.
Only on the engraver's own computer (the page opened at localhost): Start,
Resume after a pause, moving the head, homing, setting zero, firing the laser,
and changing Machine settings. The bridge checks this itself.

What it will and will not send to the engraver
----------------------------------------------
Jobs are checked before they are accepted: only plain moves and laser on/off,
nothing outside the bed, nothing above the engraver's top power. A burn will
not start unless GRBL's laser mode ($32) is on, so the beam goes out whenever
the head stops. The Fire button is capped at 5% power and goes out by itself.
Stop turns the laser off first, then resets the engraver.

Laser safety is still yours: wear the right glasses, never leave a burn alone.

Testing (for developers)
------------------------
test_bridge.py runs the bridge's rules against the pretend engraver:
   python3 test_bridge.py <an address of this computer that is not localhost>
with a bridge running on port 8766, its COM port set to SIMx30.
