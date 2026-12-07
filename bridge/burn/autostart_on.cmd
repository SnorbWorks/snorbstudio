@echo off
rem Makes the SnorbBurn bridge start by itself each time this Windows user signs in.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\SnorbBurn bridge.lnk'); $s.TargetPath='%~dp0start_burn_bridge.cmd'; $s.WorkingDirectory='%~dp0'; $s.WindowStyle=7; $s.Save()"
if errorlevel 1 (echo Could not set it up.) else (echo Done. The SnorbBurn bridge will now start by itself when you sign in to Windows.)
echo It starts from this folder, so do not move or rename the folder afterwards.
pause
