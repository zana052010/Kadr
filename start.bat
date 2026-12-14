@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [KADR] Node.js ne naiden. Ustanovite Node.js 20+ s https://nodejs.org
    pause
    exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
    echo [KADR] FFmpeg ne naiden v PATH. Ustanovite FFmpeg: winget install Gyan.FFmpeg
    pause
    exit /b 1
)

if not exist "backend\.venv\Scripts\python.exe" (
    echo [KADR] Sozdanie Python venv i ustanovka zavisimostei...
    python -m venv backend\.venv
    backend\.venv\Scripts\python.exe -m pip install --upgrade pip
    backend\.venv\Scripts\pip.exe install -r backend\requirements.txt
)

if not exist "node_modules" (
    echo [KADR] Ustanovka zavisimostei Electron i UI...
    call npm install
    if exist "node_modules\electron\install.js" node node_modules\electron\install.js
    if exist "node_modules\esbuild\install.js" node node_modules\esbuild\install.js
)

if "%1"=="--dev" (
    echo [KADR] Zapusk v rezhime razrabotki...
    call npm run dev
) else (
    if not exist "dist\index.html" (
        echo [KADR] Sborka prilozheniya...
        call npm run build
    )
    if not exist "dist-electron\main.cjs" (
        call npm run build:electron
    )
    echo [KADR] Zapusk KADR Studio...
    call npx electron .
)
