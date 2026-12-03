import "./sentry";
import type { Server } from "bun";
import * as Sentry from "@sentry/bun";
import { api } from "./api";
import { appRoutes } from "./app";
import { handleListenBrainz, listenBrainzOpenApi } from "./listenbrainz/routes";
import { handleRelay } from "./compat/relay";
import { compatOpenApi, compatRoutes } from "./compat/routes";
import { sentryTunnel } from "./sentry-tunnel";
import { dropStaleTokens } from "./compat/repo";
import { dropExpiredEmailTokens, purgeUnverified, warnUnverified } from "./auth/email";
import { sendDigests } from "./notifications/email";
import { reviewProbation } from "./trust/service";
import { dropOldIps } from "./auth/ips";
import { deliver } from "./mail";
import { drainServer, startBackgroundJobs, stopBackgroundJobs, type HousekeepingJob } from "./background-jobs";
import { dropOldMailLog } from "./mail/routes";
import { syncCorrections } from "./corrections/service";
import { drainLeases, exclusive } from "./kv";
import { drainImageDeletes, sweepUnused } from "./images/repo";
import { warmStandings } from "./home/repo";
import { radar } from "./releases/service";
import { startDm } from "./dm/routes";
import { dropExpiredNowPlaying, ensureTallies, verifyTallies } from "./listening/repo";
import { pruneScrobbleReceipts } from "./listening/receipts";
import { upgrade, websocket, type SocketData } from "./realtime";
import { publicPlayingOpenApi, publicPlayingRoutes, publicPlayingWebsocket } from "./listening/public";
import { startTasteWorker } from "./recommend/worker";
import { startSpotify } from "./spotify/service";
import { DISCORD_INVITE } from "../shared/discord";
import { startDiscord } from "./discord/service";
import { syncRoles } from "./discord/roles";
import { syncInviteCosmetics } from "./invites/perks";
import { startPresence } from "./presence/service";
import { startEventSync } from "./events/sync";
import { startImports } from "./listening/imports";
import { startSuspicion } from "./listening/suspicion";
import { startRelayDrain } from "./listenbrainz/mirrors";
import { startMetadata } from "./metadata/service";
import { searchJobs, startSearchSync } from "./search/sync";
import { syncAdmins } from "./site/roles";
import { housekeepingDb, housekeepingTransactRetry, pg, preflight } from "./db/client";
import { readiness, serveReadinessSocket } from "./readiness";
import { docsRoutes } from "./developer-docs";
import { edgeCachePublic } from "./edge-cache";
import { apiReferenceRoutes } from "./api-reference";
import { OPENAPI_PATH } from "../shared/docs";
import { logger } from "../shared/log";
import { openApiHandler } from "./openapi";
import { HTTPS } from "./auth/session";
import { pwaRoutes } from "./pwa";

const production = process.env.NODE_ENV === "production";
const log = logger("server");

if (!production && !preflight && process.env.IMPORT !== "0") {
  const { importPages, IMPORT_DIR } = await import("./dev/import");
  const { imported } = await import("./dev/import.repo");
  if (!(await imported())) {
    const hasDir = await Bun.file(IMPORT_DIR)
      .stat()
      .then(
        (s) => s.isDirectory(),
        () => false
      );
    if (hasDir)
      await importPages().catch((e) => {
        log.error("Import failed", { error: e });
        Sentry.captureException(e);
      });
    else log.info("No import folder, starting with an empty database", { dir: IMPORT_DIR });
  }
}

if (!preflight) {
  // Only repairs tallies missing entirely; the full check runs in the housekeeping lane.
  ensureTallies().catch((error) => {
    console.error(error);
    Sentry.captureException(error);
  });
  await syncAdmins();
  startDm();
  if (process.env.PAUSE_HEAVY_WORKERS !== "1") {
    startTasteWorker();
    startMetadata();
  }
  startSpotify();
  startDiscord();
  startPresence();
  startSearchSync();
  startEventSync();
  startImports();
  startSuspicion();
  startRelayDrain();
}

const app = production
  ? await appRoutes()
  : { ...(await import("./import-worker-dev")).importWorkerRoutes, "/*": (await import("../src/index.html")).default };

// Nothing here is meant to be framed by another site: now-playing widgets fetch JSON rather than embedding a page.
const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  ...(HTTPS && { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" }),
};

type RouteFn = (req: Request, srv: Server<SocketData>) => Response | undefined | Promise<Response | undefined>;
const withHeaders =
  (fn: RouteFn): RouteFn =>
  async (req, srv) => {
    const res = await fn(req, srv);
    if (!res) return res;
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!res.headers.has(name)) res.headers.set(name, value);
    }
    return res;
  };
// the development page bundle is served by Bun itself and stays as it is
const secured = <T extends Record<string, unknown>>(routes: T): T =>
  Object.fromEntries(
    Object.entries(routes).map(([path, h]) => [path, typeof h === "function" ? withHeaders(h as RouteFn) : h])
  ) as T;

// Keep this above the largest configurable picture upload (32 MB).
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const checkReadiness = () => readiness(() => pg`SELECT 1`);

