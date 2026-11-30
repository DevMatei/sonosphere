import { afterAll, beforeEach, expect, test } from "bun:test";
import type { Activity } from "./api";

process.env.DISCORD_CLIENT_ID = "client-id";
process.env.DISCORD_CLIENT_SECRET = "client-secret";

const state = {
  responses: [] as (Response | Error)[],
  calls: [] as { url: string; init?: RequestInit }[],
};

const originalFetch = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  state.calls.push({ url: String(input), init });
  const next = state.responses.shift();
  if (!next) throw new Error("no queued response");
  if (next instanceof Error) throw next;
  return next;
}) as typeof fetch;

const api = await import("./api");

const json = (body: unknown, status = 200) => Response.json(body, { status });

const bodyOf = (init?: RequestInit) => new URLSearchParams(String(init?.body));

beforeEach(() => {
  state.responses = [];
  state.calls = [];
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

test("exchangeCode posts the authorization code and reads the tokens", async () => {
  state.responses = [json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 })];

  const tokens = await api.exchangeCode("code-1", "https://sonosphere.test/callback");

  expect(tokens).toEqual({ access: "access", refresh: "refresh", expiresIn: 3600 });
  const [call] = state.calls;
  expect(call!.url).toBe("https://discord.com/api/v10/oauth2/token");
  expect(call!.init?.method).toBe("POST");
  expect(bodyOf(call!.init)).toEqual(
    new URLSearchParams({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://sonosphere.test/callback",
      client_id: "client-id",
      client_secret: "client-secret",
    })
  );
});

test("exchangeCode defaults missing token fields", async () => {
  state.responses = [json({ access_token: "access" })];

  expect(await api.exchangeCode("code", "https://sonosphere.test/callback")).toEqual({
    access: "access",
    refresh: "",
    expiresIn: 604800,
  });
});

test("exchangeCode rejects an errored or incomplete answer", async () => {
  state.responses = [json({ error: "invalid_grant" }, 400)];
  await expect(api.exchangeCode("code", "https://sonosphere.test/callback")).rejects.toThrow(
    "Discord token exchange answered 400"
  );

  state.responses = [json({ refresh_token: "only-refresh" })];
  await expect(api.exchangeCode("code", "https://sonosphere.test/callback")).rejects.toThrow(
    "Discord token exchange answered 200"
  );

  state.responses = [new Response("not json")];
  await expect(api.exchangeCode("code", "https://sonosphere.test/callback")).rejects.toThrow(
    "Discord token exchange answered 200"
  );
});

test("refresh posts the refresh token and follows a rotated pair", async () => {
  state.responses = [json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 7200 })];

  expect(await api.refresh("old-refresh")).toEqual({
    access: "new-access",
    refresh: "new-refresh",
    expiresIn: 7200,
  });
  expect(bodyOf(state.calls[0]!.init)).toEqual(
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: "old-refresh",
      client_id: "client-id",
      client_secret: "client-secret",
    })
  );
});

test("refresh reports a withdrawn grant as revoked", async () => {
  state.responses = [json({ error: "invalid_grant" }, 400)];

  await expect(api.refresh("refresh")).rejects.toBeInstanceOf(api.Revoked);
});

test("refresh treats other failures as ordinary errors", async () => {
  state.responses = [json({ error: "invalid_client" }, 401)];
  await expect(api.refresh("refresh")).rejects.toThrow("Discord token refresh answered 401");

  state.responses = [json({ refresh_token: "no-access" })];
  await expect(api.refresh("refresh")).rejects.toThrow("Discord token refresh answered 200");
});

test("revoke posts the token without requiring a successful answer", async () => {
  state.responses = [new Response(null, { status: 500 })];

  await expect(api.revoke("token-1")).resolves.toBeUndefined();

  expect(state.calls[0]!.url).toBe("https://discord.com/api/v10/oauth2/token/revoke");
  expect(bodyOf(state.calls[0]!.init)).toEqual(
    new URLSearchParams({ token: "token-1", client_id: "client-id", client_secret: "client-secret" })
  );
});

test("me reads the profile with a bearer token", async () => {
  state.responses = [json({ id: "42", username: "edi", global_name: "Edi" })];

  expect(await api.me("access")).toEqual({ id: "42", username: "edi", globalName: "Edi" });
  const [call] = state.calls;
  expect(call!.url).toBe("https://discord.com/api/v10/users/@me");
  expect(new Headers(call!.init?.headers).get("Authorization")).toBe("Bearer access");
});

