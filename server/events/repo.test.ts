import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { EventArtist } from "../../shared/events";

type Query = { sql: string; params: unknown[] };

const eventRow = [12, "Show", "Venue", "Berlin", "Germany", 1_700_000_000, "Europe/Berlin", true, "creator", "user"];

const state = {
  queries: [] as Query[],
  events: [] as unknown[][],
  count: 0,
  counts: [] as number[],
  attendance: [] as unknown[][],
  attendees: [] as unknown[][],
  places: [] as unknown[][],
  insertedEvent: [] as unknown[][],
  deletedEvent: [] as unknown[][],
  changedEvent: [] as unknown[][],
  notices: [] as { id: number; userId: number }[],
  lineupCalls: [] as string[][],
  lineupIds: [] as number[],
  lineups: new Map<number, EventArtist[]>(),
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.trim().toLowerCase();
  if (query.startsWith("insert into")) {
    if (query.includes('"notifications"')) return { rows: state.notices };
    if (query.includes('"events"')) return { rows: state.insertedEvent };
    return { rows: [] };
  }
  if (query.startsWith("delete")) {
    if (query.includes('"events"')) return { rows: state.deletedEvent };
    return { rows: [] };
  }
  if (query.includes('from "event_attendance"') && query.includes('inner join "users"'))
    return { rows: state.attendees };
  if (query.includes('from "event_attendance"')) return { rows: state.attendance };
  if (query.includes("union all")) return { rows: state.counts.map((c, idx) => ({ idx, c })) };
  if (query.includes('from "events"') && query.includes("group by")) return { rows: state.places };
  if (query.includes("count(*)")) return { rows: [[state.count]] };
  if (query.endsWith("for update")) return { rows: state.changedEvent };
  if (query.includes('from "events"')) return { rows: state.events };
  return { rows: [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: unknown) => Promise<T>): Promise<T> => fn(db),
}));
mock.module("./lineup", () => ({
  eventLineups: async (ids: number[]) => {
    state.lineupCalls.push(ids.map(String));
    return state.lineups;
  },
}));
const publishNotice = mock(() => {});
mock.module("../notifications/repo", () => ({ publishNotice }));
mock.module("../catalog/repo", () => ({
  getOrCreateArtistIdsTx: async (_tx: unknown, names: string[]) => {
    state.lineupCalls.push(names);
    return state.lineupIds;
  },
}));

const repo = await import("./repo");

beforeEach(() => {
  state.queries = [];
  state.events = [];
  state.count = 0;
  state.counts = [];
  state.attendance = [];
  state.attendees = [];
  state.places = [];
  state.insertedEvent = [];
  state.deletedEvent = [];
  state.changedEvent = [];
  state.notices = [];
  publishNotice.mockClear();
  state.lineupCalls = [];
  state.lineupIds = [];
  state.lineups = new Map();
});

test("listEvents adds attendance and line-up to each event", async () => {
  state.events = [eventRow];
  state.attendance = [[12, 3, 1, "going"]];
  state.lineups.set(12, [{ name: "Headliner", image: "img" }]);

  expect(await repo.listEvents({}, 7, "asc", 30, 60)).toEqual([
    {
      id: 12,
      title: "Show",
      venue: "Venue",
      city: "Berlin",
      country: "Germany",
      startsAt: 1_700_000_000,
      timezone: "Europe/Berlin",
      timeKnown: true,
      creator: "creator",
      source: "user",
      going: 3,
      interested: 1,
      status: "going",
      artists: [{ name: "Headliner", image: "img" }],
    },
  ]);

  expect(state.lineupCalls).toEqual([["12"]]);
  expect(state.queries[0]!.sql).toContain('left join "users"');
  expect(state.queries[0]!.sql).toContain('order by "events"."starts_at" asc');
  expect(state.queries[0]!.params).toEqual([30, 60]);
  expect(state.queries[1]!.params).toEqual([7, 12]);
});

