@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

:: ============================================================================
:: RoomSync — Windows Quick Start Script (Double-click or run via CMD/PS)
:: Usage:
::   start.bat           Khoi dong Backend (:5000) + Frontend (:5173)
::   start.bat dev       Tuong tu nhu tren
::   start.bat setup     Cai dependencies, tao .env, migrate & seed DB
::   start.bat db        Chi khoi dong PostgreSQL bang Docker
::   start.bat docker    Build va chay toan bo stack bang Docker Compose
::   start.bat stop      Dung Docker Compose (va dong cua so dev neu co)
::   start.bat help      Xem huong dan
:: ============================================================================

set "ROOT_DIR=%~dp0"
set "BACKEND_DIR=%ROOT_DIR%backend"
set "FRONTEND_DIR=%ROOT_DIR%frontend"
set "CMD=%~1"
if "%CMD%"=="" set "CMD=dev"

if /I "%CMD%"=="dev"    goto :cmd_dev
if /I "%CMD%"=="setup"  goto :cmd_setup
if /I "%CMD%"=="db"     goto :cmd_db
if /I "%CMD%"=="docker" goto :cmd_docker
if /I "%CMD%"=="stop"   goto :cmd_stop
if /I "%CMD%"=="help"   goto :cmd_help
if /I "%CMD%"=="-h"     goto :cmd_help
if /I "%CMD%"=="--help" goto :cmd_help

echo [ERROR] Lenh khong hop le: "%CMD%"
goto :cmd_help

:: ----------------------------------------------------------------------------
:check_node
where node >nul 2>&1 || (
    echo [ERROR] Khong tim thay Node.js. Vui long cai dat Node.js truoc khi chay.
    pause
    exit /b 1
)
where npm >nul 2>&1 || (
    echo [ERROR] Khong tim thay npm.
    pause
    exit /b 1
)
exit /b 0

:ensure_env
if not exist "%BACKEND_DIR%\.env" (
    if exist "%BACKEND_DIR%\.env.example" (
        copy /Y "%BACKEND_DIR%\.env.example" "%BACKEND_DIR%\.env" >nul
        echo [WARN] Da tao backend\.env tu .env.example — hay kiem tra DATABASE_URL va GEMINI_API_KEY.
    ) else (
        echo [ERROR] Thieu backend\.env va khong tim thay .env.example.
        pause
        exit /b 1
    )
)
exit /b 0

:ensure_deps
if not exist "%BACKEND_DIR%\node_modules" (
    echo [RoomSync] Dang cai dependencies cho backend...
    pushd "%BACKEND_DIR%"
    call npm install || (popd & pause & exit /b 1)
    popd
)
if not exist "%FRONTEND_DIR%\node_modules" (
    echo [RoomSync] Dang cai dependencies cho frontend...
    pushd "%FRONTEND_DIR%"
    call npm install || (popd & pause & exit /b 1)
    popd
)
exit /b 0

:ensure_prisma
if not exist "%BACKEND_DIR%\node_modules\.prisma\client" (
    echo [RoomSync] Dang generate Prisma Client...
    pushd "%BACKEND_DIR%"
    call npx prisma generate || (popd & pause & exit /b 1)
    popd
)
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_dev
call :check_node || exit /b 1
call :ensure_env || exit /b 1
call :ensure_deps || exit /b 1
call :ensure_prisma || exit /b 1

echo.
echo =========================================
echo   RoomSync — Local Development Server
echo =========================================
echo   Frontend : http://localhost:5173
echo   Backend  : http://localhost:5000
echo   API Docs : http://localhost:5000/api-docs
echo =========================================
echo.

echo [RoomSync] Dang mo cua so Backend...
start "RoomSync Backend (:5000)" /D "%BACKEND_DIR%" cmd /k "npm run dev"

echo [RoomSync] Dang mo cua so Frontend...
start "RoomSync Frontend (:5173)" /D "%FRONTEND_DIR%" cmd /k "npm run dev"

echo [OK] Da khoi dong ca 2 server!
echo      (De dung: dong 2 cua so terminal hoac chay 'start.bat stop')
timeout /t 3 /nobreak >nul
start "" "http://localhost:5173"
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_setup
call :check_node || exit /b 1
call :ensure_env || exit /b 1

echo [RoomSync] Cai dat dependencies backend...
pushd "%BACKEND_DIR%"
call npm install || (popd & pause & exit /b 1)
echo [RoomSync] Generate Prisma Client va dong bo database...
call npx prisma generate || (popd & pause & exit /b 1)
call npx prisma db push || (popd & pause & exit /b 1)
echo [RoomSync] Seed du lieu mau...
call npm run db:seed || (popd & pause & exit /b 1)
popd

echo [RoomSync] Cai dat dependencies frontend...
pushd "%FRONTEND_DIR%"
call npm install || (popd & pause & exit /b 1)
popd

echo.
echo [OK] Thiet lap hoan tat! Double-click 'start.bat' de khoi dong.
pause
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_db
where docker >nul 2>&1 || (
    echo [ERROR] Khong tim thay Docker. Vui long mo Docker Desktop truoc.
    pause
    exit /b 1
)
echo [RoomSync] Khoi dong PostgreSQL (Docker)...
pushd "%ROOT_DIR%"
docker compose up -d db
popd
echo [OK] PostgreSQL dang chay tai localhost:5432.
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_docker
where docker >nul 2>&1 || (
    echo [ERROR] Khong tim thay Docker. Vui long mo Docker Desktop truoc.
    pause
    exit /b 1
)
echo [RoomSync] Build va khoi dong toan bo stack bang Docker Compose...
pushd "%ROOT_DIR%"
docker compose up --build
popd
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_stop
echo [RoomSync] Dang dung RoomSync Backend / Frontend...
taskkill /FI "WINDOWTITLE eq RoomSync Backend*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq RoomSync Frontend*" /T /F >nul 2>&1
where docker >nul 2>&1 && (
    pushd "%ROOT_DIR%"
    docker compose down >nul 2>&1
    popd
)
echo [OK] Da dung xong.
exit /b 0

:: ----------------------------------------------------------------------------
:cmd_help
echo.
echo RoomSync — Windows Quick Start Script
echo.
echo Cach dung:
echo   start.bat [command]   (hoac double-click truc tiep file start.bat)
echo.
echo Commands:
echo   dev       Khoi dong Backend (:5000) + Frontend (:5173) va mo trinh duyet (mac dinh)
echo   setup     Cai dependencies, tao .env, chay Prisma migrate va seed DB
echo   db        Chi khoi dong PostgreSQL qua Docker Compose
echo   docker    Build va chay toan bo he thong bang Docker Compose
echo   stop      Dong cua so Backend/Frontend va dung Docker Compose
echo   help      Hien thi huong dan nay
echo.
exit /b 0
