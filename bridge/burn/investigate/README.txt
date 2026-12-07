SnorbBurn investigator
======================

Run this once on each engraver's Windows computer, before the SnorbBurn bridge
goes on it. It writes a report of what the bridge needs to know. It installs
nothing and changes nothing on the computer.

How
---
1. Copy this folder onto the computer (a USB stick or a shared drive is fine;
   it can be run straight from there).
2. Switch the engraver on and leave it idle. Close LightBurn (while LightBurn is
   open it holds the engraver's port and the engraver cannot be asked).
3. Double-click INVESTIGATE.cmd. If Windows asks whether to run it, say yes.
4. When it asks, press Enter to let it question the engraver.
5. It saves "SnorbBurn report - <computer name> <date time>.txt" in this folder
   and on the Desktop. Bring that file back. One stick can go round several
   computers: each run makes its own file and nothing is written over.

What it looks at
----------------
- Windows, PowerShell and .NET versions, browsers, power plan.
- Whether this computer can build the bridge (it builds BurnBridge.cs from this
  folder without starting it).
- LightBurn: version, whether it is running, and its settings file, which holds
  the engraver's bed size, origin corner and port as LightBurn knows them.
  Lines that look like a licence, e-mail or key are left out.
- COM ports and what is plugged in by USB.
- Network: computer name, addresses, whether the network is Private or Public,
  the firewall, whether the bridge's port is free, and (if a studio.txt with
  SnorbStudio's address is in this folder) whether SnorbStudio answers.
- The engraver's BED SIZE, two ways: the travel the engraver itself reports
  (GRBL $130 and $131) and the size LightBurn has saved for it. Both are in
  the short version at the end of the report, with homing, top power and speed.
- The engraver: it opens the port and sends only questions ($I, $$, $#, $G, $N
  and ?). GRBL answers those without moving or firing. Opening the port
  restarts some boards, which is harmless.

The report names the computer and its network addresses: keep it out of
anything public.
