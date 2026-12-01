import { afterEach, beforeEach, expect, mock, test } from "bun:test";

const T = 1_700_000_000;
const SITE = "https://sonosphere.test";

type Result<T> = { ok: true; value: T } | { ok: false; error: { type: string; [key: string]: unknown } };

class Revoked extends Error {}

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (type: string, extra: Record<string, unknown> = {}): Result<never> => ({
  ok: false,
  error: { type, ...extra },
});

const state = {
  kv: new Map<string, unknown>(),
  takes: new Map<string, unknown[]>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  published: [] as { channel: string; message: string }[],
  subscribers: [] as { channel: string; listener: (message: string) => void }[],
  listening: [] as ((userId: number) => void)[],
  exclusive: [] as { name: string; ttl: number }[],
  done: null as (() => boolean) | null,
  link: null as Record<string, unknown> | null,
  playing: [] as { link: Record<string, unknown>; playing: Record<string, unknown> }[],
  updateResult: true,
  updates: [] as { userId: number; patch: Record<string, unknown> }[],
  saves: [] as Record<string, unknown>[],
  drops: [] as number[],
  discordId: null as string | null,
  exchange: { access: "access", refresh: "refresh", expiresIn: 3600 },
  profile: { id: "discord-7", username: "edi", globalName: "Edi" } as {
    id: string;
    username: string;
    globalName: string;
  },
  refresh: { access: "new-access", refresh: "new-refresh", expiresIn: 7200 },
  assets: [{ id: "asset-id", name: "sonosphere" }],
  creates: [] as { access: string; activity: Record<string, unknown> }[],
  updateSessions: [] as { access: string; token: string; activity: Record<string, unknown> }[],
  deletes: [] as { access: string; token: string }[],
  revoked: [] as string[],
  createResult: ok({ token: "new-token" }) as Result<{ token: string }>,
  createResults: [] as Result<{ token: string }>[],
  updateSessionResult: ok({ token: "rotated-token" }) as Result<{ token: string }>,
  deleteResult: ok(null) as Result<null>,
  deleteError: null as Error | null,
  refreshError: null as Error | null,
  exchangeError: null as Error | null,
  saveError: null as Error | null,
  revokeError: null as Error | null,
  updateSessionResults: new Map<string, Result<{ token: string }>>(),
  sentry: [] as unknown[],
};

const stopIfDone = () => {
  if (state.done?.()) (globalThis as { __spinPresenceStop?: () => void }).__spinPresenceStop?.();
};

mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => {
    state.sentry.push(error);
  },
}));
mock.module("../mail", () => ({ SITE_URL: SITE }));
mock.module("../realtime", () => ({
  onListeningChange: (listener: (userId: number) => void) => {
    state.listening.push(listener);
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  exclusive: async (name: string, ttl: number, job: () => Promise<void>) => {
    state.exclusive.push({ name, ttl });
    return job();
  },
  publish: async (channel: string, message: string) => {
    state.published.push({ channel, message });
  },
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.kv.set(key, value);
    stopIfDone();
  },
  trySetJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.kv.set(key, value);
    stopIfDone();
    return true;
  },
  subscribe: (channel: string, listener: (message: string) => void) => {
    state.subscribers.push({ channel, listener });
  },
  takeJson: async (key: string) => {
    const queued = state.takes.get(key);
    if (queued?.length) return queued.shift();
    const value = state.kv.get(key) ?? null;
    state.kv.delete(key);
    return value;
  },
  tryGetJson: async (key: string) => ({ value: state.kv.get(key) ?? null, ok: true }),
}));
mock.module("../seal", () => ({
  seal: (value: string) => `sealed:${value}`,
  unseal: (value: string) => (value.startsWith("sealed:") ? value.slice(7) : null),
}));
mock.module("../discord/repo", () => ({
  discordIdOf: async () => state.discordId,
}));
mock.module("../util", () => ({
  now: () => T,
  rid: () => "state-id",
  digest: (value: string) => `hash:${value}`,
}));
mock.module("../http", () => ({
  bad: (key: string) => {
    throw new Error(`bad:${key}`);
  },
  fail: (status: number, key: string) => {
    throw new Error(`fail:${status}:${key}`);
  },
  limit: async () => {},
}));
mock.module("./api", () => ({
  CLIENT_ID: "client-id",
  SCOPE: "identify sdk.social_layer_presence",
  Revoked,
  assets: async () => state.assets,
  exchangeCode: async () => {
    if (state.exchangeError) throw state.exchangeError;
    return state.exchange;
  },
  me: async () => state.profile,
  refresh: async () => {
    if (state.refreshError) throw state.refreshError;
    return state.refresh;
  },
  createSession: async (access: string, activity: Record<string, unknown>) => {
    state.creates.push({ access, activity });
    stopIfDone();
    return state.createResults.shift() ?? state.createResult;
  },
  updateSession: async (access: string, token: string, activity: Record<string, unknown>) => {
    state.updateSessions.push({ access, token, activity });
    stopIfDone();
    return state.updateSessionResults.get(access) ?? state.updateSessionResult;
  },
  deleteSession: async (access: string, token: string) => {
    state.deletes.push({ access, token });
    stopIfDone();
    if (state.deleteError) throw state.deleteError;
    return state.deleteResult;
  },
  revoke: async (token: string) => {
    state.revoked.push(token);
    if (state.revokeError) throw state.revokeError;
  },
}));
mock.module("./repo", () => ({
  findLink: async () => state.link,
  findLinkStatus: async () => state.link,
  playingLinks: async () => state.playing,
  playingLink: async (userId: number) => state.playing.filter(({ link }) => link.userId === userId).slice(0, 1),
  updateLink: async (userId: number, patch: Record<string, unknown>) => {
    state.updates.push({ userId, patch });
    stopIfDone();
    return state.updateResult && state.link ? { ...state.link, ...patch } : null;
  },
  saveLink: async (row: Record<string, unknown>, requireSameDiscord = false) => {
    if (state.saveError) throw state.saveError;
    state.saves.push(row);
    if (requireSameDiscord && (row.discordId !== state.discordId || state.link?.discordId !== row.discordId))
      return false;
    return true;
  },
  dropLink: async (userId: number) => {
    state.drops.push(userId);
  },
}));

const intervals: { every: number; fn: () => void }[] = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = ((fn: () => void, every = 0) => {
  intervals.push({ fn, every });
  return realSetInterval(fn, every);
}) as typeof setInterval;

const service = await import("./service");

const linkRow = (overrides: Record<string, unknown> = {}) => ({
  userId: 7,
  discordId: "discord-7",
  name: "edi",
  accessToken: "sealed:access",
  refreshToken: "sealed:refresh",
  expiresAt: T + 7200,
  on: true,
  image: "album",
  details: "trackArtist",
  layout: "stacked",
  branding: true,
  activityType: "listening",
  customStatus: "",
  broken: false,
  createdAt: T - 100,
  ...overrides,
});

const playing = (overrides: Record<string, unknown> = {}) => ({
  trackId: 42,
  title: "Song",
  duration: 180,
  artist: "Artist",
  album: "Album",
  image: "cover",
  startedAt: T - 30,
  ...overrides,
});

const row = (userId: number, overrides: Record<string, unknown> = {}, track = playing()) => ({
  link: linkRow({ userId, ...overrides }),
  playing: track,
});

const waitFor = async (condition: () => boolean, tries = 200) => {
  for (let i = 0; i < tries; i++) {
    if (condition()) return;
    await Promise.resolve();
    await Bun.sleep(1);
  }
  throw new Error("condition was not reached");
};

const finishHold = async () => {
  const g = globalThis as { __spinPresenceStop?: () => void; __spinPresenceHold?: Promise<void> };
  g.__spinPresenceStop?.();
  await g.__spinPresenceHold;
};

