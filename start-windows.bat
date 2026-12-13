@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found in PATH!
    echo Please install Node.js LTS ^(v18+^):
    echo   winget install --id OpenJS.NodeJS.LTS -e --source winget
    echo Or download from: https://nodejs.org/
    echo Then close and reopen the terminal and run .\start-windows.bat again.
    echo.
    pause
    exit /b 1
)

if not defined PORT set PORT=3000

echo Starting ChGK Operator Console on port %PORT%...
echo Operator URL:           http://localhost:%PORT%
echo OBS Audio URL ^(local^):  http://localhost:%PORT%/obs-audio.html
echo ^(LAN URL for second OBS PC will be printed by server below^)
echo OBS Browser Source settings:
echo   - Control audio via OBS = ON
echo   - Shutdown source when not visible = OFF
echo.
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%PORT%"
node server.mjs

if errorlevel 1 (
    echo.
    echo Server exited with an error.
    pause
    exit /b 1
)
