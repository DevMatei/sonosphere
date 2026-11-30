import { afterAll, afterEach, expect, test } from "bun:test";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
let calls: { url: string; init?: RequestInit }[] = [];
let reply: () => Promise<Response> = async () => Response.json({});

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  calls.push({ url: String(input), init });
  return reply();
}) as typeof fetch;

process.env.DISCORD_CLIENT_ID = "discord-id";
process.env.DISCORD_CLIENT_SECRET = "discord-secret";
process.env.GOOGLE_CLIENT_ID = "google-id";
process.env.GOOGLE_CLIENT_SECRET = "google-secret";
process.env.TWITCH_CLIENT_ID = "twitch-id";
process.env.TWITCH_CLIENT_SECRET = "twitch-secret";

const providers = await import("./providers");

afterAll(() => {
  globalThis.fetch = originalFetch;
  process.env = originalEnv;
});

afterEach(() => {
  calls = [];
  reply = async () => Response.json({});
});

test("configured providers are exposed with their labels", () => {
  expect(providers.PROVIDERS.map((provider) => provider.id)).toEqual(["discord", "google", "twitch"]);
  expect(providers.providerById("google")?.label).toBe("Google");
  expect(providers.providerById("unknown")).toBeNull();
  expect(providers.providerLabel("twitch")).toBe("Twitch");
  expect(providers.providerLabel("github")).toBe("github");
});

test("Discord profiles normalize the email and only trust an explicit verification", async () => {
  reply = async () => Response.json({ id: 123, username: "Alice", email: "Alice@Example.TEST", verified: true });
  const profile = await providers.providerById("discord")!.profile("access-token");

  expect(profile).toEqual({
    subject: "123",
    name: "Alice",
    email: "alice@example.test",
    emailVerified: true,
  });
  expect(calls[0]!.url).toBe("https://discord.com/api/users/@me");
  expect(calls[0]!.init?.headers).toEqual({ Authorization: "Bearer access-token", Accept: "application/json" });
  expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
});

test("Discord only counts a literal true as verified and tolerates a missing email", async () => {
  reply = async () => Response.json({ id: 123, username: "Alice", email: "a@b.test", verified: "true" });
  expect((await providers.providerById("discord")!.profile("token")).emailVerified).toBe(false);

  reply = async () => Response.json({ id: 123, username: "Alice" });
  expect(await providers.providerById("discord")!.profile("token")).toMatchObject({
    email: null,
    emailVerified: false,
  });
});

test("Google profiles prefer the email as the display name", async () => {
  reply = async () => Response.json({ sub: "g-1", email: "Mary@Example.TEST", email_verified: true });
  expect(await providers.providerById("google")!.profile("token")).toEqual({
    subject: "g-1",
    name: "mary@example.test",
    email: "mary@example.test",
    emailVerified: true,
  });
  expect(calls[0]!.url).toBe("https://openidconnect.googleapis.com/v1/userinfo");
});

test("Google allows a missing email and requires an explicit verification", async () => {
  reply = async () => Response.json({ sub: "g-1", email_verified: 1 });
  expect(await providers.providerById("google")!.profile("token")).toMatchObject({
    name: "",
    email: null,
    emailVerified: false,
  });
});

test("Twitch profiles use the preferred username", async () => {
  reply = async () =>
    Response.json({ sub: "t-1", preferred_username: "AliceLive", email: "Twitch@Example.TEST", email_verified: true });
  expect(await providers.providerById("twitch")!.profile("token")).toEqual({
    subject: "t-1",
    name: "AliceLive",
    email: "twitch@example.test",
    emailVerified: true,
  });
  expect(calls[0]!.url).toBe("https://id.twitch.tv/oauth2/userinfo");
});

test("Twitch has no email or name when the provider omits them", async () => {
  reply = async () => Response.json({ sub: "t-1" });
  expect(await providers.providerById("twitch")!.profile("token")).toEqual({
    subject: "t-1",
    name: "",
    email: null,
    emailVerified: false,
  });
});

test("a failed profile request includes the URL and status", async () => {
  reply = async () => new Response("forbidden", { status: 403 });
  await expect(providers.providerById("google")!.profile("token")).rejects.toThrow(
    "https://openidconnect.googleapis.com/v1/userinfo answered 403"
  );
});

test("a provider with only one credential is not offered", async () => {
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.TWITCH_CLIENT_ID;
  const path = "./providers?partial-config";
  const partial = (await import(path)) as typeof providers;

  expect(partial.PROVIDERS.map((provider) => provider.id)).toEqual(["discord"]);
  expect(partial.providerById("google")).toBeNull();
});
