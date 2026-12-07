# SnorbBurn investigator: start it with INVESTIGATE.cmd (not this file).
#
# Looks over an engraver's Windows computer and writes down what the SnorbBurn bridge needs to know:
# Windows and its tools, the COM ports, LightBurn's own settings for the engraver, the network, and
# what the engraver itself reports. It installs nothing and changes nothing. The only thing it sends
# to the engraver are questions ($I, $$, $#, $G, $N, ?), which GRBL answers without moving or firing.
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pc = $env:COMPUTERNAME
$out = New-Object System.Collections.Generic.List[string]
function Say([string]$t) { $out.Add($t); Write-Host $t }
function Head([string]$t) { Say ''; Say ('=' * 70); Say $t; Say ('=' * 70) }
function Try-Do([string]$what, [scriptblock]$b) { try { & $b } catch { Say ("  (could not read " + $what + ": " + $_.Exception.Message + ")") } }
# things that are nobody else's business are left out of the copied LightBurn settings
$secret = '(?i)licen|serial.?key|email|e-mail|password|passwd|token|user.?name|\bkey\s*='

Say "SnorbBurn investigator 2"
Say ("Computer: " + $pc + "     " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))

# ---------------------------------------------------------------- Windows and its tools
Head '1. WINDOWS'
Try-Do 'Windows' {
  $os = Get-CimInstance Win32_OperatingSystem
  Say ("  " + $os.Caption + "  version " + $os.Version + "  " + $os.OSArchitecture)
  $cs = Get-CimInstance Win32_ComputerSystem
  Say ("  " + $cs.Manufacturer + " " + $cs.Model + ", memory " + [math]::Round($cs.TotalPhysicalMemory / 1GB, 1) + " GB")
}
Say ("  PowerShell " + $PSVersionTable.PSVersion + ", .NET runtime " + $PSVersionTable.CLRVersion)
Try-Do '.NET' { $r = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction Stop; Say ("  .NET Framework release " + $r.Release + " (" + $r.Version + ")") }
Say ("  Signed in as an administrator: " + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
Say ("  This folder: " + $here)
Try-Do 'screen' { Get-CimInstance Win32_VideoController | ForEach-Object { Say ("  Screen: " + $_.CurrentHorizontalResolution + " x " + $_.CurrentVerticalResolution) } }
Try-Do 'browsers' {
  foreach ($b in @(@('Chrome', "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"), @('Chrome', "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"),
                   @('Edge', "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"), @('Edge', "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"),
                   @('Firefox', "$env:ProgramFiles\Mozilla Firefox\firefox.exe"))) {
    if (Test-Path $b[1]) { Say ("  Browser: " + $b[0] + " " + (Get-Item $b[1]).VersionInfo.ProductVersion) }
  }
}
Try-Do 'sleep settings' { Say '  Power plan:'; (powercfg /getactivescheme) | ForEach-Object { Say ("    " + $_) } }

# ---------------------------------------------------------------- can this computer build the bridge?
Head '2. CAN IT BUILD THE BRIDGE'
$cs = Join-Path $here 'BurnBridge.cs'
if (Test-Path $cs) {
  try {
    Add-Type -TypeDefinition (Get-Content $cs -Raw) -ReferencedAssemblies 'System.dll' -IgnoreWarnings -ErrorAction Stop
    Say ("  Yes: BurnBridge.cs built here (bridge version " + [SnorbBurn.Server]::VERSION + "). It was not started.")
  } catch {
    Say '  NO: BurnBridge.cs did not build. The errors:'
    ($_ | Out-String).Split("`n") | Select-Object -First 60 | ForEach-Object { Say ("    " + $_.TrimEnd()) }
  }
} else { Say '  (BurnBridge.cs is not in this folder, so this was not tried.)' }

# ---------------------------------------------------------------- LightBurn
Head '3. LIGHTBURN'
$lbRunning = $false
$lbBed = New-Object System.Collections.Generic.List[string]
$found = @()
Try-Do 'LightBurn' {
  $p = Get-Process -Name 'LightBurn*' -ErrorAction SilentlyContinue
  if ($p) { $script:lbRunning = $true; Say '  LightBurn is RUNNING now (it holds the COM port, so the engraver cannot be asked: see section 6).' } else { Say '  LightBurn is not running.' }
  foreach ($e in @("$env:ProgramFiles\LightBurn\LightBurn.exe", "${env:ProgramFiles(x86)}\LightBurn\LightBurn.exe")) {
    if (Test-Path $e) { Say ("  Installed: " + $e + "  version " + (Get-Item $e).VersionInfo.ProductVersion) }
  }
}
$lbDir = Join-Path $env:LOCALAPPDATA 'LightBurn'
if (Test-Path $lbDir) {
  Say ("  Settings folder: " + $lbDir)
  Try-Do 'the settings folder' { Get-ChildItem $lbDir -File | Sort-Object LastWriteTime -Descending | Select-Object -First 25 | ForEach-Object { Say ("    " + $_.Name + "   " + $_.Length + " bytes   " + $_.LastWriteTime.ToString('yyyy-MM-dd')) } }
  $prefs = Join-Path $lbDir 'prefs.ini'
  if (Test-Path $prefs) {
    Say ''
    Say '  --- prefs.ini (licence, e-mail and key lines left out; long lines cut) ---'
    Try-Do 'prefs.ini' {
      $n = 0
      foreach ($line in (Get-Content $prefs)) {
        if ($line -match $secret) { Say '    [a line left out]'; continue }
        if ($line -match '(?i)"(Width|Height|MirrorX|MirrorY|CutOrigin|HomeOnStartup|BaudRate|CommPort|DisplayName|S_Scale|EnableDTR|EnableGrblJCommand|LaserFire_Power|StartGCode|EndGCode|UserOriginX|UserOriginY|TransferMode)"' -and $line.Length -lt 400) { $lbBed.Add($line.Trim()) }
        if ($line.Length -gt 3000) { $line = $line.Substring(0, 3000) + ' ...[cut]' }
        Say ("    " + $line); $n++
        if ($n -gt 1500) { Say '    ...[the rest cut]'; break }
      }
    }
  } else { Say '  (no prefs.ini there)' }
} else { Say '  (no LightBurn settings folder for this Windows user)' }
Try-Do 'LightBurn files' {
  Say ''
  Say '  Recent LightBurn files in Documents and on the Desktop (names only):'
  foreach ($d in @([Environment]::GetFolderPath('MyDocuments'), [Environment]::GetFolderPath('Desktop'))) {
    Get-ChildItem $d -Recurse -Include *.lbrn, *.lbrn2 -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 10 |
      ForEach-Object { Say ("    " + $_.FullName + "   " + $_.LastWriteTime.ToString('yyyy-MM-dd')) }
  }
}

# ---------------------------------------------------------------- COM ports
Head '4. COM PORTS'
$ports = @()
Try-Do 'the port list' { $script:ports = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique; Say ("  Ports Windows lists: " + ($(if ($ports) { $ports -join ', ' } else { 'none' }))) }
$usbPorts = @()
Try-Do 'the devices' {
  Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\(COM\d+\)' } | ForEach-Object {
    Say ("  " + $_.Name)
    Say ("      maker: " + $_.Manufacturer + "   driver: " + $_.Service + "   status: " + $_.Status)
    Say ("      id: " + $_.PNPDeviceID)
    if ($_.PNPDeviceID -match '^(USB|FTDIBUS)' -and $_.Name -match '\((COM\d+)\)') { $script:usbPorts += $Matches[1] }
  }
}
Try-Do 'USB devices' {
  Say ''
  Say '  Everything plugged in by USB:'
  Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPDeviceID -like 'USB\VID*' } | ForEach-Object { Say ("    " + $_.Name + "   [" + (($_.PNPDeviceID -split '\\')[1]) + "]") }
}

