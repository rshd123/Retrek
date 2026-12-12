@echo off
title Retrek (backend + frontend)
cd /d "%~dp0"

if not exist "node_modules" call npm install
if not exist "backend\node_modules" call npm --prefix backend install
if not exist "frontend\node_modules" call npm --prefix frontend install

echo.
echo Starting Retrek backend (:5000) and frontend (:5173). Press Ctrl+C to stop both.
echo.

call npx concurrently -k -n backend,frontend -c blue,green "npm --prefix backend run dev" "npm --prefix frontend run dev"
