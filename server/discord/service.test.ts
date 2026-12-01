import { afterAll, beforeAll, beforeEach, expect, jest, mock, test } from "bun:test";
import type { Listener } from "./gateway";

process.env.DISCORD_BOT_TOKEN = "bot-token";
process.env.DISCORD_CLIENT_ID = "own-app";

type Optin = { userId: number; lastPlayAt: number | null; createdAt: number };
type Watched = { discordId: string; userId: number; spotify: boolean };

const state = {
  watched: [] as Watched[],
  watchedCalls: [] as (number[] | undefined)[],
  watchedFailure: false,
  holdWatched: undefined as Promise<void> | undefined,
  changed: (_userId: number) => {},
  reconnect: () => {},
  optins: new Map<number, Optin>(),
  optinCalls: [] as { userId: number; on: boolean }[],
  ids: new Map<number, string>(),
  cache: new Map<string, unknown>(),
  fetched: [] as { url: string; authorization: string | null }[],
  memberStatus: 200,
  nowPlaying: [] as { userId: number; input: unknown }[],
  cleared: [] as { userId: number; trackId: number | undefined }[],
  scrobbles: [] as { userId: number; inputs: unknown[]; source: string }[],
  accepted: true,
  counted: [] as number[],
  sent: [] as { artist: string | null; track: string | null }[],
  listener: null as Listener | null,
  exclusiveNames: [] as string[],
};

let started = () => {};
const ready = new Promise<void>((resolve) => {
  started = resolve;
});

mock.module("@sentry/bun", () => ({ captureException: () => {} }));
mock.module("../kv", () => ({
  exclusive: async (name: string, _ttl: number, job: () => Promise<void>) => {
    state.exclusiveNames.push(name);
    await job();
  },
  getJson: async (key: string) => state.cache.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    state.cache.set(key, value);
  },
}));
mock.module("../listening/repo", () => ({
  clearNowPlaying: async (userId: number, trackId?: number) => {
    state.cleared.push({ userId, trackId });
  },
}));
mock.module("../listening/service", () => ({
  setNowPlaying: async (userId: number, input: unknown) => {
    state.nowPlaying.push({ userId, input });
    return { trackId: 42 };
  },
  scrobbleMany: async (userId: number, inputs: unknown[], source: string) => {
    state.scrobbles.push({ userId, inputs, source });
    return [{ accepted: state.accepted }];
  },
}));
mock.module("./repo", () => ({
  listenWatched: async (changed: (userId: number) => void, reconnect: () => void) => {
    state.changed = changed;
    state.reconnect = reconnect;
    reconnect();
    return { unlisten: async () => {} };
  },
  watched: async (userIds?: number[]) => {
    state.watchedCalls.push(userIds);
    if (state.watchedFailure) throw new Error("Database unavailable");
    const snapshot = state.watched.filter((member) => !userIds || userIds.includes(member.userId));
    await state.holdWatched;
    return snapshot;
  },
  findOptin: async (userId: number) => state.optins.get(userId) ?? null,
  discordIdOf: async (userId: number) => state.ids.get(userId) ?? null,
  setOptin: async (userId: number, on: boolean) => {
    state.optinCalls.push({ userId, on });
    if (on) state.optins.set(userId, { userId, lastPlayAt: null, createdAt: 1 });
    else state.optins.delete(userId);
  },
  sentAround: async () => state.sent,
  counted: async (userId: number) => {
    state.counted.push(userId);
  },
}));
mock.module("./gateway", () => ({
  watch: async (_token: string, _guildId: string, listener: Listener) => {
    state.listener = listener;
    started();
    await new Promise<never>(() => {});
  },
}));

const originalFetch = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  state.fetched.push({
    url: url.pathname,
    authorization: new Headers(init?.headers).get("authorization"),
  });
  if (state.memberStatus === 404) return new Response(null, { status: 404 });
  if (state.memberStatus !== 200) return new Response(null, { status: state.memberStatus });
  return Response.json({});
}) as typeof fetch;

const service = await import("./service");