beforeEach(() => {
  state.kv = new Map();
  state.takes = new Map();
  state.sets = [];
  state.published = [];
  state.exclusive = [];
  state.done = null;
  state.link = null;
  state.playing = [];
  state.updateResult = true;
  state.updates = [];
  intervals.length = 0;
  state.saves = [];
  state.drops = [];
  state.discordId = null;
  state.exchange = { access: "access", refresh: "refresh", expiresIn: 3600 };
  state.profile = { id: "discord-7", username: "edi", globalName: "Edi" };
  state.refresh = { access: "new-access", refresh: "new-refresh", expiresIn: 7200 };
  state.assets = [{ id: "asset-id", name: "sonosphere" }];
  state.creates = [];
  state.updateSessions = [];
  state.deletes = [];
  state.revoked = [];
  state.createResult = ok({ token: "new-token" });
  state.createResults = [];
  state.updateSessionResult = ok({ token: "rotated-token" });
  state.deleteResult = ok(null);
  state.deleteError = null;
  state.refreshError = null;
  state.exchangeError = null;
  state.saveError = null;
  state.revokeError = null;
  state.updateSessionResults = new Map();
  state.sentry = [];
  delete process.env.DISCORD_CLIENT_SECRET;
});

afterEach(async () => {
  const g = globalThis as {
    __spinPresence?: ReturnType<typeof setInterval>;
    __spinPresenceStop?: () => void;
    __spinPresenceHold?: Promise<void>;
  };
  clearInterval(g.__spinPresence);
  g.__spinPresenceStop?.();
  await g.__spinPresenceHold?.catch(() => {});
});

test("presence registers its pub/sub and listening hooks", () => {
  expect(state.subscribers.map(({ channel }) => channel)).toContain("presence");
  expect(state.listening).toHaveLength(1);
});

test("enabled needs both a client id and a client secret", () => {
  expect(service.enabled()).toBe(false);
  process.env.DISCORD_CLIENT_SECRET = "secret";
  expect(service.enabled()).toBe(true);
});

test("linkedDiscord reports whether the listener has connected Discord", async () => {
  expect(await service.linkedDiscord(7)).toBe(false);

  state.discordId = "discord-7";
  expect(await service.linkedDiscord(7)).toBe(true);
});

test("connectUrl stores one state token and builds the Discord authorization URL", async () => {
  const url = new URL(await service.connectUrl(7));

  expect(state.sets).toEqual([{ key: "presence-state:state-id", value: { userId: 7 }, ttl: 600_000 }]);
  expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
  expect(url.searchParams.get("client_id")).toBe("client-id");
  expect(url.searchParams.get("redirect_uri")).toBe(`${SITE}/api/discord/presence/callback`);
  expect(url.searchParams.get("response_type")).toBe("code");
  expect(url.searchParams.get("scope")).toBe("identify sdk.social_layer_presence");
  expect(url.searchParams.get("state")).toBe("state-id");
});

test("finishConnect rejects an unknown or stolen state", async () => {
  expect(await service.finishConnect(7, new URLSearchParams({ state: "missing", code: "code" }))).toBe("expired");

  state.takes.set("presence-state:state-id", [{ userId: 8 }]);
  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("expired");
  expect(state.saves).toEqual([]);
});

test("finishConnect reports a denied authorization", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", error: "access_denied" }))).toBe(
    "denied"
  );

  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id" }))).toBe("denied");
  expect(state.saves).toEqual([]);
});

test("finishConnect refuses a Discord account that does not match the connection", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  state.discordId = "someone-else";

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("mismatch");
  expect(state.saves).toEqual([]);
});

test("finishConnect stores sealed tokens after a successful authorization", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  state.discordId = "discord-7";

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("connected");

  expect(state.saves).toEqual([
    {
      userId: 7,
      discordId: "discord-7",
      name: "Edi",
      accessToken: "sealed:access",
      refreshToken: "sealed:refresh",
      expiresAt: T + 3600,
      on: true,
      broken: false,
      createdAt: T,
    },
  ]);
  expect(state.published).toEqual([{ channel: "presence", message: JSON.stringify({ userId: 7 }) }]);
});

