import { afterAll, afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

process.env.TICKETMASTER_KEY = "tm-key";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  kv: new Map<string, unknown>(),
  sets: [] as { key: string; value: unknown; ttl: number }[],
  exclusives: [] as string[],
  mbdbOn: true,
  mbEvents: [] as unknown[],
  mbCalls: [] as { from: string; to: string; only?: string[] }[],
  mbError: null as Error | null,
  cancelled: [] as unknown[][],
  noticeRows: [] as { id: number; userId: number }[],
  known: [] as string[],
  nextArtist: null as unknown[][] | null,
  theirs: [] as unknown[][],
  sharedCounts: [] as unknown[][],
  fetches: [] as string[],
  responses: [] as (Response | Error)[],
  wants: [] as { kind: string; ids: unknown[] }[],
  sentry: [] as unknown[],
  jobs: [] as Promise<unknown>[],
  onProbation: false,
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.trim().toLowerCase();
  if (query.startsWith('insert into "notifications"')) return { rows: state.noticeRows };
  if (query.startsWith('select "id", "title" from "events"') && query.endsWith("for update")) {
    return { rows: state.cancelled.splice(0) };
  }
  if (query.startsWith("delete")) return { rows: [] };
  if (query.startsWith('select "mbid" from "artists"')) return { rows: state.known.map((mbid) => [mbid]) };
  if (query.includes('select "artists"."id", "artists"."name" from "user_artists"'))
    return { rows: state.nextArtist ?? [] };
  if (query.includes("inner join") && query.includes('"source_id"')) return { rows: state.theirs };
  if (query.includes('select "event_id"') && query.includes("count(*)")) return { rows: state.sharedCounts };
  return { rows: [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(db),
}));
mock.module("../kv", () => ({
  exclusive: async (name: string, _ttl: number, job: () => Promise<unknown>) => {
    state.exclusives.push(name);
    const running = job();
    state.jobs.push(running);
    return running;
  },
  getJson: async (key: string) => state.kv.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.kv.set(key, value);
    state.sets.push({ key, value, ttl });
  },
}));
mock.module("../metadata/mbdb", () => ({
  get mbdbOn() {
    return state.mbdbOn;
  },
  events: async (from: string, to: string, only?: string[]) => {
    state.mbCalls.push({ from, to, only });
    if (state.mbError) throw state.mbError;
    return state.mbEvents;
  },
}));
mock.module("../metadata/wanted", () => ({
  want: (kind: string, ids: unknown[]) => {
    state.wants.push({ kind, ids });
  },
}));
mock.module("../catalog/artist-mbid", () => ({
  artistIdByMbid: async () => undefined,
  updateArtistMbid: async () => false,
}));
mock.module("../catalog/repo", () => ({
  getOrCreateArtistTx: async () => 1,
}));
const publishNotice = mock(() => {});
mock.module("../notifications/repo", () => ({ publishNotice }));
mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => {
    state.sentry.push(error);
  },
}));

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request) => {
  const address = input instanceof Request ? input.url : String(input);
  state.fetches.push(address);
  const next = state.responses.shift();
  if (!next) throw new Error(`Unexpected fetch: ${address}`);
  if (next instanceof Error) throw next;
  return next;
}) as typeof fetch;

const { startEventSync } = await import("./sync");

const g = globalThis as { __spinEvents?: ReturnType<typeof setInterval>[] };

const flush = async (count = 30) => {
  for (let i = 0; i < count; i++) await Promise.resolve();
};

const tick = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await Promise.allSettled(state.jobs.splice(0));
  await flush();
};

const tmResponses = (pages: unknown[] = [], totalPages = 1) => ({
  page: { totalPages },
  _embedded: pages.length ? { events: pages } : undefined,
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllTimers();
  jest.setSystemTime(1_700_000_000_000);
  state.queries = [];
  state.kv.clear();
  state.sets = [];
  state.exclusives = [];
  state.mbdbOn = true;
  state.mbEvents = [];
  state.mbCalls = [];
  state.mbError = null;
  state.cancelled = [];
  state.noticeRows = [];
  publishNotice.mockClear();
  state.known = [];
  state.nextArtist = null;
  state.theirs = [];
  state.sharedCounts = [];
  state.fetches = [];
  state.responses = [];
  state.wants = [];
  state.sentry = [];
  state.jobs = [];
  state.onProbation = false;
  g.__spinEvents = [];
});

