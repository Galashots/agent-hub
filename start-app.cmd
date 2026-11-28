@echo off
rem Try the new Agent Hub app on a test port against a copy of the live data. See docs\KURT-QUICKSTART.md.
rem   start-app            start (or reuse) the test copy and open it
rem   start-app -FreshCopy re-copy the live data first
rem   start-app -Stop      stop the test copy
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-app.ps1" %*
if errorlevel 1 pause
