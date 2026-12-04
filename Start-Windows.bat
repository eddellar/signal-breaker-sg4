@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is required to launch Signal-Breaker SG4.
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo [INFO] Building Signal-Breaker SG4 bundle...
  call npm.cmd run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)

echo Launching Signal-Breaker SG4 on fixed origin http://127.0.0.1:4175 ...
start "" "http://127.0.0.1:4175"
node serve.mjs
endlocal
