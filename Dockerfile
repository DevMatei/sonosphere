# syntax=docker/dockerfile:1
# Packages the output of `bun run build` (dist and server/changelog/history.json), which
# .github/workflows/publish.yml produces before invoking Docker. Run the same steps first for a manual build.
FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
COPY package.json ./
COPY --from=deps /app/node_modules node_modules
COPY shared shared
COPY server server
COPY dist dist
ARG GIT_SHA
ENV SENTRY_RELEASE=$GIT_SHA
USER bun
CMD ["bun", "server/index.ts"]
