FROM node:24-trixie-slim AS base
WORKDIR /app
# Use a separate cache path so Debian's docker-clean hook won't clear partial downloads.
RUN --mount=type=cache,target=/var/cache/debs,sharing=locked \
    apt-get -o Acquire::Retries=4 update && \
    apt-get -o Acquire::Retries=4 -o Dir::Cache::archives=/var/cache/debs install -y --no-install-recommends \
    ca-certificates ffmpeg fontconfig fonts-noto-cjk tini \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
# node-pty needs node-gyp on Linux. Keep the toolchain in this stage.
RUN --mount=type=cache,target=/var/cache/debs,sharing=locked \
    apt-get -o Acquire::Retries=4 update && \
    apt-get -o Acquire::Retries=4 -o Dir::Cache::archives=/var/cache/debs install -y --no-install-recommends \
    curl g++ make python3 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/
COPY backend/package.json ./backend/
COPY cli/package.json ./cli/
RUN --mount=type=cache,target=/root/.npm \
    npm_package_config_node_gyp_nodedir=/usr/local npm ci --install-strategy=nested \
    --include=dev --include=optional --no-audit --no-fund --prefer-offline \
    --fetch-timeout=120000 --fetch-retries=3 --foreground-scripts
COPY scripts/tools.js ./scripts/
RUN node scripts/tools.js
COPY scripts/build.js ./scripts/
COPY shared/ ./shared/
COPY backend/server/ ./backend/server/
COPY backend/models/ ./backend/models/
COPY frontend/ ./frontend/
RUN npm run build

FROM base AS release
ENV NODE_ENV=production YIZHAN_CONTAINER=1 YIZHAN_HOME=/app PORT=3928 HOME=/tmp
COPY --from=build /app/dist/ ./
RUN install -d -m 0700 -o node -g node /app/data
USER node
RUN backend/bin/yt-dlp --version && backend/node_modules/.bin/biliup --version \
    && node -e "require('./backend/node_modules/node-pty'); require('./backend/node_modules/@napi-rs/canvas')" \
    && node backend/server/cli.js --help \
    && ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=48000:cl=stereo -t 0.1 \
        -af arnndn=m=backend/models/sh.rnnn:mix=-1 -f null -
VOLUME ["/app/data"]
EXPOSE 3928
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "backend/server/main.js"]
