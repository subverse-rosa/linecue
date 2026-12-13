@echo off
rem Double-click me once: puts Linecue in the Start menu and opens it.
rem The first time, Linecue then shows a page that downloads what it needs.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0yt-srt.ps1" app -Start
if errorlevel 1 pause