# ---------------------------------------------------------------- network
Head '5. NETWORK'
Say ("  Computer name: " + $pc)
Try-Do 'addresses' { Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | ForEach-Object { Say ("  Address: " + $_.IPAddress + "/" + $_.PrefixLength + "   on " + $_.InterfaceAlias + "   (" + $_.PrefixOrigin + ")") } }
Try-Do 'network kind' { Get-NetConnectionProfile | ForEach-Object { Say ("  Network '" + $_.Name + "' on " + $_.InterfaceAlias + " is set as: " + $_.NetworkCategory) } }
Try-Do 'firewall' { Get-NetFirewallProfile | ForEach-Object { Say ("  Firewall, " + $_.Name + " networks: " + $(if ($_.Enabled) { 'on' } else { 'off' }) + ", incoming by default: " + $_.DefaultInboundAction) } }
Try-Do 'port 8766' {
  try { $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 8766); $l.Start(); $l.Stop(); Say '  Port 8766 (the bridge''s) is free.' }
  catch { Say ("  Port 8766 is NOT free: " + $_.Exception.Message) }
}
Try-Do 'drives' { Say '  Network drives:'; Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 4 } | ForEach-Object { Say ("    " + $_.DeviceID + "  " + $_.ProviderName) } }
$studioFile = Join-Path $here 'studio.txt'
if (Test-Path $studioFile) {
  $studio = (Get-Content $studioFile -Raw).Trim().TrimEnd('/')
  Say ("  SnorbStudio's address (from studio.txt): " + $studio)
  try {
    $rq = [System.Net.WebRequest]::Create($studio + '/studio-api/settings'); $rq.Timeout = 6000
    $rs = $rq.GetResponse(); $sr = New-Object System.IO.StreamReader($rs.GetResponseStream()); $body = $sr.ReadToEnd(); $rs.Close()
    Say ("  It answers from here: " + $body.Substring(0, [Math]::Min(200, $body.Length)))
  } catch { Say ("  It does NOT answer from here: " + $_.Exception.Message) }
} else { Say '  (no studio.txt in this folder, so reaching SnorbStudio was not tried)' }

