@echo off
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Building frontend...
  call npm run build:web
)
if not exist "dist-electron\electron\main.js" (
  echo Building Electron main process...
  call npm run build:electron
)
echo Launching NetPulse Proxy...
call npx electron .
