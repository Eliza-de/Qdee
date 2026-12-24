@echo off
rem Qdee queue display in kiosk mode (full screen, sound allowed without a tap).
rem Usage:  display-kiosk.bat <screen-id> [server-url]
rem   e.g.  display-kiosk.bat finance
rem         display-kiosk.bat lab-xray http://192.168.1.10:3000
rem Opens <server-url>/display/<screen-id>. Set up the screen once at /display/<screen-id> first.

set "SCREEN=%~1"
set "SERVER=%~2"
if "%SERVER%"=="" set "SERVER=http://localhost:3000"
if "%SCREEN%"=="" (
  echo Usage: %~nx0 ^<screen-id^> [server-url]
  exit /b 1
)

rem Find Chrome, fall back to Edge
set "BROWSER="
for %%P in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
) do if not defined BROWSER if exist %%P set "BROWSER=%%~P"
if not defined BROWSER (
  echo Chrome or Edge not found.
  exit /b 1
)

rem A separate profile per screen: the flags below are ignored if the browser is already running on another profile
"%BROWSER%" --kiosk "%SERVER%/display/%SCREEN%" ^
  --user-data-dir="%LocalAppData%\MediQ-Display-%SCREEN%" ^
  --autoplay-policy=no-user-gesture-required ^
  --no-first-run --noerrdialogs --disable-infobars --disable-session-crashed-bubble ^
  --disable-features=Translate
