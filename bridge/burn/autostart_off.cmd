@echo off
rem Stops the SnorbBurn bridge from starting by itself.
powershell -NoProfile -Command "Remove-Item ([Environment]::GetFolderPath('Startup')+'\SnorbBurn bridge.lnk') -ErrorAction SilentlyContinue"
echo Done. The SnorbBurn bridge will no longer start by itself.
pause
