@echo off
rem Thin shim - all the logic lives in yt-srt.ps1
rem   yt-srt.bat setup | start | stop | restart | status | logs | run | autostart | update
rem All on one line: an update may replace this file while it runs.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0yt-srt.ps1" %* & (if "%~1"=="" pause) & exit /b
