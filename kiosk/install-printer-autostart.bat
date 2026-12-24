@echo off
rem Start the Qdee ticket printer page automatically when this Windows user logs in.
rem Usage:  install-printer-autostart.bat <printer-url | printer-id> [server-url]
rem   e.g.  install-printer-autostart.bat http://192.168.1.10:3000/printer/printer1
rem Remove: delete the "Qdee Printer ....lnk" from  shell:startup
set "TARGET=%~1"
set "SERVER=%~2"
if "%TARGET%"=="" (
  echo Usage: %~nx0 ^<printer-url or printer-id^> [server-url]
  exit /b 1
)
set "NAME=%TARGET::=_%"
set "NAME=%NAME:/=_%"
set "LNK=%AppData%\Microsoft\Windows\Start Menu\Programs\Startup\Qdee Printer %NAME%.lnk"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath='%~dp0printer-kiosk.bat'; $s.Arguments='\"%TARGET%\" \"%SERVER%\"'; $s.WindowStyle=7; $s.Save()"
echo Created: %LNK%
echo The printer page opens at every log in, printing to the Windows printer QUEUE.
