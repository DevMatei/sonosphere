import { afterEach, expect, test } from "bun:test";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("seek sends PUT to Spotify", async () => {
  const calls: { url: string; method: string | undefined; authorization: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const { spotifyFetch } = await import("./request");
  const response = await spotifyFetch(
    "https://api.spotify.com/v1/me/player/seek?position_ms=1234",
    "PUT",
    async () => ({
      headers: { Authorization: "Bearer token" },
    })
  );

  expect(response.status).toBe(204);
  expect(calls).toEqual([
    {
      url: "https://api.spotify.com/v1/me/player/seek?position_ms=1234",
      method: "PUT",
      authorization: "Bearer token",
    },
  ]);
});

test("a token refresh retries with the same PUT method", async () => {
  const methods: (string | undefined)[] = [];
  const forced: boolean[] = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method);
    return new Response(null, { status: methods.length === 1 ? 401 : 204 });
  }) as typeof fetch;

  const { spotifyFetch } = await import("./request");
  const response = await spotifyFetch("https://api.spotify.com/v1/me/player/seek", "PUT", async (force) => {
    forced.push(force);
    return { headers: { Authorization: `Bearer ${force ? "fresh" : "stale"}` } };
  });

  expect(response.status).toBe(204);
  expect(methods).toEqual(["PUT", "PUT"]);
  expect(forced).toEqual([false, true]);
});

test("Spotify returns a second 401 without retrying again", async () => {
  const tokens: (string | null)[] = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    tokens.push(new Headers(init?.headers).get("Authorization"));
    return Response.json({ error: { status: 401, message: "Invalid access token" } }, { status: 401 });
  }) as typeof fetch;

  const { spotifyFetch } = await import("./request");
  const response = await spotifyFetch("https://api.spotify.com/v1/me/player", "GET", async (force) => ({
    headers: { Authorization: `Bearer ${force ? "fresh" : "expired"}` },
  }));
  expect(response.status).toBe(401);
  expect(tokens).toEqual(["Bearer expired", "Bearer fresh"]);
});
