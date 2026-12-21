@echo off
rem ─────────────────────────────────────────────────────────────────────────
rem  Holobox kiosk launcher (Windows): starts the local server, then Chrome
rem  full screen on the app. Put a shortcut to this file in shell:startup
rem  to launch automatically after login. See README.md.
rem ─────────────────────────────────────────────────────────────────────────
setlocal
cd /d "%~dp0"
set PORT=5180
set URL=http://localhost:%PORT%/

rem Start the server minimised (skip if it is already running).
powershell -NoProfile -Command "if (-not (Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue)) { exit 1 }"
if errorlevel 1 start "Drone server" /min cmd /c "node server.js"

rem Wait until the server answers.
:wait
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing %URL% -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (timeout /t 1 /nobreak >nul & goto wait)

set CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe

rem --use-fake-ui-for-media-stream auto-accepts the camera prompt (no clicks on a kiosk).
rem A dedicated profile keeps this separate from normal browsing.
start "" "%CHROME%" --kiosk "%URL%" ^
  --user-data-dir="%~dp0.kiosk-profile" ^
  --use-fake-ui-for-media-stream ^
  --autoplay-policy=no-user-gesture-required ^
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble ^
  --disable-features=Translate,TranslateUI --overscroll-history-navigation=0 ^
  --no-first-run --disable-pinch --check-for-update-interval=31536000
endlocal