test("listEvents defaults missing attendance and line-ups", async () => {
  state.events = [eventRow];

  const [event] = await repo.listEvents({ id: 12 }, undefined, "desc", 1);

  expect(event).toMatchObject({ going: 0, interested: 0, status: null, artists: [] });
  expect(state.queries[0]!.sql).toContain('order by "events"."starts_at" desc');
  expect(state.queries[0]!.params).toEqual([12, 1]);
});

test("listEvents asks for nothing when the page is empty", async () => {
  expect(await repo.listEvents({}, undefined, "asc", 10)).toEqual([]);
  expect(state.queries).toHaveLength(1);
  expect(state.lineupCalls).toEqual([]);
});

test("countEvents returns the row count or zero", async () => {
  state.count = 4;
  expect(await repo.countEvents({ city: "Berlin" })).toBe(4);

  state.count = 0;
  expect(await repo.countEvents({})).toBe(0);
  expect(state.queries[0]!.sql).toContain("count(*)");
});

test("countEventsMany counts every candidate in one query", async () => {
  state.counts = [0, 3, 9];

  const counts = await repo.countEventsMany([
    { near: { lat: 52, lon: 13, km: 150 } },
    { near: { lat: 52, lon: 13, km: 400 } },
    { country: "Germany" },
  ]);

  expect(counts).toEqual([0, 3, 9]);
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain("union all");
  expect(state.queries[0]!.sql).toContain('select $1 as idx, count(*)::int as c from "events"');
});

test("countEventsMany skips the query for no candidates", async () => {
  expect(await repo.countEventsMany([])).toEqual([]);
  expect(state.queries).toHaveLength(0);
});

test("filters by id, start bounds, country and city", async () => {
  await repo.countEvents({ id: 3, before: 500, from: 100, country: "DE", city: "Berlin" });

  const [query] = state.queries;
  expect(query!.sql).toContain('"events"."id" =');
  expect(query!.sql).toContain('"events"."starts_at" <');
  expect(query!.sql).toContain('"events"."starts_at" >=');
  expect(query!.sql).toContain('lower("events"."country") =');
  expect(query!.sql).toContain('lower("events"."city") =');
  expect(query!.params).toEqual([3, 500, 100, "de", "berlin"]);
});

test("a text search matches the city, country, venue and title", async () => {
  await repo.countEvents({ text: "rock" });

  const [query] = state.queries;
  expect(query!.sql).toContain('"events"."city" ILIKE');
  expect(query!.sql).toContain('"events"."country" ILIKE');
  expect(query!.sql).toContain('"events"."venue" ILIKE');
  expect(query!.sql).toContain('"events"."title" ILIKE');
  expect(query!.params).toEqual(["%rock%", "%rock%", "%rock%", "%rock%"]);
});

test("a text search escapes LIKE wildcards", async () => {
  await repo.countEvents({ text: "100%_off" });

  expect(state.queries[0]!.params).toEqual(["%100\\%\\_off%", "%100\\%\\_off%", "%100\\%\\_off%", "%100\\%\\_off%"]);
});

test("an attendee filter uses a subquery on the attendance table", async () => {
  await repo.countEvents({ attendee: 7 });

  const [query] = state.queries;
  expect(query!.sql).toContain('"event_attendance"."user_id" =');
  expect(query!.params).toEqual([7]);
});

test("a fan filter uses the 50 most played artists plus extras", async () => {
  await repo.countEvents({ fanOf: 7, alsoFanOf: [3, 4] });

  const [query] = state.queries;
  expect(query!.sql).toContain('"user_artists"."plays" desc');
  expect(query!.sql).toContain('"event_artists"."artist_id"');
  expect(query!.params).toEqual([7, 50, 3, 4]);
});

