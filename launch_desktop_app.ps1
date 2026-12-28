$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$distIdx = Join-Path $root "web_viz\dist\index.html"

if (-not (Test-Path $distIdx)) {
    Write-Host "Building production PWA bundle..." -ForegroundColor Cyan
    Push-Location (Join-Path $root "web_viz")
    npm run build
    Pop-Location
}

# Cleanly replace any existing Rocket SIL server already listening on port 8765
$existing = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    $pids = $existing | Select-Object -ExpandProperty OwningProcess -Unique
    Write-Host "Stopping previous Rocket SIL server instance on port 8765..." -ForegroundColor Yellow
    foreach ($procId in $pids) {
        if ($procId -gt 0) {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        }
    }
    Start-Sleep -Milliseconds 400
}

Write-Host "Starting Rocket SIL Unified Server (http://127.0.0.1:8765)..." -ForegroundColor Cyan
$bridge = Start-Process -FilePath "node" -ArgumentList (Join-Path $root "server\ws_bridge.mjs") -PassThru -NoNewWindow
Start-Sleep -Milliseconds 700

$url = "http://127.0.0.1:8765"
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$chrome = "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe"

if (Test-Path $edge) {
    Write-Host "Opening Rocket SIL Control Room in standalone desktop app window (Edge)..." -ForegroundColor Green
    Start-Process -FilePath $edge -ArgumentList "--app=$url", "--window-size=1440,900"
} elseif (Test-Path $chrome) {
    Write-Host "Opening Rocket SIL Control Room in standalone desktop app window (Chrome)..." -ForegroundColor Green
    Start-Process -FilePath $chrome -ArgumentList "--app=$url", "--window-size=1440,900"
} else {
    Write-Host "Opening $url in default browser..." -ForegroundColor Green
    Start-Process $url
}

Write-Host "Press Ctrl+C in this window to stop the SIL C++ server." -ForegroundColor DarkGray
try {
    if ($bridge -and -not $bridge.HasExited) {
        Wait-Process -Id $bridge.Id -ErrorAction SilentlyContinue
    }
} finally {
    if ($bridge -and -not $bridge.HasExited) {
        Stop-Process -Id $bridge.Id -Force -ErrorAction SilentlyContinue
    }
}
