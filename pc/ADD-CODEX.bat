@echo off
rem Adds another Codex account for the PC runner. Does NOT touch the Codex desktop app login.
set /p N=Short name for this Codex account (e.g. acc2): 
if "%N%"=="" (echo No name given, nothing changed. & pause & exit /b)
set "CODEX_HOME=%USERPROFILE%\.audit-codex\%N%"
mkdir "%CODEX_HOME%" 2>nul
codex login --device-auth
echo Done. Restart START.bat to use it.
pause