afterEach(() => {
  jest.clearAllTimers();
  g.__spinEvents = [];
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

test("starting twice does not stack the MusicBrainz or Ticketmaster timers", async () => {
  state.responses.push(Response.json(tmResponses([], 0)));
  startEventSync();
  startEventSync();

  expect(g.__spinEvents).toHaveLength(2);
  await tick(20_000);

  expect(state.exclusives.filter((name) => name === "events-tm")).toHaveLength(1);
});

test("the daily sync is skipped when today's run is recorded", async () => {
  state.kv.set("events-mb-at", 123);
  startEventSync();

  await tick(60_000);

  expect(state.exclusives).not.toContain("events-mb");
  expect(state.mbCalls).toEqual([]);
});

test("the daily sync reads upcoming events and records the run", async () => {
  startEventSync();

  await tick(60_000);

  expect(state.exclusives).toContain("events-mb");
  expect(state.mbCalls).toHaveLength(1);
  expect(state.mbCalls[0]!.only).toBeUndefined();
  expect(state.sets.some((s) => s.key === "events-mb-at" && s.ttl === 23 * 3600_000)).toBe(true);
  expect(state.wants).toEqual([{ kind: "artist", ids: [] }]);
  const removal = state.queries.find((q) => q.sql.includes("WITH removed AS"));
  expect(removal?.sql).toContain("NOT EXISTS");
  expect(removal?.params).toEqual(["musicbrainz", 1_699_827_260, []]);
});

test("past events are only fetched for the most listened-to local artists", async () => {
  state.known = ["mbid-7"];
  startEventSync();

  await tick(60_000);

  expect(state.mbCalls).toHaveLength(2);
  expect(state.mbCalls[1]!.only).toEqual(["mbid-7"]);
  expect(state.queries.some((q) => q.sql.includes('order by "artists"."local_listeners" desc'))).toBe(true);
});

test("an explicit source cancellation notifies attendees once before deleting the event", async () => {
  state.mbEvents = [{ gid: "cancelled-id", cancelled: true, lineup: [] }];
  state.cancelled = [[12, "Cancelled show"]];
  state.noticeRows = [{ id: 15, userId: 10 }];
  startEventSync();

  await tick(60_000);
  state.kv.delete("events-mb-at");
  await tick(60_000);

  const writes = state.queries.filter(({ sql }) => /(?:insert into "notifications"|delete from "events")/.test(sql));
  expect(writes).toHaveLength(2);
  expect(JSON.parse(String(writes[0]!.params[2]))).toEqual({ eventId: 12, title: "Cancelled show", cancelled: true });
  expect(writes[1]!.params).toEqual([12]);
  expect(publishNotice).toHaveBeenCalledTimes(1);
});

test("a network failure in the daily sync is quiet", async () => {
  state.mbError = new TypeError("fetch failed");
  startEventSync();

  await tick(60_000);

  expect(state.sentry).toEqual([]);
  expect(state.sets.some((s) => s.key === "events-mb-at")).toBe(false);
});

test("a non-network failure is reported to Sentry", async () => {
  state.mbError = new Error("bad data");
  startEventSync();

  await tick(60_000);

  expect(state.sentry).toHaveLength(1);
});

test("the Ticketmaster tick skips while requests are paused", async () => {
  state.kv.set("tm-paused", 123);
  startEventSync();

  await tick(20_000);

  expect(state.fetches).toEqual([]);
});

test("the Ticketmaster tick does nothing without a most-played artist", async () => {
  startEventSync();

  await tick(20_000);

  expect(state.fetches).toEqual([]);
  expect(state.queries.some((q) => q.sql.includes('from "user_artists"'))).toBe(true);
});

test("a 401 pauses all Ticketmaster requests for six hours", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Response(null, { status: 401 }));
  startEventSync();

  await tick(20_000);

  expect(state.fetches[0]).toContain("keyword=Artist");
  expect(state.fetches[0]).toContain("apikey=tm-key");
  expect(state.sets).toContainEqual({ key: "tm-paused", value: 1_700_000_020, ttl: 6 * 3600_000 });
});

test("a 429 honours a sane retry-after and clamps it to an hour", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Response(null, { status: 429, headers: { "retry-after": "9999" } }));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({ key: "tm-paused", value: 1_700_000_020, ttl: 3600_000 });
});

test("a 429 without a usable retry-after waits a minute", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Response(null, { status: 429, headers: { "retry-after": "nope" } }));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({ key: "tm-paused", value: 1_700_000_020, ttl: 60_000 });
});

test("a server error pauses for five minutes", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Response(null, { status: 503 }));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({ key: "tm-paused", value: 1_700_000_020, ttl: 300_000 });
});

test("an unreadable reply backs off the artist instead of trusting an empty page", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Response("not json", { status: 200 }));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({
    key: "tm-failing",
    value: { 4: { until: 1_700_000_020 + 3600, n: 1 } },
    ttl: 4 * 86400_000,
  });
  expect(state.kv.has("tm-paused")).toBe(false);
});

test("a successful empty page records the artist and asks for the covers", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(Response.json(tmResponses([], 0)));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({
    key: "tm-asked",
    value: { 4: 1_700_000_020 },
    ttl: 4 * 86400_000,
  });
  expect(state.wants).toEqual([{ kind: "artist", ids: [] }]);
});

test("a successful reply clears the artist's old failure", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.kv.set("tm-failing", { 4: { until: 1, n: 3 }, 5: { until: 2, n: 1 } });
  state.responses.push(Response.json(tmResponses([], 0)));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({ key: "tm-failing", value: { 5: { until: 2, n: 1 } }, ttl: 4 * 86400_000 });
});

test("a connection failure while asking Ticketmaster pauses instead of throwing", async () => {
  state.nextArtist = [[4, "Artist"]];
  state.responses.push(new Error("boom"));
  startEventSync();

  await tick(20_000);

  expect(state.sets).toContainEqual({ key: "tm-paused", value: 1_700_000_020, ttl: 300_000 });
});
