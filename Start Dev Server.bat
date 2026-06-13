@echo off
title SC Cargo Manifest - Dev Server
cd /d "%~dp0"
call npm run dev -- --open
pause
