#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI_BIN="${ROOT_DIR}/build/rocket_cli"
DIST_IDX="${ROOT_DIR}/web_viz/dist/index.html"
PORT="${SIL_WS_PORT:-8765}"
URL="http://127.0.0.1:${PORT}"

if command -v nproc >/dev/null 2>&1; then
  JOBS="$(nproc)"
elif command -v sysctl >/dev/null 2>&1; then
  JOBS="$(sysctl -n hw.ncpu)"
else
  JOBS=4
fi

# 1. Build C++20 SIL core if not yet compiled
if [[ ! -x "${CLI_BIN}" ]]; then
  echo "[Rocket SIL] Building C++20 6-DoF SIL core (Release)..."
  if command -v ninja >/dev/null 2>&1; then
    cmake -S "${ROOT_DIR}" -B "${ROOT_DIR}/build" -G Ninja -DCMAKE_BUILD_TYPE=Release
  else
    cmake -S "${ROOT_DIR}" -B "${ROOT_DIR}/build" -DCMAKE_BUILD_TYPE=Release
  fi
  cmake --build "${ROOT_DIR}/build" --parallel "${JOBS}"
fi

# 2. Install frontend dependencies & build production PWA bundle if needed
if [[ ! -d "${ROOT_DIR}/web_viz/node_modules" ]]; then
  echo "[Rocket SIL] Installing web_viz Node.js dependencies..."
  (cd "${ROOT_DIR}/web_viz" && (npm ci || npm install))
fi

if [[ ! -f "${DIST_IDX}" ]]; then
  echo "[Rocket SIL] Building production 3D Control Room bundle..."
  (cd "${ROOT_DIR}/web_viz" && npm run build)
fi

# 3. Cleanly stop any previous server already listening on the target port
if command -v lsof >/dev/null 2>&1; then
  OLD_PIDS="$(lsof -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "${OLD_PIDS}" ]]; then
    echo "[Rocket SIL] Stopping previous server on port ${PORT}..."
    kill ${OLD_PIDS} 2>/dev/null || true
    sleep 0.4
  fi
elif command -v fuser >/dev/null 2>&1; then
  fuser -k "${PORT}/tcp" >/dev/null 2>&1 || true
  sleep 0.4
fi

# 4. Launch unified SIL bridge + HTTP server
echo "[Rocket SIL] Starting unified C++20 SIL server on ${URL}..."
node "${ROOT_DIR}/server/ws_bridge.mjs" &
BRIDGE_PID=$!

cleanup() {
  if kill -0 "${BRIDGE_PID}" 2>/dev/null; then
    kill "${BRIDGE_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Wait briefly for HTTP health endpoint
for _ in $(seq 1 30); do
  if command -v curl >/dev/null 2>&1 && curl -fsS "${URL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

# 5. Open Control Room in standalone app window (or default browser)
if [[ "${NO_BROWSER:-0}" != "1" ]]; then
  if command -v google-chrome >/dev/null 2>&1; then
    google-chrome --app="${URL}" --window-size=1440,900 >/dev/null 2>&1 &
  elif command -v chromium >/dev/null 2>&1; then
    chromium --app="${URL}" --window-size=1440,900 >/dev/null 2>&1 &
  elif command -v chromium-browser >/dev/null 2>&1; then
    chromium-browser --app="${URL}" --window-size=1440,900 >/dev/null 2>&1 &
  elif command -v microsoft-edge >/dev/null 2>&1; then
    microsoft-edge --app="${URL}" --window-size=1440,900 >/dev/null 2>&1 &
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${URL}" >/dev/null 2>&1 &
  elif command -v open >/dev/null 2>&1; then
    open "${URL}" >/dev/null 2>&1 &
  else
    echo "[Rocket SIL] Open ${URL} in your browser."
  fi
fi

echo "[Rocket SIL] Control Room ready at ${URL} — press Ctrl+C to stop."
wait "${BRIDGE_PID}"
