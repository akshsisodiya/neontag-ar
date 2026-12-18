# syntax=docker/dockerfile:1
#
# NeonTag AR: production image (game server + built PWA in one container).
#
#   docker build -t neontag-ar .
#   docker run --rm -p 8787:8787 neontag-ar        # then open http://localhost:8787
#
# Phones need HTTPS for the camera: run this behind an HTTPS reverse proxy / platform (Render, Fly.io, Railway,
# a Cloudflare tunnel, ...). The container itself speaks plain HTTP on $PORT and serves the WebSocket at /ws.

# ---------------------------------------------------------------------------------------------------------------
# Build stage: all dependencies (the postinstall script downloads the MediaPipe pose models and copies the WASM
# runtime into client/public), then the client (Vite, precompressed) and the server bundle (esbuild).
# ---------------------------------------------------------------------------------------------------------------
FROM node:22-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY scripts/fetch-assets.mjs scripts/fetch-assets.mjs
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# ---------------------------------------------------------------------------------------------------------------
# Runtime stage: Node + production dependencies + dist/ only, as the unprivileged "node" user.
# ---------------------------------------------------------------------------------------------------------------
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    STATIC_DIR=/app/dist/client \
    NO_QR=1

COPY package.json package-lock.json ./
# --ignore-scripts: the postinstall asset download is a build-time step (its output is already in dist/client).
# @mediapipe/tasks-vision is a client library that is bundled into dist/client; the server never loads it.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/@mediapipe \
 && npm cache clean --force

COPY --from=build /app/dist ./dist

USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Node runs as PID 1 and handles SIGTERM itself (graceful shutdown: closes sockets, then exits).
CMD ["node", "dist/server/index.mjs"]
