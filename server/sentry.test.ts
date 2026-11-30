import { afterEach, expect, mock, test } from "bun:test";

type InitOptions = {
  dsn?: string;
  enabled: boolean;
  environment?: string;
  release?: string;
  tracesSampleRate: number;
  beforeSend: (event: Record<string, unknown>, hint: unknown) => unknown;
};

const inits: InitOptions[] = [];

mock.module("@sentry/bun", () => ({
  init: (options: InitOptions) => void inits.push(options),
  captureException: () => {},
  captureMessage: () => {},
  startSpan: (_options: unknown, run: () => unknown) => run(),
}));

const keys = ["SENTRY_DSN", "SENTRY_RELEASE", "SENTRY_DISABLED", "SITE_URL", "GIT_SHA", "NODE_ENV"] as const;
const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]])) as Record<
  (typeof keys)[number],
  string | undefined
>;

afterEach(() => {
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  inits.length = 0;
});

const load = async () => {
  const module = await import(`./sentry.ts?test=${crypto.randomUUID()}`);
  expect(module).toBeDefined();
  expect(inits).toHaveLength(1);
  return inits[0]!;
};

test("initializes Sentry from an explicit DSN and release", async () => {
  process.env.SENTRY_DSN = "https://public@errors.example/42";
  process.env.SENTRY_RELEASE = "release-123";
  process.env.NODE_ENV = "test";
  delete process.env.SENTRY_DISABLED;
  delete process.env.SITE_URL;

  const options = await load();
  expect(options.dsn).toBe("https://public@errors.example/42");
  expect(options.enabled).toBe(true);
  expect(options.environment).toBe("test");
  expect(options.release).toBe("release-123");
  expect(options.tracesSampleRate).toBe(1);
});

test("reports nothing outside production", async () => {
  process.env.SENTRY_DSN = "https://public@errors.example/42";
  process.env.SENTRY_RELEASE = "release-123";
  process.env.NODE_ENV = "test";

  const options = await load();
  const event = { exception: { values: [{ type: "Error", value: "boom" }] } };
  expect(options.beforeSend(event, {})).toBeNull();
});

test("only reports real failures in production", async () => {
  process.env.SENTRY_DSN = "https://public@errors.example/42";
  process.env.SENTRY_RELEASE = "release-123";
  process.env.NODE_ENV = "production";

  const options = await load();
  expect(options.tracesSampleRate).toBe(0.1);

  const event = { exception: { values: [{ type: "Error", value: "boom" }] } };
  expect(options.beforeSend(event, {})).toBe(event);

  expect(options.beforeSend({ exception: { values: [{ type: "AbortError", value: "aborted" }] } }, {})).toBeNull();
  expect(
    options.beforeSend(
      { exception: { values: [{ type: "Error", value: "Error: connection closed unexpectedly" }] } },
      {}
    )
  ).toBeNull();
  expect(options.beforeSend({ exception: { values: [{ type: "TypeError", value: "other" }] } }, {})).not.toBeNull();
  expect(options.beforeSend({}, {})).toEqual({});
});

test("uses Cloudflare's default DSN only for the deployed site", async () => {
  delete process.env.SENTRY_DSN;
  process.env.SENTRY_RELEASE = "deploy-release";
  process.env.SITE_URL = "https://sonosphere.fm";
  process.env.NODE_ENV = "production";
  delete process.env.SENTRY_DISABLED;

  const options = await load();
  expect(options.dsn).toBe("https://62e81253f648439c9e4564bb857a504b@rustrak.edideaur.works/3");
  expect(options.enabled).toBe(true);
  expect(options.environment).toBe("production");
  expect(options.tracesSampleRate).toBe(0.1);
});

test("needs both a deployed release and the canonical site for the default DSN", async () => {
  delete process.env.SENTRY_DSN;
  delete process.env.SENTRY_RELEASE;
  process.env.GIT_SHA = "fallback-sha";
  process.env.SITE_URL = "https://sonosphere.fm";
  process.env.NODE_ENV = "production";

  const options = await load();
  expect(options.dsn).toBeUndefined();
  expect(options.enabled).toBe(false);
  expect(options.release).toBe("fallback-sha");
});

test("SENTRY_DISABLED=1 overrides an explicit DSN", async () => {
  process.env.SENTRY_DSN = "https://public@errors.example/42";
  process.env.SENTRY_RELEASE = "release-123";
  process.env.SENTRY_DISABLED = "1";
  process.env.NODE_ENV = "test";

  const options = await load();
  expect(options.enabled).toBe(false);
});

test("rejects non-canonical SITE_URL values for the default DSN", async () => {
  delete process.env.SENTRY_DSN;
  process.env.SENTRY_RELEASE = "deploy-release";
  process.env.SITE_URL = "https://sonosphere.fm.example";
  process.env.NODE_ENV = "production";

  const options = await load();
  expect(options.dsn).toBeUndefined();
  expect(options.enabled).toBe(false);
});
