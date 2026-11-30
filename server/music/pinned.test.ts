import { afterEach, expect, test } from "bun:test";
import { PinnedAddressError, pinnedFetch } from "./pinned";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("refuses a private address before making a connection", async () => {
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    return new Response();
  }) as unknown as typeof fetch;

  await expect(
    pinnedFetch("https://music.example/rest/ping", {}, async () => ({
      state: "private",
      addresses: [{ address: "127.0.0.1", family: 4 }],
    }))
  ).rejects.toBeInstanceOf(PinnedAddressError);
  expect(called).toBe(false);
});

test("pins the validated IP while preserving Host and TLS server name", async () => {
  const calls: { url: string; init: RequestInit & { proxy?: false; tls?: { serverName?: string } } }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init as RequestInit & { proxy?: false; tls?: { serverName?: string } } });
    return new Response("ok");
  }) as typeof fetch;

  const response = await pinnedFetch(
    "https://music.example:8443/rest/ping?x=1",
    { headers: { Authorization: "Bearer secret" } },
    async () => ({ state: "ok", addresses: [{ address: "203.0.113.7", family: 4 }] })
  );

  expect(await response.text()).toBe("ok");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://203.0.113.7:8443/rest/ping?x=1");
  expect(new Headers(calls[0]!.init.headers).get("Host")).toBe("music.example:8443");
  expect(new Headers(calls[0]!.init.headers).get("Authorization")).toBe("Bearer secret");
  expect(calls[0]!.init.redirect).toBe("error");
  expect(calls[0]!.init.proxy).toBe(false);
  expect(calls[0]!.init.tls?.serverName).toBe("music.example");
});

test("formats IPv6 targets and falls through an unreachable address", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    if (urls.length === 1) throw new Error("unreachable");
    return new Response("ok");
  }) as typeof fetch;

  await pinnedFetch("http://music.example/rest/ping", {}, async () => ({
    state: "ok",
    addresses: [
      { address: "2001:db8::1", family: 6 },
      { address: "203.0.113.8", family: 4 },
    ],
  }));

  expect(urls).toEqual(["http://[2001:db8::1]/rest/ping", "http://203.0.113.8/rest/ping"]);
});

test("uses the addresses already checked instead of resolving again", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response("ok");
  }) as typeof fetch;
  let resolved = false;

  await pinnedFetch(
    "https://music.example/rest/ping",
    { resolved: { state: "ok", addresses: [{ address: "203.0.113.9", family: 4 }] } },
    async () => {
      resolved = true;
      return { state: "ok", addresses: [] };
    }
  );

  expect(resolved).toBe(false);
  expect(calls).toEqual(["https://203.0.113.9/rest/ping"]);
});
