import * as Sentry from "@sentry/react";
import { useEffect, type ErrorInfo } from "react";
import { useLocation, useNavigationType, createRoutesFromChildren, matchRoutes } from "react-router-dom";
import { isFailedBuildLink, isStaleBuild, recoverAsset } from "./asset-recovery";

export function reportRenderError(error: unknown, info: ErrorInfo) {
  Sentry.captureReactException(error, info, {
    mechanism: { handled: true, type: "auto.function.react.error_boundary" },
  });
}

// the build defines SENTRY_RELEASE; the dev bundler only defines NODE_ENV
const release = process.env.NODE_ENV === "production" ? process.env.SENTRY_RELEASE : "dev";

function sampleReplay() {
  const key = "sonosphere:replay-sampled";
  const sampled = Math.random() < 0.1;
  try {
    const previous = sessionStorage.getItem(key);
    if (previous !== null) return previous === "1";
    sessionStorage.setItem(key, sampled ? "1" : "0");
  } catch {}
  return sampled;
}

// The entry point runs again during Bun HMR; Replay must retain its existing client.
if (!Sentry.getClient()) {
  const dsn = import.meta.env?.VITE_SENTRY_DSN;
  // local builds run in production mode too; only the live site reports
  const deployed = location.hostname === "sonosphere.fm";
  const enabled = import.meta.env?.VITE_SENTRY_DISABLED !== "1" && (deployed || !!dsn);
  const replaySampled = enabled && sampleReplay();
  Sentry.init({
    dsn: dsn ?? (deployed ? "https://871bed67ac8e4f45ad7eaa2c78c19646@rustrak.edideaur.works/2" : undefined),
    tunnel: dsn ? undefined : "/api/diag",
    enabled,
    environment: import.meta.env?.VITE_SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    release,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.reactRouterBrowserTracingIntegration({
        useEffect,
        useLocation,
        useNavigationType,
        createRoutesFromChildren,
        matchRoutes,
      }),
    ],
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
    replaysSessionSampleRate: replaySampled ? 1.0 : 0,
    replaysOnErrorSampleRate: 0,
    // Injected by browsers and extensions, or third-party lookups we cannot act on.
    ignoreErrors: [
      /__firefox__/,
      /window\.ethereum/,
      /Failed to fetch \(plausible\.sonosphere\.fm\)/,
      /Failed to fetch \((?:lyricsplus[^)]*|lyrics-plus-backend\.vercel\.app)\)/,
      /^AbortError: signal is aborted without reason$/,
    ],
    beforeSend(event, hint) {
      const env = import.meta.env?.VITE_SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development";
      if (env !== "production") return null;
      // A build asset that fails to load belongs to a previous deploy: reload instead of reporting it.
      const stale = event.exception?.values?.some((e) => isStaleBuild(e.value));
      if (stale || isFailedBuildLink(hint.originalException)) {
        recoverAsset();
        return null;
      }
      return event;
    },
  });

  // Errors still report normally; only sampled tabs record a replay or pre-error frames.
  if (replaySampled) {
    const loadReplay = () => {
      void import("./sentry-replay").then(({ addReplay }) => addReplay()).catch(() => {});
    };
    const scheduleReplay = () => {
      if ("requestIdleCallback" in window) requestIdleCallback(loadReplay);
      else setTimeout(loadReplay, 1000);
    };
    if (document.readyState === "complete") scheduleReplay();
    else window.addEventListener("load", scheduleReplay, { once: true });
  }
}
