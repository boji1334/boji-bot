# Server build for the customized boji1334yd-bot workspace.
# Build from the repository root: docker build -f deploy/server/Dockerfile .
FROM golang:1.27-bookworm AS magpie
WORKDIR /src
COPY vendor/magpie/ ./
ARG MAGPIE_VERSION=v0.1.1720
ENV GOMAXPROCS=2
RUN CGO_ENABLED=0 go build -p=2 -tags nogui -trimpath -ldflags "-s -w -X main.version=${MAGPIE_VERSION}" -o /out/magpie .

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY electron ./electron
COPY ui ./ui
COPY scripts/build-web.mjs scripts/prepare-sensevoice.mjs ./scripts/
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 && rm -rf /var/lib/apt/lists/* \
    && npx tsc -p tsconfig.build.json && node scripts/build-web.mjs

FROM node:24-bookworm-slim AS dsh
WORKDIR /app
COPY dsh-runtime/package.json dsh-runtime/package-lock.json ./dsh-runtime/
COPY scripts/prepare-dsh.mjs ./scripts/
RUN node scripts/prepare-dsh.mjs && npm cache clean --force

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    bubblewrap python3 poppler-utils git ca-certificates openssh-client curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    AMB_DATA_DIR=/data \
    AMB_UI_HOST=0.0.0.0 \
    AMB_UI_PORT=3600 \
    AMB_MAGPIE_BIN=/app/bin/magpie \
    AMB_PWSH_AUTO_INSTALL=0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY vendor/orca-groups ./vendor/orca-groups
COPY ui ./ui
COPY --from=build /app/build/web-ui/ ./ui/
COPY assets ./assets
COPY --from=magpie /out/magpie ./bin/magpie
COPY --from=dsh /app/dsh-runtime/node_modules ./dsh-runtime/node_modules
COPY dsh-runtime/package.json dsh-runtime/package-lock.json ./dsh-runtime/
COPY dsh-runtime/plugins ./dsh-runtime/plugins
COPY connector ./connector
# Pinned native Codex; user API remains behind the loopback model bridge.
RUN node --input-type=module -e 'import fs from "node:fs";import path from "node:path";import {execFileSync} from "node:child_process";import {ensureNativeCodex} from "./connector/codex-install.mjs";const bin=await ensureNativeCodex({env:{...process.env,PATH:""},stateDir:"/opt/boji-native"});fs.accessSync(path.join(path.dirname(bin),"codex-code-mode-host"),fs.constants.X_OK);fs.symlinkSync(bin,"/usr/local/bin/codex");console.log(execFileSync(bin,["--version"],{encoding:"utf8"}))' && npm cache clean --force
COPY LICENSE THIRD_PARTY_NOTICES*.md ./
COPY LICENSES ./LICENSES
# Source archives can carry private directory modes from their extraction host.
# Keep application files root-owned while granting the runtime user read/search access.
RUN chmod -R a+rX /app/ui /app/assets /app/dsh-runtime/plugins /app/connector /app/vendor/orca-groups /opt/boji-native \
    && mkdir -p /data && chown node:node /data
USER node
RUN node --input-type=module -e 'import "./dist/src/core/orca-group.js"; import "./connector/codex-runtime.mjs"'
# Check nested assets as the actual runtime user, not just the top-level HTML/JS.
RUN node --input-type=module -e 'import fs from "node:fs";import path from "node:path";function check(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name);if(e.isDirectory())check(f);else fs.accessSync(f,fs.constants.R_OK)}};["/app/ui","/app/assets","/app/dsh-runtime/plugins"].forEach(check)'
RUN codex --version
VOLUME ["/data"]
EXPOSE 3600
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD node --input-type=module -e 'const fs=await import("node:fs");const token=fs.readFileSync("/data/ui-token","utf8").trim();const r=await fetch("http://127.0.0.1:3600/amb/api/status",{headers:{"x-amb-token":token}});process.exit(r.ok?0:1)'
CMD ["node", "dist/src/main.js"]

