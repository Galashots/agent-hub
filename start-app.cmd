@echo off
rem Try an Agent Hub build on an isolated test port against a safe snapshot copy of your local data.
rem   start-app            start (or reuse) the test copy and open it
rem   start-app -FreshCopy re-copy the source data first
rem   start-app -Stop      stop the test copy
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-app.ps1" %*
if errorlevel 1 pause
