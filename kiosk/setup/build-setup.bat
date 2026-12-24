@echo off
rem Builds Qdee-Setup.exe next to this file (needs nothing but Windows).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-setup.ps1"
