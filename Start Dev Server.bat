@echo off
title SC Cargo Manifest - Dev Server
cd /d "%~dp0"
start "" msedge "http://localhost:5173"
call npm run dev
pause
