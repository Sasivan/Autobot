# ReelVault / Hikidashi — Windows 11 Dependency Verification & Setup Script
# Safe to re-run: never deletes or overwrites data\hikidashi.db or media files.
# Usage:
#   .\scripts\setup-windows.ps1 -CheckOnly          # Verify versions & health only
#   .\scripts\setup-windows.ps1 -InstallMissing     # Install missing core tools via winget
#   .\scripts\setup-windows.ps1 -InstallMissing -WithOllama -SyncPython

param(
    [switch]$CheckOnly,
    [switch]$InstallMissing,
    [switch]$WithOllama,
    [switch]$SyncPython
)

$ErrorActionPreference = "Continue"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$HikidashiDir = Join-Path $Root "hikidashi"
$DbPath = if ($env:HIKIDASHI_DB) { $env:HIKIDASHI_DB } else { Join-Path $Root "data\hikidashi.db" }
$MediaDir = if ($env:HIKIDASHI_MEDIA) { $env:HIKIDASHI_MEDIA } else { Join-Path (Split-Path $DbPath -Parent) "media" }

function Run-Check {
    param(
        [string]$Name,
        [scriptblock]$Probe,
        [string]$Hint
    )
    try {
        $out = & $Probe 2>&1
        if ($LASTEXITCODE -eq 0 -and $out) {
            $firstLine = ($out | Select-Object -First 1).ToString().Trim()
            Write-Host "[OK]      $Name -> $firstLine" -ForegroundColor Green
            return $true
        }
    } catch { }
    Write-Host "[MISSING] $Name" -ForegroundColor Yellow
    if ($Hint) { Write-Host "          Install: $Hint" -ForegroundColor DarkGray }
    return $false
}

function Install-WingetPackage {
    param([string]$Id, [string]$Label)
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Host "[ERROR] winget is not available. Install '$Label' manually." -ForegroundColor Red
        return
    }
    Write-Host "Installing $Label ($Id)..." -ForegroundColor Cyan
    winget install --id $Id -e --accept-source-agreements --accept-package-agreements
}

Write-Host "`n=== Hikidashi + ReelVault Windows 11 Environment Check ===" -ForegroundColor Cyan
Write-Host "Workspace: $Root"
Write-Host "DB Path:   $DbPath"
Write-Host "Media Dir: $MediaDir`n"

$hasNode      = Run-Check "Node.js"       { node -v } "winget install OpenJS.NodeJS.LTS"
$hasNpm       = Run-Check "npm"           { npm -v }  "Included with Node.js LTS"
$hasPython    = Run-Check "Python"        { python --version } "winget install Python.Python.3.12"
$hasUv        = Run-Check "uv"            { uv --version } "winget install astral-sh.uv"
$hasFfmpeg    = Run-Check "FFmpeg"        { ffmpeg -version } "winget install Gyan.FFmpeg"
$hasFfprobe   = Run-Check "FFprobe"       { ffprobe -version } "Included with Gyan.FFmpeg"
$hasYtDlp     = Run-Check "yt-dlp"        { yt-dlp --version } "winget install yt-dlp.yt-dlp (or via uv sync --extra server)"
$hasTesseract = Run-Check "Tesseract OCR" { tesseract --version } "winget install UB-Mannheim.TesseractOCR"
$hasWhisper   = Run-Check "faster-whisper" {
    if (Test-Path (Join-Path $HikidashiDir ".venv\Scripts\python.exe")) {
        & (Join-Path $HikidashiDir ".venv\Scripts\python.exe") -c "import faster_whisper; print(faster_whisper.__version__)"
    } else {
        python -c "import faster_whisper; print(faster_whisper.__version__)"
    }
} "cd hikidashi; uv sync --extra worker"
$hasOllama    = Run-Check "Ollama"        { ollama --version } "winget install Ollama.Ollama (optional local AI summary)"

# Check Python version >= 3.12 specifically for native Hikidashi Option B
if ($hasPython) {
    $pyVerRaw = (python -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null).Trim()
    if ($pyVerRaw -and ([version]$pyVerRaw -lt [version]"3.12")) {
        Write-Host "[WARN]    Python $pyVerRaw detected. Option B (native Hikidashi) requires Python 3.12+." -ForegroundColor Yellow
    }
}

# Check Ollama HTTP endpoint if installed
if ($hasOllama) {
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2
        $modelCount = @($resp.models).Count
        Write-Host "[OK]      Ollama API -> reachable (http://127.0.0.1:11434, $modelCount model(s))" -ForegroundColor Green
    } catch {
        Write-Host "[WARN]    Ollama binary installed, but server is not running (run: ollama serve)" -ForegroundColor Yellow
    }
}

if ($InstallMissing -and -not $CheckOnly) {
    Write-Host "`n=== Installing Missing Dependencies ===" -ForegroundColor Cyan
    if (-not $hasNode)      { Install-WingetPackage "OpenJS.NodeJS.LTS" "Node.js LTS" }
    if (-not $hasPython)    { Install-WingetPackage "Python.Python.3.12" "Python 3.12" }
    if (-not $hasUv)        { Install-WingetPackage "astral-sh.uv" "uv" }
    if (-not $hasFfmpeg)    { Install-WingetPackage "Gyan.FFmpeg" "FFmpeg + FFprobe" }
    if (-not $hasYtDlp)     { Install-WingetPackage "yt-dlp.yt-dlp" "yt-dlp" }
    if (-not $hasTesseract) { Install-WingetPackage "UB-Mannheim.TesseractOCR" "Tesseract OCR" }
    if ($WithOllama -and -not $hasOllama) {
        Install-WingetPackage "Ollama.Ollama" "Ollama"
    }
    Write-Host "`nNote: Restart PowerShell after winget installs so PATH updates take effect." -ForegroundColor Yellow
}

# Ensure data and media folders exist WITHOUT modifying any existing DB file
New-Item -ItemType Directory -Force -Path (Split-Path $DbPath -Parent) | Out-Null
New-Item -ItemType Directory -Force -Path $MediaDir | Out-Null

# Run read-only SQLite integrity check if DB already exists
if (Test-Path $DbPath) {
    Write-Host "`n=== Existing SQLite Database Health Check ===" -ForegroundColor Cyan
    python -c "import sqlite3, sys; p=sys.argv[1]; c=sqlite3.connect(f'file:{p}?mode=ro', uri=True); print('integrity:', c.execute('PRAGMA integrity_check').fetchone()[0]); print('journal_mode:', c.execute('PRAGMA journal_mode').fetchone()[0]); print('items:', c.execute('SELECT COUNT(*) FROM item').fetchone()[0]); print('user_items:', c.execute('SELECT COUNT(*) FROM user_item').fetchone()[0]); c.close()" "$DbPath"
} else {
    Write-Host "`n[INFO] Database not created yet at $DbPath (will be initialized on first start)." -ForegroundColor Gray
}

if ($SyncPython -and -not $CheckOnly) {
    Write-Host "`n=== Syncing Hikidashi Python Environment ===" -ForegroundColor Cyan
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        Write-Host "[ERROR] uv is required for -SyncPython. Re-open PowerShell after installing uv." -ForegroundColor Red
        exit 1
    }
    Push-Location $HikidashiDir
    try {
        uv sync --extra server --extra worker
    } finally {
        Pop-Location
    }
}

Write-Host "`nDone. See docs\windows-deployment-and-acceptance.md for daily startup and Android HTTPS steps." -ForegroundColor Cyan
