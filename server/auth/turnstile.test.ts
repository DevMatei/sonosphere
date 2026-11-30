import { afterAll, beforeEach, expect, mock, test } from "bun:test";

type TestError = { status: number; key: string };
const state = {
  sentry: [] as unknown[],
};

mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw { status, key } satisfies TestError;
  },
}));
mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => state.sentry.push(error),
}));

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
let fetched: { url: string; body: URLSearchParams }[] = [];
let response: () => Promise<Response> = async () => Response.json({ success: true });

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  fetched.push({ url: String(input), body: init?.body as URLSearchParams });
  return response();
}) as typeof fetch;

process.env.NODE_ENV = "test";
process.env.TURNSTILE_SITE_KEY = "site-key";
process.env.TURNSTILE_SECRET_KEY = "secret-key";

const turnstile = await import("./turnstile");

afterAll(() => {
  globalThis.fetch = originalFetch;
  process.env = originalEnv;
});

beforeEach(() => {
  fetched = [];
  state.sentry = [];
  response = async () => Response.json({ success: true, action: "login" });
});

test("a configured site key is published to the client", () => {
  expect(turnstile.turnstileSiteKey()).toBe("site-key");
});

test("a valid token is verified with the secret and address", async () => {
  await turnstile.checkTurnstile("token", "203.0.113.4", "login");
  expect(fetched).toHaveLength(1);
  expect(fetched[0]!.url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
  expect(fetched[0]!.body.get("secret")).toBe("secret-key");
  expect(fetched[0]!.body.get("response")).toBe("token");
  expect(fetched[0]!.body.get("remoteip")).toBe("203.0.113.4");
});

test("the local address is not sent as a remote address, and a missing action passes", async () => {
  response = async () => Response.json({ success: true });
  await turnstile.checkTurnstile("token", "local", "signup");
  expect(fetched[0]!.body.has("remoteip")).toBe(false);
});

test("missing, empty, non-string and oversized tokens are refused before any request", async () => {
  for (const token of [undefined, null, "", 7, "x".repeat(2049)]) {
    await expect(turnstile.checkTurnstile(token, "203.0.113.4", "login")).rejects.toEqual({
      status: 400,
      key: "completeCheckNotRobot",
    });
  }
  expect(fetched).toEqual([]);
});

test("a failed check or a mismatched action is refused", async () => {
  response = async () => Response.json({ success: false, action: "login" });
  await expect(turnstile.checkTurnstile("token", "203.0.113.4", "login")).rejects.toEqual({
    status: 400,
    key: "robotCheckExpiredFailedTry",
  });

  response = async () => Response.json({ success: true, action: "signup" });
  await expect(turnstile.checkTurnstile("token", "203.0.113.4", "login")).rejects.toEqual({
    status: 400,
    key: "robotCheckExpiredFailedTry",
  });
});

test("a network failure is a temporary outage and is reported", async () => {
  const error = new Error("network down");
  response = async () => {
    throw error;
  };
  await expect(turnstile.checkTurnstile("token", "203.0.113.4", "login")).rejects.toEqual({
    status: 503,
    key: "couldNotConfirmNotRobot",
  });
  expect(state.sentry).toEqual([error]);
});

test("production without keys turns the check off", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  const path = "./turnstile?without-keys";
  const disabled = (await import(path)) as typeof turnstile;

  expect(disabled.turnstileSiteKey()).toBeNull();
  await disabled.checkTurnstile(undefined, "203.0.113.4", "login");
  expect(fetched).toEqual([]);
});

test("production with only one key still turns the check off", async () => {
  process.env.NODE_ENV = "production";
  process.env.TURNSTILE_SITE_KEY = "site-key";
  delete process.env.TURNSTILE_SECRET_KEY;
  const path = "./turnstile?half-configured";
  const disabled = (await import(path)) as typeof turnstile;

  expect(disabled.turnstileSiteKey()).toBeNull();
  await disabled.checkTurnstile("token", "203.0.113.4", "login");
  expect(fetched).toEqual([]);
});
