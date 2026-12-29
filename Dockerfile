# Multi-stage Linux container for Rocket SIL (C++20 6-DoF Engine + React/Three.js 3D Control Room)
# Both stages use Debian Bookworm so glibc & libstdc++ ABI match 100% cleanly.
FROM debian:bookworm-slim AS cpp-builder

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake ninja-build \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY CMakeLists.txt ./
COPY core ./core
COPY third_party ./third_party
COPY configs ./configs

RUN cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
    && cmake --build build --parallel \
    && ctest --test-dir build --output-on-failure

FROM node:22-bookworm-slim AS web-builder
WORKDIR /src/web_viz
COPY web_viz/package*.json ./
RUN npm ci
COPY web_viz ./
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

COPY --from=cpp-builder /src/build/rocket_cli /app/build/rocket_cli
COPY --from=web-builder /src/web_viz/dist /app/web_viz/dist
COPY --from=web-builder /src/web_viz/node_modules/ws /app/web_viz/node_modules/ws
COPY configs /app/configs
COPY outputs /app/outputs
COPY server /app/server

ENV SIL_WS_HOST=0.0.0.0
ENV SIL_WS_PORT=8765
EXPOSE 8765

CMD ["node", "server/ws_bridge.mjs"]