test("finishConnect falls back to the Discord username", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  state.discordId = "discord-7";
  state.profile = { id: "discord-7", username: "edi", globalName: "" };

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("connected");
  expect(state.saves[0]!.name).toBe("edi");
});

test("finishConnect reports a failed exchange and captures it", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  state.exchangeError = new Error("token endpoint offline");

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("failed");
  expect(state.saves).toEqual([]);
  expect(state.sentry).toHaveLength(1);
});

test("finishConnect reports a save failure and captures it", async () => {
  state.takes.set("presence-state:state-id", [{ userId: 7 }]);
  state.discordId = "discord-7";
  state.saveError = new Error("write failed");

  expect(await service.finishConnect(7, new URLSearchParams({ state: "state-id", code: "code" }))).toBe("failed");
  expect(state.sentry).toHaveLength(1);
});

test("status is disabled without the client secret", async () => {
  expect(await service.status(7)).toEqual({ enabled: false });
});

test("status explains an unlinked and a linked account", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";

  expect(await service.status(7)).toEqual({ enabled: true, linked: false, link: null });

  state.discordId = "discord-7";
  state.link = linkRow({ image: "logo" });
  expect(await service.status(7)).toEqual({
    enabled: true,
    linked: true,
    link: {
      name: "edi",
      on: true,
      broken: false,
      since: T - 100,
      image: "logo",
      details: "trackArtist",
      layout: "stacked",
      branding: true,
      activityType: "listening",
      customStatus: "",
    },
  });

  state.link = linkRow({ image: "album" });
  const status = await service.status(7);
  expect(status.enabled).toBe(true);
  if (status.enabled) expect(status.link?.image).toBe("album");
});

test("updateSettings refuses a listener without a presence grant", async () => {
  state.updateResult = false;

  await expect(service.updateSettings(7, { on: false })).rejects.toThrow("bad:isntConnected");
  expect(state.published).toEqual([]);
});

test("updateSettings stores the patch and notifies the other processes", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.link = linkRow();

  const status = await service.updateSettings(7, { on: false, image: "logo" });

  expect(state.updates).toEqual([{ userId: 7, patch: { on: false, image: "logo" } }]);
  expect(state.published).toEqual([{ channel: "presence", message: JSON.stringify({ userId: 7 }) }]);
  expect(status).toMatchObject({ enabled: true, linked: true });
});

test("disconnect clears the grant and revokes both tokens", async () => {
  state.link = linkRow();
  state.takes.set("presence-session:7", [
    { token: "session", trackId: 42, startedAt: T, endAt: T + 60, activityHash: "h" },
  ]);

  await service.disconnect(7);

  expect(state.drops).toEqual([7]);
  expect(state.deletes).toEqual([{ access: "access", token: "session" }]);
  expect(state.revoked).toEqual(["access", "refresh"]);
  expect(state.published).toEqual([{ channel: "presence", message: JSON.stringify({ userId: 7 }) }]);
});

test("disconnect works without a stored grant or session", async () => {
  await service.disconnect(7);

  expect(state.drops).toEqual([7]);
  expect(state.deletes).toEqual([]);
  expect(state.revoked).toEqual([]);
});

test("disconnect skips the session call for a broken grant but still revokes it", async () => {
  state.link = linkRow({ broken: true });
  state.takes.set("presence-session:7", [{ token: "session" }]);

  await service.disconnect(7);

  expect(state.deletes).toEqual([]);
  expect(state.revoked).toEqual(["access", "refresh"]);
});

test("disconnect refreshes an expired access token before deleting the session", async () => {
  state.link = linkRow({ expiresAt: T });
  state.takes.set("presence-session:7", [{ token: "session" }]);

  await service.disconnect(7);

  expect(state.refresh).toEqual({ access: "new-access", refresh: "new-refresh", expiresIn: 7200 });
  expect(state.updates).toEqual([
    { userId: 7, patch: { accessToken: "sealed:new-access", refreshToken: "sealed:new-refresh", expiresAt: T + 7200 } },
  ]);
  expect(state.deletes).toEqual([{ access: "new-access", token: "session" }]);
  expect(state.revoked).toEqual(["new-access", "new-refresh"]);
});

