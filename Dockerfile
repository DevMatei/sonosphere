# Packages the output of `bun run build` (dist and server/changelog/history.json), which
# .github/workflows/publish.yml produces before invoking Docker. Run the same steps first for a manual build.
FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
COPY --link package.json ./
COPY --link --from=deps /app/node_modules node_modules
COPY --link shared shared
COPY --link server server
COPY --link dist dist
ARG GIT_SHA
ENV SENTRY_RELEASE=$GIT_SHA
USER bun
CMD ["bun", "server/index.ts"]
