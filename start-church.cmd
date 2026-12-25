@echo off
setlocal
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 26.x was not found in PATH.
  pause
  exit /b 1
)
node.exe "%~dp0src\church-server.js" --open
if errorlevel 1 (
  pause
  exit /b 1
)