test("disconnect only revokes the tokens it can unseal", async () => {
  state.link = linkRow({ accessToken: "tampered", refreshToken: "tampered" });
  state.takes.set("presence-session:7", [{ token: "session" }]);

  await service.disconnect(7);

  expect(state.deletes).toEqual([]);
  expect(state.revoked).toEqual([]);
});

test("disconnect ignores a rejected session deletion and rejected revocations", async () => {
  state.link = linkRow();
  state.deleteError = new Error("Discord unavailable");
  state.revokeError = new Error("Discord unavailable");
  state.takes.set("presence-session:7", [{ token: "session" }]);

  await expect(service.disconnect(7)).resolves.toBeUndefined();
  expect(state.revoked).toEqual(["access", "refresh"]);
});

test("disconnect survives a revoked refresh token", async () => {
  state.link = linkRow({ expiresAt: T });
  state.refreshError = new Revoked("revoked");
  state.takes.set("presence-session:7", [{ token: "session" }]);

  await expect(service.disconnect(7)).resolves.toBeUndefined();
  expect(state.updates).toEqual([]);
  expect(state.revoked).toEqual(["access", "refresh"]);
});

test("startPresence does nothing while Discord presence is disabled", () => {
  service.startPresence();

  expect(state.exclusive).toEqual([]);
});

test("startPresence creates a session for a new now-playing track", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.playing = [row(101)];
  state.done = () => state.creates.length >= 1;

  service.startPresence();

  await waitFor(() => state.creates.length >= 1);
  await waitFor(() => state.sets.length >= 1);
  await finishHold();

  expect(state.exclusive).toEqual([{ name: "presence-sync:101", ttl: 30_000 }]);
  expect(state.creates).toHaveLength(1);
  const activity = state.creates[0]!.activity;
  expect(activity).toMatchObject({
    type: 2,
    name: "Sonosphere",
    application_id: "client-id",
    platform: "desktop",
    details: "Song",
    state: "Artist",
    timestamps: {
      start: String((T - 30) * 1000),
      end: String((T - 30 + 180) * 1000),
    },
    assets: {
      large_image: `${SITE}/api/image/cover`,
      large_text: "Album",
      small_image: "asset-id",
      small_text: "Sonosphere",
    },
    buttons: [{ label: "Sonosphere", url: `${SITE}/music/Artist/_/Song` }],
  });
  expect(state.sets).toEqual([
    {
      key: "presence-session:101",
      value: {
        trackId: 42,
        startedAt: T - 30,
        endAt: T + 150,
        activityHash: expect.stringContaining("hash:"),
        refreshedAt: T,
        token: "new-token",
      },
      ttl: 1_200_000,
    },
  ]);
});

