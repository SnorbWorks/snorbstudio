# SnorbBurn bridge: start it with start_burn_bridge.cmd (not this file).
# Windows builds BurnBridge.cs on the spot; nothing has to be installed.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
try {
  Add-Type -TypeDefinition (Get-Content (Join-Path $here 'BurnBridge.cs') -Raw) -ReferencedAssemblies 'System.dll' -IgnoreWarnings
  [SnorbBurn.Server]::Run(8766, $here)
} catch {
  Write-Host ""
  Write-Host ("The bridge could not start: " + $_.Exception.Message) -ForegroundColor Red
  ($_ | Out-String) | Set-Content -Path (Join-Path ([Environment]::GetFolderPath('Desktop')) 'snorbburn_bridge_error.txt')
  Write-Host "The full error was saved to snorbburn_bridge_error.txt on the Desktop."
}