test("a nearby filter builds a bounding box and a great-circle limit", async () => {
  await repo.countEvents({ near: { lat: 52, lon: 13, km: 150 } });

  const [query] = state.queries;
  expect(query!.sql).toContain('"events"."lat" BETWEEN');
  expect(query!.sql).toContain('"events"."lon" BETWEEN');
  expect(query!.sql).toContain("6371 * 2 * asin");
  expect(query!.params).toEqual([
    50.648648648648646, 53.351351351351354, 10.805041560158454, 15.194958439841546, 52, 52, 13, 150,
  ]);
});

test("a nearby filter wraps the longitude box across the antimeridian", async () => {
  await repo.countEvents({ near: { lat: 0, lon: 179.9, km: 200 } });

  const [query] = state.queries;
  expect(query!.sql).toContain('"events"."lon" >=');
  expect(query!.sql).toContain(" OR ");
  expect(query!.params.slice(0, 4)).toEqual([
    -1.8018018018018018, 1.8018018018018018, 178.0981981981982, -178.29819819819818,
  ]);
});

test("a nearby filter wraps the other way past minus 180", async () => {
  await repo.countEvents({ near: { lat: 0, lon: -179.9, km: 200 } });

  const [query] = state.queries;
  expect(query!.sql).toContain('"events"."lon" >=');
  expect(query!.params[2]).toBe(178.29819819819818);
  expect(query!.params[3]).toBe(-178.0981981981982);
});

test("attendees lists the latest non-banned people for an answer", async () => {
  state.attendees = [[true, null, null, null, 8, "peer", "Peer", "DE", null]];

  const people = await repo.attendees(12, "interested");

  expect(people[0]).toMatchObject({ id: 8, username: "peer", country: "DE", cosmetics: [] });
  const [query] = state.queries;
  expect(query!.sql).toContain('"users"."banned" =');
  expect(query!.sql).toContain('order by "event_attendance"."created_at" desc');
  expect(query!.params).toEqual([12, "interested", false, 40]);
  expect(state.queries).toHaveLength(2);
});

test("createEvent inserts the event, line-up and the creator's attendance", async () => {
  state.insertedEvent = [[12]];
  state.lineupIds = [3, 4];

  expect(
    await repo.createEvent(
      {
        title: "Show",
        venue: "Venue",
        city: "Berlin",
        country: "Germany",
        startsAt: 100,
        timezone: "Europe/Berlin",
        description: "Description",
        url: "https://example.test",
      },
      ["One", "Two"],
      7
    )
  ).toBe(12);

  expect(state.lineupCalls).toEqual([["One", "Two"]]);
  expect(state.queries).toHaveLength(3);
  expect(state.queries[0]!.sql).toContain('insert into "events"');
  expect(state.queries[0]!.params.slice(0, 8)).toEqual([
    "Show",
    "Venue",
    "Berlin",
    "Germany",
    100,
    "Europe/Berlin",
    "Description",
    "https://example.test",
  ]);
  expect(state.queries[1]!.sql).toContain('insert into "event_artists"');
  expect(state.queries[1]!.params).toEqual([12, 3, 0, 12, 4, 1]);
  expect(state.queries[2]!.sql).toContain('insert into "event_attendance"');
  expect(state.queries[2]!.params.slice(0, 3)).toEqual([12, 7, "going"]);
});

test("createEvent skips the line-up insert when no artist resolved", async () => {
  state.insertedEvent = [[12]];

  await repo.createEvent(
    {
      title: "Show",
      venue: "Venue",
      city: "Berlin",
      country: "Germany",
      startsAt: 100,
      timezone: "UTC",
      description: "",
      url: "",
    },
    [],
    7
  );

  expect(state.queries.map((q) => q.sql)).not.toContain('insert into "event_artists"');
});