test("startPresence follows the listener's details, layout, image and branding choices", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  const long = "x".repeat(600);
  state.playing = [
    row(201, { details: "track", image: "album", branding: true }, playing({ trackId: 2, title: "Other" })),
    row(
      202,
      { details: "trackArtist", layout: "inline", image: "logo", branding: false },
      playing({ trackId: 3, title: "Inlined", artist: "Long Artist Name" })
    ),
    row(
      203,
      { details: "trackArtist", layout: "stacked", image: "album", branding: true },
      playing({ trackId: 4, title: "No Cover", artist: "Someone", image: null })
    ),
    row(
      204,
      { details: "track", image: "album", branding: true },
      playing({ trackId: 5, title: long, artist: "Artist" })
    ),
    row(
      205,
      { details: "artist", branding: false },
      playing({ trackId: 6, title: "Silent", artist: "Artist", duration: 0 })
    ),
  ];
  state.done = () => state.creates.length >= 5;

  service.startPresence();
  await waitFor(() => state.creates.length >= 5);
  await finishHold();

  const activities = state.creates.map(({ activity }) => activity);
  const find = (predicate: (activity: Record<string, unknown>) => boolean) => activities.find(predicate)!;

  const trackOnly = find((activity) => activity.details === "Other");
  expect(trackOnly).toMatchObject({
    details: "Other",
    assets: {
      large_image: `${SITE}/api/image/cover`,
      small_image: "asset-id",
    },
    buttons: [{ label: "Sonosphere", url: `${SITE}/music/Artist/_/Other` }],
  });
  expect(trackOnly.state).toBeUndefined();
  expect(find((activity) => String(activity.details).startsWith("Inlined"))!.details).toBe(
    "Inlined · Long Artist Name"
  );
  expect(find((activity) => String(activity.details).startsWith("Inlined"))!.assets).toEqual({
    large_image: "asset-id",
    large_text: "Sonosphere",
  });
  expect(find((activity) => activity.details === "No Cover")).toMatchObject({
    details: "No Cover",
    state: "Someone",
    assets: { large_image: "asset-id", large_text: "Sonosphere" },
  });
  const artistWithButtons = find(
    (activity) => (activity.buttons as { url?: string }[] | undefined)?.[0]?.url === `${SITE}/api/short/t/5`
  );
  expect(artistWithButtons).toMatchObject({
    buttons: [{ label: "Sonosphere", url: `${SITE}/api/short/t/5` }],
  });
  expect(
    find(
      (activity) => activity.timestamps !== undefined && (activity.timestamps as { end?: string }).end === undefined
    )!.timestamps
  ).toEqual({
    start: String((T - 30) * 1000),
    end: undefined,
  });
});

test("startPresence follows the chosen activity type and custom status", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.playing = [
    row(701, { activityType: "playing" }, playing({ trackId: 71 })),
    row(702, { activityType: "watching" }, playing({ trackId: 72 })),
    row(703, { activityType: "scrobbling" }, playing({ trackId: 73 })),
    row(704, { activityType: "custom", customStatus: "vibing" }, playing({ trackId: 74 })),
    row(705, { activityType: "custom", customStatus: "" }, playing({ trackId: 75 })),
  ];
  state.done = () => state.creates.length >= 5;

  service.startPresence();
  await waitFor(() => state.creates.length >= 5);
  await finishHold();

  const activities = state.creates.map(({ activity }) => activity);
  const playingActivity = activities.find((activity) => activity.type === 0)!;
  expect(playingActivity).toMatchObject({ name: "Sonosphere", details: "Song", state: "Artist" });
  const watchingActivity = activities.find((activity) => activity.type === 3)!;
  expect(watchingActivity).toMatchObject({ name: "Sonosphere", details: "Song", state: "Artist" });
  const scrobblingActivity = activities.find((activity) => activity.state === "Scrobbling to Sonosphere")!;
  expect(scrobblingActivity).toMatchObject({ type: 4, name: "Custom Status", details: "Song" });
  expect(scrobblingActivity.assets).toMatchObject({ large_image: `${SITE}/api/image/cover` });
  const customActivity = activities.find((activity) => activity.state === "vibing")!;
  expect(customActivity).toMatchObject({ type: 4, name: "Custom Status", details: "Song" });
  expect(customActivity.assets).toMatchObject({ large_image: `${SITE}/api/image/cover`, small_image: "asset-id" });
  expect(customActivity.timestamps).toMatchObject({ start: String((T - 30) * 1000) });
  const fallbackActivity = activities.find((activity) => activity.type === 4 && activity.state === "Sonosphere")!;
  expect(fallbackActivity).toBeDefined();
});

