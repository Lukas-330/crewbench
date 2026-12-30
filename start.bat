@echo off
title Crewbench
cd /d "%~dp0"
where node >nul 2>nul || (echo Crewbench needs Node.js 22 or newer. Get it at https://nodejs.org & pause & exit /b 1)
node -e "process.exit(process.versions.node.split('.')[0] < 22 ? 1 : 0)" || (echo Your Node.js is too old. Get version 22 or newer at https://nodejs.org & pause & exit /b 1)
if not exist node_modules call npm install --no-audit --no-fund || (pause & exit /b 1)
node src\main.js
if errorlevel 1 pause