const server = Bun.serve<SocketData>({
  port: Number(process.env.PORT) || 3000,
  hostname: production ? "127.0.0.1" : undefined,
  reusePort: true,
  maxRequestBodySize: MAX_REQUEST_BYTES,
  development: production ? false : { hmr: true, console: false },
  routes: secured({
    ...pwaRoutes,
    ...docsRoutes,
    ...apiReferenceRoutes(production),
    [OPENAPI_PATH]: openApiHandler([...listenBrainzOpenApi, ...publicPlayingOpenApi, ...compatOpenApi]),
    "/health/ready": checkReadiness,
    "/api/ws": (req: Request, srv: Server<SocketData>) => upgrade(req, srv),
    ...publicPlayingRoutes,
    "/api/diag": sentryTunnel,
    "/api/*": api.handle,
    "/discord": () =>
      new Response(null, { status: 302, headers: { Location: DISCORD_INVITE, "Cache-Control": "no-store" } }),
    ...compatRoutes,
    "/1/*": handleListenBrainz,
    "/relay/*": handleRelay,
    ...app,
  }),
  websocket: {
    ...websocket,
    open(ws) {
      (ws.data.publicUserId ? publicPlayingWebsocket : websocket).open(ws);
    },
    message(ws, raw) {
      (ws.data.publicUserId ? publicPlayingWebsocket : websocket).message(ws, raw);
    },
    close(ws) {
      (ws.data.publicUserId ? publicPlayingWebsocket : websocket).close(ws);
    },
  },
});

const readinessServer = serveReadinessSocket(process.env.READINESS_SOCKET, checkReadiness);

const housekeeping = [
  {
    name: "scrobble-receipts",
    every: 60_000,
    budget: 60_000,
    run: () => pruneScrobbleReceipts(housekeepingDb),
  },
  { name: "tokens", every: 10 * 60_000, budget: 60_000, run: () => dropStaleTokens(housekeepingDb) },
  {
    name: "email-tokens",
    every: 10 * 60_000,
    budget: 60_000,
    run: () => dropExpiredEmailTokens(housekeepingDb),
  },
  {
    name: "images",
    every: 24 * 60 * 60_000,
    budget: 10 * 60_000,
    lane: "images-and-digests",
    run: () => sweepUnused(housekeepingDb),
  },
  {
    name: "image-deletes",
    every: 5 * 60_000,
    budget: 5 * 60_000,
    lane: "images-and-digests",
    run: () => drainImageDeletes(housekeepingDb),
  },
  {
    name: "unverified-warnings",
    every: 24 * 60 * 60_000,
    budget: 5 * 60_000,
    run: () => warnUnverified(housekeepingDb),
  },
  { name: "unverified-purge", every: 24 * 60 * 60_000, budget: 5 * 60_000, run: purgeUnverified },
  { name: "probation", every: 24 * 60 * 60_000, budget: 10 * 60_000, run: reviewProbation },
  { name: "old-ips", every: 24 * 60 * 60_000, budget: 5 * 60_000, run: () => dropOldIps(housekeepingDb) },
  { name: "mail-log", every: 24 * 60 * 60_000, budget: 2 * 60_000, run: () => dropOldMailLog(housekeepingDb) },
  { name: "discord-roles", every: 24 * 60 * 60_000, budget: 15 * 60_000, run: syncRoles },
  { name: "invite-cosmetics", every: 6 * 60 * 60_000, budget: 5 * 60_000, run: syncInviteCosmetics },
  { name: "leaderboards", every: 5 * 60_000, budget: 60_000, run: warmStandings },
  { name: "release-radar", every: 60 * 60_000, budget: 10 * 60_000, run: radar },
  {
    name: "tallies",
    every: 24 * 60 * 60_000,
    budget: 10 * 60_000,
    run: () => verifyTallies(housekeepingDb, housekeepingTransactRetry),
  },
].map(
  (job): HousekeepingJob => ({
    ...job,
    run: () => exclusive(`tidy:${job.name}`, 5 * 60_000, job.run),
  })
);
housekeeping.push(...searchJobs);

if (!preflight) {
  startBackgroundJobs({
    housekeeping,
    corrections: syncCorrections,
    expirePlaying: () => exclusive("nowplaying-expiry", 30_000, dropExpiredNowPlaying),
    digests: () => exclusive("notification-digests", 60_000, sendDigests),
    deliver,
    report: (error) => {
      log.error("Background job failed", { error });
      Sentry.captureException(error);
    },
  });
}

process.once("SIGTERM", () => {
  stopBackgroundJobs();
  readinessServer?.stop(true);
  void drainServer(
    (force) => server.stop(force),
    drainLeases,
    () => process.exit(0)
  );
});

log.info("Sonosphere is running", { url: server.url });
log.info(
  edgeCachePublic()
    ? "Cloudflare anonymous edge caching is enabled"
    : "Cloudflare anonymous edge caching is disabled (CLOUDFLARE_CACHE_PUBLIC is not 1)"
);
