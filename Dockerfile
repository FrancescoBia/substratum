# syntax=docker/dockerfile:1

# Debian rather than Alpine: better-sqlite3, sharp and argon2 all ship glibc
# prebuilds, so the image builds without hunting musl variants.
# The pnpm version comes from `packageManager` in the root package.json, the
# same field CI reads, so the image can't drift onto a different pnpm. Pulled
# out on its own so that editing anything else in package.json doesn't
# invalidate every layer below: Docker caches the copied file by content.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS package-manager
COPY package.json /tmp/
RUN node -p "require('/tmp/package.json').packageManager" > /package-manager

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
COPY --from=package-manager /package-manager /package-manager
# `corepack install -g` materialises pnpm into the image and makes it the
# default. Without it corepack downloads pnpm on first use, which for the
# runtime stage means the container needs network access just to start.
RUN corepack enable && corepack install -g "$(cat /package-manager)"
WORKDIR /app

# The compiled app is the same on every architecture, so it's built on the
# machine's own and not under emulation, where Vite can hang.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
COPY --from=package-manager /package-manager /package-manager
RUN corepack enable && corepack install -g "$(cat /package-manager)"
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
# None of the native modules run during the build, so none need compiling.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @repo/web...
COPY packages/shared packages/shared
COPY packages/ui packages/ui
COPY apps/web apps/web
RUN pnpm --filter @repo/web build

FROM base AS build
# Toolchain for better-sqlite3's native build.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# Manifests first, so dependency layers cache across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile --filter @repo/web...

COPY packages/shared packages/shared
COPY packages/ui packages/ui
COPY apps/web apps/web

# Build a production-only tree rather than pruning the dev one in place.
# `pnpm install --prod` over an existing node_modules skips resolution and
# leaves every dev package where it is — vite, playwright and typescript all
# shipped to production before this was caught. `deploy` constructs a fresh
# directory containing only what the app actually needs to run.
#
# --legacy because pnpm 10 otherwise wants inject-workspace-packages, which
# would copy workspace packages instead of symlinking them — and that breaks
# hot-reload for packages/shared during development. This is a build-time
# concern only, so it stays here rather than in pnpm-workspace.yaml.
RUN pnpm --filter @repo/web deploy --prod --legacy /deploy

FROM base AS runtime
# Links the GHCR package back to this repo, so the package page shows the
# source and README instead of standing on its own.
LABEL org.opencontainers.image.source="https://github.com/FrancescoBia/substratum"
ENV NODE_ENV=production
ENV SUBSTRATUM_DATA_DIR=/data
# Stays 3000 inside the container, where it collides with nothing — the port
# that matters is the published one, set in docker-compose.yml.
ENV PORT=3000

COPY --from=build /deploy /app
# ffmpeg and ffprobe, for video ingest: static builds copied out of a pinned,
# multi-arch image (amd64 and arm64 alike). Debian's own ffmpeg package would
# drag a few hundred megabytes of shared libraries in with it; these are two
# self-contained files. CI copies the same pin — keep the two in step.
COPY --from=mwader/static-ffmpeg:9.0.2-1@sha256:f5d100184884eb3e82b0eb14bb5ebf98da99826ac824989720297fb9ef21c822 /ffmpeg /ffprobe /usr/local/bin/
# `deploy` honours .gitignore, and build/ is ignored — so the compiled server
# has to be copied in explicitly. Without this the image builds fine and then
# fails to start, which is the worst way to find out.
COPY --from=web /app/apps/web/build /app/build

# The SQLite database and every stored image live here — one volume is the
# whole instance, which is what makes the backup story a single line.
RUN mkdir -p /data && chown -R node:node /data
VOLUME /data
USER node
WORKDIR /app

EXPOSE 3000
# Nothing listens until migrations are done, so a big library gets five minutes
# before a failed check counts. The first one that passes ends the wait early.
# node, because the slim image has no curl.
HEALTHCHECK --start-period=5m --start-interval=2s --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1))"]
# Straight to node, and to the CLI's real entry point rather than the .bin shim:
# pnpm's shims are /bin/sh wrappers, so `node` on one is a syntax error. Going
# through pnpm instead would work but adds a package-manager process to every
# container start.
CMD ["node", "--import", "./server/proxy-origin.ts", "./node_modules/@react-router/serve/bin.cjs", "./build/server/index.js"]
