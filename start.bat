@echo off
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Error: Node.js 20+ no esta instalado. Descargalo en https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Instalando dependencias de TeclaMesa...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

echo Iniciando TeclaMesa en tu navegador...
call npm start
