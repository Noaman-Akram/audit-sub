@echo off
rem Signs this PC's Antigravity CLI (agy) in with a second Google account, so the PC uses that account's quota.
rem agy keeps ONE sign-in per Windows user (Windows Credential Manager item "gemini:antigravity"), so this REPLACES the
rem CLI sign-in on this PC. It removes only this PC's local copy: no /logout, which could cancel the other account's sign-in on GitHub too.
echo This replaces the Antigravity CLI sign-in on this PC with another Google account.
set /p OK=Type YES to continue: 
if /i not "%OK%"=="YES" (echo Nothing changed. & pause & exit /b)
cmdkey /delete:gemini:antigravity >nul 2>&1
echo.
echo Sign in with the OTHER Google account in the window that opens. When it shows the prompt, type /exit
agy
echo.
agy usage
echo.
echo Done. The runner uses this account from its next restart (close and reopen START.bat, or restart the PC).
pause
