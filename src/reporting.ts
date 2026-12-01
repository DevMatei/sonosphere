import type { ErrorInfo } from "react";
import { logger } from "../shared/log";

const log = logger("reporting");
const customDsn = import.meta.env?.VITE_SENTRY_DSN;
const deployed = location.hostname === "sonosphere.fm";
export const reportingEnabled = import.meta.env?.VITE_SENTRY_DISABLED !== "1" && (deployed || !!customDsn);
export const dsn =
  customDsn ?? (deployed ? "https://871bed67ac8e4f45ad7eaa2c78c19646@rustrak.edideaur.works/2" : undefined);
export const tunnel = customDsn ? undefined : "/api/diag";

type Report = { error: unknown; info?: ErrorInfo };
type Reporter = typeof import("./sentry");

let reporter: Reporter | undefined;
let starting = false;
let capturing = false;
let deadline: ReturnType<typeof setTimeout> | undefined;
const queued: Report[] = [];

function send({ error, info }: Report, current: Reporter) {
  if (info) current.reportRenderError(error, info);
  else current.reportEarlyError(error);
}

function capture(report: Report) {
  if (!reportingEnabled) return;
  if (reporter) send(report, reporter);
  else if (queued.length < 20) queued.push(report);
}

const onError = (event: ErrorEvent) => capture({ error: event.error ?? new Error(event.message) });
const onRejection = (event: PromiseRejectionEvent) => capture({ error: event.reason });

export function captureEarlyErrors() {
  if (!reportingEnabled || capturing || reporter) return;
  capturing = true;
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  deadline = setTimeout(scheduleReporting, 10_000);
}

export function scheduleReporting() {
  if (!reportingEnabled || starting || reporter) return;
  starting = true;
  const start = () => {
    void import("./sentry")
      .then((current) => {
        reporter = current;
        clearTimeout(deadline);
        window.removeEventListener("error", onError);
        window.removeEventListener("unhandledrejection", onRejection);
        for (const report of queued.splice(0)) send(report, current);
      })
      .catch((error) => log.debug("could not load error reporting", { error }));
  };
  if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 2000 });
  else setTimeout(start, 300);
}

export function captureRenderError(error: unknown, info: ErrorInfo) {
  capture({ error, info });
  scheduleReporting();
}