test("me falls back to an empty display name and rejects a missing id", async () => {
  state.responses = [json({ id: "42", username: "edi", global_name: null })];
  expect((await api.me("access")).globalName).toBe("");

  state.responses = [json({ username: "edi" })];
  await expect(api.me("access")).rejects.toThrow("Discord profile answered 200");

  state.responses = [json({ id: "42" }, 401)];
  await expect(api.me("access")).rejects.toThrow("Discord profile answered 401");
});

test("assets keeps only named entries and tolerates failures", async () => {
  state.responses = [
    json([
      { id: "1", name: "sonosphere" },
      { id: "2" },
      { name: "missing-id" },
      "not an object",
      { id: 3, name: "wrong-id-type" },
    ]),
  ];

  expect(await api.assets()).toEqual([{ id: "1", name: "sonosphere" }]);
  expect(state.calls[0]!.url).toBe("https://discord.com/api/v10/oauth2/applications/client-id/assets");

  state.responses = [json({ not: "an array" })];
  expect(await api.assets()).toEqual([]);

  state.responses = [json([{ id: "1", name: "sonosphere" }], 500)];
  expect(await api.assets()).toEqual([]);
});

test("createSession sends the activity and carries the new token", async () => {
  const activity: Activity = {
    type: 2,
    name: "Sonosphere",
    application_id: "client-id",
    platform: "desktop",
    details: "Song",
  };
  state.responses = [json({ token: "session-token" })];

  expect(await api.createSession("access", activity)).toEqual({ ok: true, value: { token: "session-token" } });
  expect(state.calls[0]!.url).toBe("https://discord.com/api/v10/users/@me/headless-sessions");
  expect(new Headers(state.calls[0]!.init?.headers).get("Authorization")).toBe("Bearer access");
  expect(JSON.parse(String(state.calls[0]!.init?.body))).toEqual({ activities: [activity] });
});

test("updateSession sends the current token and activity", async () => {
  const activity: Activity = {
    type: 2,
    name: "Sonosphere",
    application_id: "client-id",
    platform: "desktop",
  };
  state.responses = [json({ token: "rotated" })];

  expect(await api.updateSession("access", "old-token", activity)).toEqual({
    ok: true,
    value: { token: "rotated" },
  });
  expect(JSON.parse(String(state.calls[0]!.init?.body))).toEqual({ token: "old-token", activities: [activity] });
});

test("headless sessions map Discord's failure answers", async () => {
  const activity = { type: 2 } as Activity;

  state.responses = [new Response(null, { status: 401 })];
  expect(await api.createSession("access", activity)).toEqual({ ok: false, error: { type: "unauthorized" } });

  state.responses = [json({ retry_after: 7 }, 429)];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "rate_limited", retryAfter: 7 },
  });

  state.responses = [new Response(null, { status: 429 })];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "rate_limited", retryAfter: 5 },
  });

  state.responses = [json({ retry_after: 2000 }, 202)];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "application_not_cached", retryAfter: 2 },
  });

  state.responses = [new Response(null, { status: 202 })];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "application_not_cached", retryAfter: 4 },
  });

  state.responses = [new Response(null, { status: 204 })];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "unexpected", statusCode: 204 },
  });

  state.responses = [new Response("not json")];
  expect(await api.createSession("access", activity)).toEqual({
    ok: false,
    error: { type: "unexpected", statusCode: 200 },
  });
});

test("headless sessions report a network failure without an HTTP status", async () => {
  state.responses = [new Error("offline")];

  expect(await api.createSession("access", { type: 2 } as Activity)).toEqual({
    ok: false,
    error: { type: "network", message: "offline" },
  });
});

test("deleteSession removes the session token", async () => {
  state.responses = [new Response(null, { status: 204 })];

  expect(await api.deleteSession("access", "session-token")).toEqual({ ok: true, value: null });
  expect(state.calls[0]!.url).toBe("https://discord.com/api/v10/users/@me/headless-sessions/delete");
  expect(JSON.parse(String(state.calls[0]!.init?.body))).toEqual({ token: "session-token" });
});

test("deleteSession maps unauthorized, rate limited and unexpected answers", async () => {
  state.responses = [new Response(null, { status: 401 })];
  expect(await api.deleteSession("access", "token")).toEqual({ ok: false, error: { type: "unauthorized" } });

  state.responses = [json({ retry_after: 3 }, 429)];
  expect(await api.deleteSession("access", "token")).toEqual({
    ok: false,
    error: { type: "rate_limited", retryAfter: 3 },
  });

  state.responses = [new Response(null, { status: 500 })];
  expect(await api.deleteSession("access", "token")).toEqual({
    ok: false,
    error: { type: "unexpected", statusCode: 500 },
  });

  state.responses = [new Error("offline")];
  expect(await api.deleteSession("access", "token")).toEqual({
    ok: false,
    error: { type: "network", message: "offline" },
  });
});