test("startPresence refreshes an existing session, marks broken grants and drops expired playback", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.kv.set("presence-session:301", {
    token: "old-token",
    trackId: 31,
    startedAt: T - 30,
    endAt: T + 150,
    activityHash: "stale",
  });
  state.kv.set("presence-session:302", {
    token: "old-token",
    trackId: 32,
    startedAt: T - 30,
    endAt: T + 150,
    activityHash: "stale",
  });
  state.kv.set("presence-session:303", {
    token: "expired-token",
    trackId: 33,
    startedAt: T - 500,
    endAt: T - 400,
    activityHash: "h",
  });
  state.playing = [
    row(301, { details: "track", accessToken: "sealed:access-301" }, playing({ trackId: 31, startedAt: T - 30 })),
    row(
      302,
      { details: "track", accessToken: "sealed:access-302" },
      playing({ trackId: 32, startedAt: T - 30, title: "Changed" })
    ),
    row(
      303,
      { details: "track", accessToken: "sealed:access-303" },
      playing({ trackId: 33, startedAt: T - 500, duration: 100 })
    ),
    row(304, { details: "track", accessToken: "sealed:access-304" }, playing({ trackId: 34, startedAt: T - 30 })),
  ];
  state.updateSessionResults.set("access-301", ok({ token: "rotated-token" }));
  state.updateSessionResults.set("access-302", fail("unauthorized"));
  state.createResult = fail("unauthorized");
  state.done = () =>
    state.updateSessions.length >= 2 &&
    state.deletes.length >= 1 &&
    state.creates.length >= 1 &&
    state.updates.length >= 2;

  service.startPresence();
  await waitFor(
    () =>
      state.updateSessions.length >= 2 &&
      state.deletes.length >= 1 &&
      state.creates.length >= 1 &&
      state.updates.length >= 2
  );
  await finishHold();

  expect(state.updateSessions).toHaveLength(2);
  expect(state.creates).toHaveLength(1);
  expect(state.deletes).toEqual([{ access: "access-303", token: "expired-token" }]);
  expect(state.updates).toHaveLength(2);
  expect(state.updates).toEqual(
    expect.arrayContaining([
      { userId: 302, patch: { broken: true } },
      { userId: 304, patch: { broken: true } },
    ])
  );
});

test("startPresence retries a rate-limited sync at the cooldown deadline", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.playing = [row(501)];
  state.createResults = [fail("rate_limited", { retryAfter: 1 }), ok({ token: "new-token" })];
  state.done = () => state.creates.length >= 2 && state.sets.length >= 1;

  service.startPresence();
  await waitFor(() => state.creates.length >= 1);
  await waitFor(() => state.creates.length >= 2, 3000);
  await waitFor(() => state.sets.length >= 1);
  await finishHold();

  expect(state.creates).toHaveLength(2);
  expect(state.sets).toContainEqual(expect.objectContaining({ key: "presence-session:501" }));
});

test("startPresence skips a recent keep-alive and refreshes a stale one", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.playing = [row(601)];

  service.startPresence();
  await waitFor(() => state.sets.length >= 1);
  const heartbeat = intervals.find(({ every }) => every === 15 * 60_000)!.fn;

  heartbeat();
  await Bun.sleep(25);
  expect(state.updateSessions).toHaveLength(0);

  state.kv.set("presence-session:601", {
    ...(state.kv.get("presence-session:601") as object),
    refreshedAt: T - 300,
  });
  heartbeat();
  await waitFor(() => state.updateSessions.length >= 1);
  await finishHold();

  expect(state.creates).toHaveLength(1);
  expect(state.updateSessions).toHaveLength(1);
});

test("startPresence stores the rotated token after an update", async () => {
  process.env.DISCORD_CLIENT_SECRET = "secret";
  state.kv.set("presence-session:401", {
    token: "old-token",
    trackId: 41,
    startedAt: T - 30,
    endAt: T + 150,
    activityHash: "stale",
  });
  state.playing = [row(401, { details: "track" }, playing({ trackId: 41, startedAt: T - 30 }))];
  state.done = () => state.updateSessions.length >= 1 && state.sets.length >= 1;

  service.startPresence();
  await waitFor(() => state.sets.length >= 1);
  await finishHold();

  expect(state.sets).toContainEqual({
    key: "presence-session:401",
    value: expect.objectContaining({ token: "rotated-token", trackId: 41 }),
    ttl: 1_200_000,
  });
  expect(state.creates).toEqual([]);
});
