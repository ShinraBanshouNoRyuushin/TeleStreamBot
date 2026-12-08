# TeleStream Bot — Option A Fair-Share 32 MiB TDLib Win64 Builder
# Prerequisites: Git, CMake, Visual Studio 2022 (C++ Desktop workload), vcpkg (or auto-bootstrapped below)
# Usage: Right-click -> Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File tdlib_patch\build_fairshare_tdjson_win64.ps1

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$PatchFile = Join-Path $PSScriptRoot "tdlib_fairshare_32mb_upload.patch"
$BuildWork = Join-Path $env:TEMP "tsb_tdlib_fairshare_build"

Write-Host "=== TeleStream Bot Option A: Building Fair-Share 32 MiB tdjson.dll (Win64) ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $BuildWork | Out-Null
Set-Location $BuildWork

if (-not (Test-Path "vcpkg")) {
    Write-Host "[1/5] Cloning vcpkg..."
    git clone https://github.com/Microsoft/vcpkg.git
    .\vcpkg\bootstrap-vcpkg.bat -disableMetrics
}

Write-Host "[2/5] Installing Win64 deps (gperf, openssl, zlib) via vcpkg..."
.\vcpkg\vcpkg.exe install gperf:x64-windows openssl:x64-windows zlib:x64-windows

if (-not (Test-Path "td")) {
    Write-Host "[3/5] Cloning official tdlib/td..."
    git clone --depth 1 https://github.com/tdlib/td.git
}

Set-Location (Join-Path $BuildWork "td")
git checkout -- .
Write-Host "[4/5] Applying TeleStream Bot Fair-Share 32 MiB patch..."
git apply --check "$PatchFile"
git apply "$PatchFile"

New-Item -ItemType Directory -Force -Path "build" | Out-Null
Set-Location "build"
$Toolchain = Join-Path $BuildWork "vcpkg\scripts\buildsystems\vcpkg.cmake"

Write-Host "[5/5] Configuring & compiling tdjson.dll (Release x64)..."
cmake -A x64 -DCMAKE_INSTALL_PREFIX:PATH=../tdlib -DCMAKE_TOOLCHAIN_FILE:FILEPATH="$Toolchain" ..
cmake --build . --target tdjson --config Release --parallel

$OutDll = Join-Path $BuildWork "td\build\Release\tdjson.dll"
if (-not (Test-Path $OutDll)) {
    throw "Build completed but tdjson.dll not found at $OutDll"
}

$BackupDll = Join-Path $RepoRoot "tdjson.stock.dll.bak"
$TargetDll = Join-Path $RepoRoot "tdjson.dll"
if ((Test-Path $TargetDll) -and (-not (Test-Path $BackupDll))) {
    Copy-Item $TargetDll $BackupDll
    Write-Host "Backed up stock tdjson.dll -> tdjson.stock.dll.bak" -ForegroundColor Yellow
}
Copy-Item $OutDll $TargetDll -Force
Write-Host "SUCCESS! Installed Fair-Share 32 MiB tdjson.dll -> $TargetDll" -ForegroundColor Green
