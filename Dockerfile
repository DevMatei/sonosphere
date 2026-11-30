# syntax=docker/dockerfile:1
# Packages the output of `bun run build` (dist and server/changelog/history.json), which
# .github/workflows/publish.yml produces before invoking Docker. Run the same steps first for a manual build.
FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production

# CI pushes this stage on its own and appends the app files as one layer, so most commits skip Docker.
FROM oven/bun:1.4.5-slim AS base
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
COPY --from=deps /app/node_modules node_modules
USER bun
CMD ["bun", "server/index.ts"]

FROM base
COPY --link package.json ./
COPY --link shared shared
COPY --link server server
COPY --link dist dist
ARG GIT_SHA
ENV SENTRY_RELEASE=$GIT_SHA
