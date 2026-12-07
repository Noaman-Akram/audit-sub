@echo off
rem One time: makes the audit runner start by itself (minimized) every time you sign in to Windows.
rem It puts a shortcut to START.bat in your Startup folder. To undo: delete "Audit runner" from that folder (Win+R, shell:startup).
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Audit runner.lnk"
set "TGT=%~dp0START.bat"
set "WD=%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath=$env:TGT; $s.WorkingDirectory=$env:WD; $s.WindowStyle=7; $s.Description='Audit runner'; $s.Save()"
if exist "%LNK%" (
  echo Autostart installed. From now on, turning the PC on and signing in starts the runner.
  echo Starting it now as well...
  start "Audit runner (My PC)" /min "%TGT%"
) else (
  echo Could not create the shortcut in the Startup folder.
)
pause