test("updateEvent replaces the line-up only for the creator", async () => {
  state.changedEvent = [[12, "Old title", 100, "UTC", true, "Venue", "Berlin", "Germany"]];
  state.lineupIds = [5];

  expect(
    await repo.updateEvent(
      12,
      {
        title: "New",
        venue: "Venue",
        city: "Berlin",
        country: "Germany",
        startsAt: 100,
        timezone: "UTC",
        description: "",
        url: "",
      },
      ["New act"],
      7
    )
  ).toBe(true);

  expect(state.queries.slice(1).map((q) => q.sql)).toEqual([
    'update "events" set "title" = $1, "venue" = $2, "city" = $3, "country" = $4, "starts_at" = $5, "timezone" = $6, "description" = $7, "url" = $8 where "events"."id" = $9',
    'delete from "event_artists" where "event_artists"."event_id" = $1',
    'insert into "event_artists" ("event_id", "artist_id", "position") values ($1, $2, $3) on conflict do nothing',
  ]);
  expect(state.queries[0]!.params).toEqual([12, 7]);
  expect(state.queries[1]!.params).toEqual(["New", "Venue", "Berlin", "Germany", 100, "UTC", "", "", 12]);
  expect(publishNotice).not.toHaveBeenCalled();
});

test("updateEvent stores one notice for both material changes and skips a repeated edit", async () => {
  const event = {
    title: "New show",
    venue: "New venue",
    city: "Berlin",
    country: "Germany",
    startsAt: 200,
    timezone: "UTC",
    description: "",
    url: "",
  };
  state.changedEvent = [[12, "Old show", 100, "UTC", true, "Old venue", "Berlin", "Germany"]];
  state.notices = [{ id: 15, userId: 10 }];
  expect(await repo.updateEvent(12, event, [], 7)).toBe(true);
  state.changedEvent = [[12, "New show", 200, "UTC", true, "New venue", "Berlin", "Germany"]];
  expect(await repo.updateEvent(12, event, [], 7)).toBe(true);

  const inserts = state.queries.filter((query) => query.sql.includes('insert into "notifications"'));
  expect(inserts).toHaveLength(1);
  expect(inserts[0]!.params).toContain("going");
  expect(inserts[0]!.params).toContain("interested");
  expect(JSON.parse(String(inserts[0]!.params[2]))).toEqual({
    eventId: 12,
    title: "New show",
    schedule: [
      { startsAt: 100, timezone: "UTC", timeKnown: true },
      { startsAt: 200, timezone: "UTC", timeKnown: true },
    ],
    location: [
      { venue: "Old venue", city: "Berlin", country: "Germany" },
      { venue: "New venue", city: "Berlin", country: "Germany" },
    ],
  });
  expect(publishNotice).toHaveBeenCalledTimes(1);
});

test("updateEvent leaves another creator's event alone", async () => {
  expect(
    await repo.updateEvent(
      12,
      {
        title: "New",
        venue: "Venue",
        city: "Berlin",
        country: "Germany",
        startsAt: 100,
        timezone: "UTC",
        description: "",
        url: "",
      },
      ["New act"],
      9
    )
  ).toBe(false);

  expect(state.queries).toHaveLength(1);
});

test("deleteOwnEvent removes the event and its discussion", async () => {
  state.changedEvent = [["Show"]];
  state.deletedEvent = [[12]];

  expect(await repo.deleteOwnEvent(12, 7)).toBe(true);

  expect(JSON.parse(String(state.queries[1]!.params[2]))).toEqual({ eventId: 12, title: "Show", cancelled: true });
  expect(state.queries.slice(2).map((q) => q.sql)).toEqual([
    'delete from "events" where ("events"."id" = $1 and "events"."creator_id" = $2) returning "id"',
    'delete from "shouts" where ("shouts"."target_type" = $1 and "shouts"."target_id" = $2)',
  ]);
  expect(state.queries[0]!.params).toEqual([12, 7]);
  expect(state.queries[3]!.params).toEqual(["event", 12]);
});

test("deleteOwnEvent refuses another creator's event before touching discussions", async () => {
  expect(await repo.deleteOwnEvent(12, 9)).toBe(false);
  expect(state.queries).toHaveLength(1);
});

