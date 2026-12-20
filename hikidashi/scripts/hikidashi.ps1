# Hikidashi Windows helper script (PowerShell 5.1+ / 7+)
# Preserves zero-cost, local-first operation without Docker or WSL required.
param(
    [ValidateSet("start", "status", "pipeline", "check")]
    [string]$Command = "start",
    [string]$HostAddr = "0.0.0.0",
    [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

function Test-Dep($Name) {
    $found = Get-Command $Name -ErrorAction SilentlyContinue
    if ($found) { Write-Host "[OK]      $Name -> $($found.Source)" -ForegroundColor Green }
    else        { Write-Host "[MISSING] $Name (optional or required depending on stage)" -ForegroundColor Yellow }
}

switch ($Command) {
    "check" {
        Write-Host "Checking Windows local dependencies for Hikidashi..." -ForegroundColor Cyan
        Test-Dep "uv"
        Test-Dep "python"
        Test-Dep "ffmpeg"
        Test-Dep "ffprobe"
        Test-Dep "node"
        Test-Dep "npm"
        Test-Dep "tesseract"
        Test-Dep "ollama"
    }
    "status" {
        uv run hikidashi status
    }
    "pipeline" {
        uv run hikidashi pipeline
    }
    "start" {
        if (-not (Test-Path "app\web\index.html")) {
            Write-Host "Building Hikidashi web frontend..." -ForegroundColor Cyan
            npm ci --prefix frontend
            npm run build --prefix frontend
        }
        $env:HIKIDASHI_HOST = $HostAddr
        $env:HIKIDASHI_PORT = "$Port"
        if (-not $env:HIKIDASHI_DB) {
            $SharedDb = Join-Path (Split-Path $RepoRoot -Parent) "data\hikidashi.db"
            if (Test-Path $SharedDb) {
                $env:HIKIDASHI_DB = $SharedDb
            } else {
                $env:HIKIDASHI_DB = Join-Path $RepoRoot "data\hikidashi.db"
            }
        }
        if (-not $env:HIKIDASHI_MEDIA) {
            $env:HIKIDASHI_MEDIA = Join-Path (Split-Path $env:HIKIDASHI_DB -Parent) "media"
        }
        Write-Host "Using SQLite DB: $env:HIKIDASHI_DB" -ForegroundColor Gray
        Write-Host "Starting Hikidashi server on http://${HostAddr}:${Port} ..." -ForegroundColor Cyan
        Write-Host "Start the background worker in a second terminal with: uv run python -m app.jobs" -ForegroundColor Gray
        uv run python -m uvicorn app.api.main:app --host $HostAddr --port $Port
    }
}
