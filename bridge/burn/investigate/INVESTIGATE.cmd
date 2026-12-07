@echo off
title SnorbBurn investigator
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0investigate.ps1"
echo.
pause
