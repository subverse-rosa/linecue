@echo off
rem Double-click me if Linecue stops responding.
rem Stops the server and watchdog, starts them again hidden,
rem and waits until the server actually answers before closing.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0yt-srt.ps1" restart
timeout /t 3 >nul
