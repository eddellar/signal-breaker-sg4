@echo off
chcp 65001 >nul
setlocal
title Signal-Breaker SG4 便携版 - 新加坡中四 O-Level 英语词汇速记
cd /d "%~dp0"

if not exist "%~dp0app\index.html" (
  echo.
  echo [错误] 找不到程序目录 app\index.html 。
  echo 请先把压缩包完整解压到一个文件夹中，再双击 Start-SignalBreaker.bat 启动！
  echo.
  pause
  exit /b 1
)

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo [错误] 当前系统缺少 Windows PowerShell，无法启动本地便携服务。
  pause
  exit /b 1
)

echo.
echo 正在启动 Signal-Breaker SG4 便携版（免安装 / 自动本地存档）...
echo 复习进度将自动保存在本文件夹的 userdata\save.json 中。
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0app-server.ps1"
if errorlevel 1 (
  echo.
  echo [提示] 本地服务未能正常启动，请查看上方提示信息。
  pause
  exit /b 1
)

endlocal
