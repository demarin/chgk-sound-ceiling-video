@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ОШИБКА] Node.js не найден в системе!
    echo Пожалуйста, установите Node.js версии 18 или выше с официального сайта:
    echo https://nodejs.org/
    echo.
    pause
    exit /b 1
)

if not defined PORT set PORT=3000

echo Запуск пульта «Что? Где? Когда?» на порту %PORT%...
echo OBS Browser Source (локально): http://localhost:%PORT%/obs-audio.html
echo (Сетевой LAN-адрес для второго ПК с OBS будет выведен сервером ниже)
echo Памятка OBS Browser Source:
echo   - Control audio via OBS = ON
echo   - Shutdown source when not visible = OFF
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%PORT%"
node server.mjs

if errorlevel 1 (
    echo.
    echo Сервер завершился с ошибкой.
    pause
    exit /b 1
)
