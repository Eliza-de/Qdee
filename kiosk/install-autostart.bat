@echo off
rem Start the kiosk display automatically when this Windows user logs in.
rem Usage:  install-autostart.bat <screen-id> [server-url]
rem Remove: delete "Qdee Display <screen-id>.lnk" from  shell:startup
set "SCREEN=%~1"
set "SERVER=%~2"
if "%SCREEN%"=="" (
  echo Usage: %~nx0 ^<screen-id^> [server-url]
  exit /b 1
)
set "LNK=%AppData%\Microsoft\Windows\Start Menu\Programs\Startup\Qdee Display %SCREEN%.lnk"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath='%~dp0display-kiosk.bat'; $s.Arguments='%SCREEN% %SERVER%'; $s.WindowStyle=7; $s.Save()"
echo Created: %LNK%