# ---------------------------------------------------------------- the engraver itself
Head '6. THE ENGRAVER'
function Ask-Grbl([string]$name, [int]$baud) {
  $sp = New-Object System.IO.Ports.SerialPort $name, $baud, 'None', 8, 'One'
  $sp.ReadTimeout = 200; $sp.WriteTimeout = 1500; $sp.DtrEnable = $true; $sp.RtsEnable = $true; $sp.NewLine = "`n"
  $got = New-Object System.Collections.Generic.List[string]
  $grbl = $false
  $set = @{}
  $info = ''
  try {
    $sp.Open()
    # opening the port restarts most of these boards: give it time to say hello
    $t = [DateTime]::Now.AddSeconds(3); $buf = ''
    while ([DateTime]::Now -lt $t) { try { $buf += $sp.ReadExisting() } catch { }; Start-Sleep -Milliseconds 100 }
    $sp.Write("`r`n"); Start-Sleep -Milliseconds 300; try { $buf += $sp.ReadExisting() } catch { }
    $got.Add('  [on opening] ' + (($buf -replace "`r", '') -replace "`n", ' | '))
    foreach ($q in @('$I', '$$', '$#', '$G', '$N', '?')) {
      if ($q -eq '?') { $sp.Write('?') } else { $sp.Write($q + "`n") }
      $t = [DateTime]::Now.AddSeconds(2.5); $ans = ''
      while ([DateTime]::Now -lt $t) {
        try { $ans += $sp.ReadExisting() } catch { }
        if ($q -eq '?') { if ($ans -match '>') { break } } elseif ($ans -match '(?m)^(ok|error:\d+)\s*$') { break }
        Start-Sleep -Milliseconds 60
      }
      if ($ans -match 'ok|Grbl|<') { $grbl = $true }
      $got.Add('  [' + $q + ']')
      foreach ($l in ($ans -replace "`r", '').Split("`n")) {
        if ($l.Trim().Length) { $got.Add('      ' + $l.Trim()) }
        if ($l -match '^\s*\$(\d+)=([-\d.]+)') { $set[$Matches[1]] = $Matches[2] }
        if ($l -match '^\s*\[(VER|OPT):') { $info += $l.Trim() + ' ' }
      }
    }
  } catch { $got.Add('  could not use the port: ' + $_.Exception.Message) }
  finally { try { $sp.Close() } catch { } }
  return @{ ok = $grbl; lines = $got; set = $set; info = $info }
}

