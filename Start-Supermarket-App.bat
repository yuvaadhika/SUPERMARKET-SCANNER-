@echo off
title SmartMart Supermarket Attendance & Payroll App
cd /d "%~dp0"
echo ===========================================================
echo   Starting SmartMart Supermarket Attendance & Payroll App
echo ===========================================================
start "" http://localhost:3000
node server.js
pause
