@echo off
cd /d "%~dp0"
title Claude Monitor
node server.js --background --open
if errorlevel 1 pause
