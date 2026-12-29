#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "[Rocket SIL] Starting WebSocket SIL bridge (http://127.0.0.1:8765)..."
node "${ROOT_DIR}/server/ws_bridge.mjs" &
BRIDGE_PID=$!

cleanup() {
  if kill -0 "${BRIDGE_PID}" 2>/dev/null; then
    kill "${BRIDGE_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

sleep 0.6
echo "[Rocket SIL] Starting Vite dev server (http://127.0.0.1:5173)..."
cd "${ROOT_DIR}/web_viz"
npm run dev
