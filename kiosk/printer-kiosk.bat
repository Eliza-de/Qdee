@echo off
rem Qdee ticket printer station: keeps a small icon in the notification area and prints WITHOUT the print dialog, to the Windows printer named QUEUE.
rem Run this on the PC that is connected to the thermal printer (the printer must be called QUEUE in Windows).
rem Usage:  printer-kiosk.bat <printer-url | printer-id> [server-url] [windows-printer-name]
rem   e.g.  printer-kiosk.bat http://192.168.1.10:3000/printer/printer1
rem         printer-kiosk.bat printer2 http://192.168.1.10:3000          (the id of the printer made at /staff/printers)
rem   The Windows printer name is QUEUE unless a third parameter says otherwise.

set "TARGET=%~1"
set "SERVER=%~2"
set "WINPRINTER=%~3"
if "%WINPRINTER%"=="" set "WINPRINTER=QUEUE"
if "%TARGET%"=="" (
  echo Usage: %~nx0 ^<printer-url or printer-id^> [server-url] [windows-printer-name]
  exit /b 1
)
if "%SERVER%"=="" set "SERVER=http://localhost:3000"
set "URL=%TARGET%"
if /i not "%TARGET:~0,4%"=="http" set "URL=%SERVER%/printer/%TARGET%"

rem Everything else is done by printer-tray.ps1: it makes the Windows printer the default, opens the printer page in a hidden browser window (that window prints,
rem with no print dialog) and keeps a small icon in the notification area (the ^ arrow at the bottom right) that shows which queue is being printed.
echo [MediQ] printing to the Windows printer: %WINPRINTER%   page: %URL%
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0printer-tray.ps1" -Url "%URL%" -WinPrinter "%WINPRINTER%"
