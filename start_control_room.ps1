$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Write-Host "Starting 6-DoF Rocket SIL WebSocket Bridge (port 8765)..." -ForegroundColor Cyan
$bridge = Start-Process -FilePath "node" -ArgumentList (Join-Path $root "server\ws_bridge.mjs") -PassThru -NoNewWindow
Start-Sleep -Milliseconds 600
Write-Host "Starting 3D Control Room UI (http://127.0.0.1:5173)..." -ForegroundColor Green
try {
    Set-Location (Join-Path $root "web_viz")
    npm run dev
} finally {
    if ($bridge -and -not $bridge.HasExited) {
        Stop-Process -Id $bridge.Id -Force -ErrorAction SilentlyContinue
    }
}
