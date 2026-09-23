@echo off
title Sara Hoshino Visualizer
echo.
echo   Checking for Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo.
    echo   ERROR: Node.js is not installed.
    echo   Download the LTS version from https://nodejs.org
    echo.
    pause
    exit /b 1
)

echo   Checking for ffmpeg...
ffmpeg -version >nul 2>&1
if errorlevel 1 (
    echo.
    echo   WARNING: ffmpeg not found in PATH.
    echo   Export will fall back to browser download.
    echo   To enable server export, add ffmpeg to PATH.
    echo.
)

echo.
echo   Starting Visualizer...
echo   Canonical URL: http://localhost:3000
echo   Always use localhost, not 127.0.0.1, so preset storage stays consistent.
echo   Close this window to stop.
echo.
node server.js
pause