test("setAttendance withdraws an answer by deleting it", async () => {
  await repo.setAttendance(12, 7, null);

  expect(state.queries[0]!.sql).toContain('delete from "event_attendance"');
  expect(state.queries[0]!.params).toEqual([12, 7]);
});

test("setAttendance upserts the latest answer", async () => {
  await repo.setAttendance(12, 7, "going");

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "event_attendance"');
  expect(query!.sql).toContain("on conflict");
  expect(query!.sql).toContain('do update set "status" =');
  expect(query!.params.slice(0, 3)).toEqual([12, 7, "going"]);
  expect(typeof query!.params[3]).toBe("number");
});

test("places asks nothing for a place query too short to search", async () => {
  expect(await repo.places("city", "be")).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("places returns every country without filtering", async () => {
  state.places = [
    ["Germany", 4],
    ["France", 2],
  ];

  expect(await repo.places("country", "zz")).toEqual([
    { name: "Germany", count: 4 },
    { name: "France", count: 2 },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('group by "events"."country"');
  expect(query!.params).toEqual([]);
});

test("places filters cities case-insensitively, caps the list and caches the load", async () => {
  const suburbs: [string, number, string][] = Array.from({ length: 8 }, (_, i) => [`North Berber ${i}`, 1, "Germany"]);
  state.places = [
    ["Berlin", 4, "Germany"],
    ["Bern", 3, "Switzerland"],
    ["Hamburg", 2, "Germany"],
    ["Munich", 1, "Germany"],
    ["Bonn", 1, "Germany"],
    ["Bremen", 1, "Germany"],
    ["Bergen", 1, "Norway"],
    ["Bari", 1, "Italy"],
    ["Bologna", 1, "Italy"],
    ...suburbs,
    ["ABC BCD", 1, "Germany"],
    ["Hall_İST", 1, "Türkiye"],
    ["Hall İST", 1, "Türkiye"],
  ];

  const cities = await repo.places("city", "BER");

  expect(cities).toEqual([
    { name: "Berlin", count: 4, country: "Germany" },
    { name: "Bern", count: 3, country: "Switzerland" },
    { name: "Bergen", count: 1, country: "Norway" },
    ...suburbs.slice(0, 5).map(([name, count, country]) => ({ name, count, country })),
  ]);
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('group by "events"."city", "events"."country"');

  expect(await repo.places("city", "mun")).toEqual([{ name: "Munich", count: 1, country: "Germany" }]);
  expect(await repo.places("city", "abcd")).toEqual([]);
  expect(await repo.places("city", "all_İST")).toEqual([{ name: "Hall_İST", count: 1, country: "Türkiye" }]);
  expect(await repo.places("city", "missing")).toEqual([]);
  expect(state.queries).toHaveLength(1);
});

test("places keeps same-named venues in different cities separate", async () => {
  state.places = [
    ["Arena", 5, "Berlin", "Germany"],
    ["Arena", 3, "Paris", "France"],
    ["Club", 2, "Hamburg", "Germany"],
  ];

  const arenas = [
    { name: "Arena", count: 5, city: "Berlin", country: "Germany" },
    { name: "Arena", count: 3, city: "Paris", country: "France" },
  ];
  expect(await repo.places("venue", "are")).toEqual(arenas);

  const [query] = state.queries;
  expect(query!.sql).toContain('group by "events"."venue", "events"."city", "events"."country"');

  state.places = [["Arena", 7, "Berlin", "Germany"]];
  const realNow = Date.now;
  Date.now = () => realNow() + 31 * 60_000;
  try {
    expect(await repo.places("venue", "are")).toEqual(arenas);
    await Bun.sleep(10);

    expect(state.queries).toHaveLength(2);
    expect(await repo.places("venue", "are")).toEqual([
      { name: "Arena", count: 7, city: "Berlin", country: "Germany" },
    ]);
  } finally {
    Date.now = realNow;
  }
});
