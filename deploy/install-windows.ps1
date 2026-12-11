#Requires -Version 5.1
$ErrorActionPreference = "Stop"

Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "  Cai dat May chu NCH-AgentTranslate tren Windows / Windows Server" -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan

$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "[LOI] Chua cai Node.js 22+. Vui long tai Node.js 22 LTS tai https://nodejs.org roi chay lai." -ForegroundColor Red
    exit 1
}

$NodeVersion = node -v
Write-Host "[1/4] Phat hien Node.js: $NodeVersion" -ForegroundColor Green

if (-not (Test-Path "$RootDir\.env")) {
    Copy-Item "$RootDir\.env.example" "$RootDir\.env"
    Write-Host "[2/4] Da tao file cau hinh .env" -ForegroundColor Green
}

Write-Host "[3/4] Dang cai dat thu vien & bien dich he thong..." -ForegroundColor Yellow
npm install
npm run build

Write-Host "[4/4] Dang tao file khoi chay nhanh NCH-Start-Server.bat..." -ForegroundColor Yellow
$BatContent = @"
@echo off
title NCH-AgentTranslate Server
cd /d "$RootDir"
echo Dang khoi chay may chu NCH-AgentTranslate tai http://localhost:3080 ...
start "" http://localhost:3080
npm start
pause
"@
Set-Content -Path "$RootDir\NCH-Start-Server.bat" -Value $BatContent -Encoding ASCII

Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host "  CAI DAT THANH CONG!" -ForegroundColor Green
Write-Host "  - Nhan dup vao file 'NCH-Start-Server.bat' de chay he thong." -ForegroundColor White
Write-Host "  - Truy cap: http://localhost:3080" -ForegroundColor White
Write-Host "  - De dung chung trong mang LAN voi HTTPS cho dien thoai, chay Docker Compose trong thu muc deploy/." -ForegroundColor White
Write-Host "================================================================" -ForegroundColor Green