async function enabledStatus(userId: number) {
  const result = await service.status(userId);
  if (!result.enabled) throw new Error("Discord status is disabled");
  return result;
}

const flush = async (count = 10) => {
  for (let i = 0; i < count; i++) await Promise.resolve();
};

beforeAll(async () => {
  jest.useFakeTimers();
  state.watched = [
    { discordId: "discord-7", userId: 7, spotify: false },
    { discordId: "discord-8", userId: 8, spotify: true },
  ];
  state.ids.set(7, "discord-7");
  state.ids.set(8, "discord-8");
  service.startDiscord();
  await ready;
  expect(state.exclusiveNames).toEqual(["discord-presence"]);
  expect(state.watchedCalls).toEqual([undefined]);
});

beforeEach(() => {
  state.watchedCalls = [];
  state.optins.clear();
  state.optinCalls = [];
  state.cache.clear();
  state.fetched = [];
  state.memberStatus = 200;
  state.nowPlaying = [];
  state.cleared = [];
  state.scrobbles = [];
  state.accepted = true;
  state.counted = [];
  state.sent = [];
  state.exclusiveNames = [];
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
  const g = globalThis as { __spinDiscord?: ReturnType<typeof setInterval> };
  clearInterval(g.__spinDiscord);
});

test("an idle watcher does not reload the member list", async () => {
  try {
    jest.advanceTimersByTime(180_000);
    await flush();
    expect(state.watchedCalls).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

test("status explains an unlinked account without asking Discord", async () => {
  expect(await service.status(99)).toEqual({
    enabled: true,
    linked: false,
    inServer: false,
    on: false,
    lastPlayAt: null,
  });
  expect(state.fetched).toEqual([]);
});

test("status reports a linked member from the cached membership and opt-in", async () => {
  state.cache.set("discord-member:discord-7", { in: true, refreshAt: Date.now() + 60_000 });
  state.optins.set(7, { userId: 7, lastPlayAt: 555, createdAt: 1 });

  expect(await service.status(7)).toEqual({
    enabled: true,
    linked: true,
    inServer: true,
    on: true,
    lastPlayAt: 555,
  });
  expect(state.fetched).toEqual([]);
});

test("a fresh membership lookup is cached for later status calls", async () => {
  expect((await enabledStatus(7)).inServer).toBe(true);
  expect(state.fetched).toEqual([
    { url: "/api/v10/guilds/1573635846580736042/members/discord-7", authorization: "Bot bot-token" },
  ]);
  expect(state.cache.get("discord-member:discord-7")).toMatchObject({ in: true });

  expect((await enabledStatus(7)).inServer).toBe(true);
  expect(state.fetched).toHaveLength(1);
});

test("a 404 means the member is not in the server and is cached as absent", async () => {
  state.memberStatus = 404;

  expect((await enabledStatus(7)).inServer).toBe(false);
  expect(state.cache.get("discord-member:discord-7")).toMatchObject({ in: false });

  expect((await enabledStatus(7)).inServer).toBe(false);
  expect(state.fetched).toHaveLength(1);
});

test("a Discord failure surfaces instead of reporting the member absent", async () => {
  state.memberStatus = 500;

  await expect(service.status(7)).rejects.toThrow("Discord member lookup answered 500");
  expect(state.cache.has("discord-member:discord-7")).toBe(false);
});

test("toggling writes the opt-in and returns status without reading the whole watch list", async () => {
  state.cache.set("discord-member:discord-7", { in: true, refreshAt: Date.now() + 60_000 });

  expect(await service.toggle(7, true)).toMatchObject({ on: true, lastPlayAt: null });
  expect(state.optinCalls).toEqual([{ userId: 7, on: true }]);
  expect(state.watchedCalls).toEqual([]);

  expect(await service.toggle(7, false)).toMatchObject({ on: false });
  expect(state.optinCalls).toEqual([
    { userId: 7, on: true },
    { userId: 7, on: false },
  ]);
});

test("notifications apply only the affected membership updates and drop removed listeners", async () => {
  const member = { discordId: "discord-9", userId: 9, spotify: false };
  const presence = {
    userId: member.discordId,
    activities: [{ type: 2, name: "YouTube Music", details: "Track", state: "Artist" }],
  };
  state.listener!.presence(presence);
  expect(state.nowPlaying).toEqual([]);

  state.watched.push(member);
  state.changed(member.userId);
  await flush();
  state.listener!.presence(presence);
  await flush();
  expect(state.nowPlaying).toHaveLength(1);

  state.watched = state.watched.filter((row) => row !== member);
  state.changed(member.userId);
  await flush();
  state.listener!.presence(presence);
  expect(state.watchedCalls).toEqual([[9], [9]]);
  expect(state.cleared).toEqual([{ userId: 9, trackId: 42 }]);
  expect(state.nowPlaying).toHaveLength(1);
});

test("changes arriving during a membership read are processed after it", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  state.holdWatched = promise;
  state.changed(7);
  state.changed(7);
  state.changed(8);
  expect(state.watchedCalls).toEqual([[7]]);
  state.holdWatched = undefined;
  resolve();
  await flush();
  expect(state.watchedCalls).toEqual([[7], [7, 8]]);
});

test("a reconnect reconciles missed changes and a failed reload retries", async () => {
  jest.useFakeTimers();
  try {
    state.watchedFailure = true;
    state.changed(7);
    await flush();
    expect(state.watchedCalls).toEqual([[7]]);
    state.watchedFailure = false;
    jest.advanceTimersByTime(5000);
    await flush();
    expect(state.watchedCalls).toEqual([[7], undefined]);

    state.reconnect();
    await flush();
    expect(state.watchedCalls).toEqual([[7], undefined, undefined]);
  } finally {
    state.watchedFailure = false;
    jest.useRealTimers();
  }
});

test("non-listening, own-app, unlinked and Spotify activities are ignored", async () => {
  state.listener!.presence({
    userId: "discord-7",
    activities: [{ type: 0, name: "Playing", details: "Track", state: "Artist" }],
  });
  state.listener!.presence({
    userId: "discord-7",
    activities: [{ type: 2, name: "Sonosphere", details: "Track", state: "Artist", application_id: "own-app" }],
  });
  state.listener!.presence({
    userId: "discord-7",
    activities: [{ type: 2, name: "YouTube Music", details: " ", state: "Artist" }],
  });
  state.listener!.presence({
    userId: "discord-99",
    activities: [{ type: 2, name: "YouTube Music", details: "Track", state: "Artist" }],
  });
  state.listener!.presence({
    userId: "discord-8",
    activities: [{ type: 2, name: "Spotify", details: "Track", state: "Artist" }],
  });
  await flush();

  expect(state.nowPlaying).toEqual([]);
});

test("a long-enough presence is filed after settling and its now playing is cleared", async () => {
  state.optins.set(7, { userId: 7, lastPlayAt: null, createdAt: 1 });
  const start = Date.now() - 120_000;
  const activity = {
    type: 2,
    name: "YouTube Music",
    details: "Song",
    state: "Artist",
    assets: { large_text: "Album" },
    timestamps: { start, end: start + 200_000 },
  };

  state.listener!.presence({ userId: "discord-7", activities: [activity] });
  await flush();

  expect(state.nowPlaying).toEqual([
    {
      userId: 7,
      input: { artist: "Artist", track: "Song", album: "Album", duration: 200 },
    },
  ]);
  expect(state.cleared).toEqual([]);

  jest.useFakeTimers();
  try {
    state.listener!.presence({ userId: "discord-7", activities: [{ ...activity, details: "Next" }] });
    await flush();

    expect(state.cleared).toEqual([{ userId: 7, trackId: 42 }]);

    jest.advanceTimersByTime(90_000);
    await flush();

    expect(state.scrobbles).toEqual([
      {
        userId: 7,
        inputs: [
          {
            artist: "Artist",
            track: "Song",
            album: "Album",
            duration: 200,
            timestamp: Math.floor(start / 1000),
          },
        ],
        source: "discord",
      },
    ]);
    expect(state.counted).toEqual([7]);
  } finally {
    jest.useRealTimers();
  }
});
