@echo off
title SnorbBurn bridge
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0bridge.ps1"
pause
