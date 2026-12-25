@echo off
cd /d "%~dp0"
set PORT=8080
echo Starting Your Note on http://localhost:%PORT% ...
start "" "http://localhost:%PORT%"
where python >nul 2>nul
if %errorlevel%==0 (
  python -m http.server %PORT% --bind 127.0.0.1
) else (
  py -m http.server %PORT% --bind 127.0.0.1
)
