@echo off
title Audit runner (My PC)
cd /d "%~dp0.."
git pull -q
call npm install --omit=dev --silent
:loop
node pc\start.mjs
echo Restarting in 30s...
timeout /t 30 >nul
goto loop