if ($lbRunning) {
  Say '  SKIPPED: LightBurn is running and holds the port. Close LightBurn and run INVESTIGATE again.'
} elseif (-not $usbPorts) {
  Say '  No USB COM port was found. Is the engraver plugged in and switched on? (Switch it on and run INVESTIGATE again.)'
} else {
  Write-Host ''
  Write-Host 'About to ask the engraver for its settings.' -ForegroundColor Yellow
  Write-Host 'Only questions are sent: nothing moves and the laser is not fired. The engraver should be switched on and idle.'
  Write-Host 'On some engravers the board restarts when its port is opened (a click or a twitch is normal).'
  $go = Read-Host 'Press Enter to go on, or type N and Enter to skip this part'
  if ($go -match '^[nN]') { Say '  SKIPPED: you chose not to ask the engraver.' }
  else {
    foreach ($name in ($usbPorts | Sort-Object -Unique)) {
      $answered = $false
      foreach ($baud in @(115200, 250000, 57600, 9600)) {
        Say ("  " + $name + " at " + $baud + " baud:")
        $r = Ask-Grbl $name $baud
        $r.lines | ForEach-Object { Say ("  " + $_) }
        if ($r.ok) { Say ("  >>> " + $name + " answers like GRBL at " + $baud + " baud."); $answered = $true; $found += @{ port = $name; baud = $baud; set = $r.set; info = $r.info }; break }
      }
      if (-not $answered) { Say ("  >>> " + $name + " did not answer like GRBL at any speed tried.") }
    }
  }
}

# ---------------------------------------------------------------- the short version
Head '7. WHAT WAS FOUND (the short version)'
if ($found) {
  foreach ($f in $found) {
    $g = $f.set
    function V([string]$k) { if ($g.ContainsKey($k)) { return $g[$k] } else { return '?' } }
    Say ("  Engraver on " + $f.port + " at " + $f.baud + " baud.  " + $f.info)
    Say ("    BED SIZE the engraver reports (its travel):  " + (V '130') + " mm across (X)  x  " + (V '131') + " mm deep (Y)      [`$130, `$131]")
    if ((V '130') -eq '?') { Say '      (it did not give its settings: it may be in an alarm, or not be GRBL)' }
    elseif (([double](V '130')) -ge 1000 -or ([double](V '131')) -ge 1000 -or ([double](V '130')) -le 50) { Say '      (that looks like a number nobody ever set: trust LightBurn''s size below, or measure the travel)' }
    Say ("    Homing switches in use: " + $(if ((V '22') -eq '?') { '?' } elseif ([double](V '22') -ne 0) { 'yes' } else { 'no' }) + "   [`$22=" + (V '22') + "]     homing direction mask [`$23=" + (V '23') + "]   soft limits [`$20=" + (V '20') + "]")
    Say ("    Top power number (S for 100%): " + (V '30') + "   [`$30]     lowest [`$31=" + (V '31') + "]     laser mode: " + $(if ((V '32') -eq '1') { 'ON' } elseif ((V '32') -eq '?') { '?' } else { 'OFF' }) + "   [`$32=" + (V '32') + "]")
    Say ("    Top speed: X " + (V '110') + ", Y " + (V '111') + " mm/min   [`$110, `$111]     acceleration: X " + (V '120') + ", Y " + (V '121') + " mm/s2")
    Say ("    Steps per mm: X " + (V '100') + ", Y " + (V '101') + "     direction mask [`$3=" + (V '3') + "]")
  }
} else { Say '  The engraver was not asked or did not answer, so its own bed size is not known yet (see section 6).' }
Say ''
if ($lbBed.Count) {
  Say '  What LightBurn has saved that looks like bed size, origin corner and port (from prefs.ini):'
  $lbBed | Select-Object -First 80 | ForEach-Object { Say ("    " + $_) }
} else { Say '  Nothing about bed size was picked out of LightBurn''s settings (the full file, if there is one, is in section 3).' }
Say ''
Say '  Worth checking by eye, since no program can see it: which corner the head sits in when the engraver'
Say '  is at X0 Y0 (front-left, front-right, rear-left or rear-right as you stand in front of it).'

# ---------------------------------------------------------------- save it
Head 'END'
# the computer's name and the time go in the file name, so one stick can go round several computers
$file = 'SnorbBurn report - ' + $pc + ' ' + (Get-Date -Format 'yyyy-MM-dd HHmm') + '.txt'
$saved = @()
foreach ($d in @($here, [Environment]::GetFolderPath('Desktop'))) {
  try { $out | Set-Content -Path (Join-Path $d $file) -Encoding UTF8; $saved += (Join-Path $d $file) } catch { }
}
Write-Host ''
if ($saved) { Write-Host 'The report was saved as:' -ForegroundColor Green; $saved | ForEach-Object { Write-Host ("  " + $_) } }
else { Write-Host 'The report could not be saved. Select the text in this window and copy it instead.' -ForegroundColor Red }
Write-Host 'Have a look through it before passing it on: it names this computer, its network addresses and LightBurn''s settings.'
