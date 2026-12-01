import { beforeEach, expect, mock, test } from "bun:test";
import type { Body, Viewer } from "../http";
import type { EventSummary } from "../../shared/events";

const creator = {
  id: 7,
  username: "creator",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const summary: EventSummary & { description: string; url: string } = {
  id: 12,
  title: "Show",
  venue: "Venue",
  city: "Berlin",
  country: "Germany",
  startsAt: 1_782_930_600,
  timezone: "Europe/Berlin",
  timeKnown: true,
  description: "Description",
  url: "https://example.test",
  creator: "creator",
  source: "user",
  going: 1,
  interested: 0,
  status: null,
  artists: [],
};

const state = {
  created: [] as unknown[],
  updated: [] as unknown[],
  updatedResult: true,
  listed: [] as EventSummary[],
  listCalls: [] as unknown[],
  attendees: new Map([
    ["going", []],
    ["interested", []],
  ]) as Map<string, unknown[]>,
  attendeeCalls: [] as string[],
  shouts: 0,
};

mock.module("../db/client", () => ({
  db: { execute: async () => [] },
  transact: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}),
}));
mock.module("../http", () => ({
  HttpError: class HttpError extends Error {
    constructor(
      public status: number,
      public key: string,
      public params?: Record<string, unknown>
    ) {
      super(`${status}:${key}`);
    }
  },
  bad: (key: string, params?: Record<string, unknown>) => {
    throw Object.assign(new Error(`400:${key}`), { status: 400, key, params });
  },
  missing: (key: string) => {
    throw Object.assign(new Error(`404:${key}`), { status: 404, key });
  },
}));
mock.module("../shouts/repo", () => ({
  shoutCount: async () => state.shouts,
}));
mock.module("./repo", () => ({
  eventDetails: async () => ({ description: summary.description, url: summary.url }),
  createEvent: async (event: unknown, artists: string[], creatorId: number) => {
    state.created = [event, artists, creatorId];
    return 12;
  },
  updateEvent: async (id: number, event: unknown, artists: string[], editorId: number) => {
    state.updated = [id, event, artists, editorId];
    return state.updatedResult;
  },
  listEvents: async (filter: unknown, viewerId: unknown, order: string, limit: number) => {
    state.listCalls = [filter, viewerId, order, limit];
    return state.listed;
  },
  attendees: async (eventId: number, status: string) => {
    state.attendeeCalls.push(`${eventId}:${status}`);
    return state.attendees.get(status) ?? [];
  },
}));

const service = await import("./service");

const body = (overrides: Record<string, unknown> = {}): Body => ({
  title: "Show",
  venue: "Venue",
  city: "Berlin",
  country: "Germany",
  timezone: "Europe/Berlin",
  when: "2026-07-01T20:30",
  artists: ["Headliner", "Support"],
  url: "https://example.test/event",
  description: "  A show  ",
  ...overrides,
});

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error as { status?: number; key?: string; params?: Record<string, unknown> };
  }
  throw new Error("Expected the call to fail");
};

beforeEach(() => {
  state.created = [];
  state.updated = [];
  state.updatedResult = true;
  state.listed = [];
  state.listCalls = [];
  state.attendees = new Map([
    ["going", []],
    ["interested", []],
  ]);
  state.attendeeCalls = [];
  state.shouts = 0;
});

test("addEvent parses the form and creates the event with the creator attending", async () => {
  expect(await service.addEvent(body(), creator)).toBe(12);

  expect(state.created).toEqual([
    {
      title: "Show",
      venue: "Venue",
      city: "Berlin",
      country: "Germany",
      startsAt: 1_782_930_600,
      timezone: "Europe/Berlin",
      description: "A show",
      url: "https://example.test/event",
    },
    ["Headliner", "Support"],
    7,
  ]);
});

test("a blank title becomes the headliner at the venue", async () => {
  await service.addEvent(body({ title: "   " }), creator);

  expect((state.created[0] as { title: string }).title).toBe("Headliner at Venue");
});

test("artists can arrive as a comma-separated string, trimmed and capped at twenty", async () => {
  const names = Array.from({ length: 25 }, (_, i) => ` Act ${i} `);

  await service.addEvent(body({ artists: names.join(",") }), creator);

  const artists = state.created[1] as string[];
  expect(artists).toHaveLength(20);
  expect(artists[0]).toBe("Act 0");
  expect(artists[19]).toBe("Act 19");
});

test("artists are dropped when blank and the first real act becomes the title", async () => {
  await service.addEvent(body({ title: "", artists: ["", "  ", "Real Act"] }), creator);

  expect(state.created[1]).toEqual(["Real Act"]);
  expect((state.created[0] as { title: string }).title).toBe("Real Act at Venue");
});

test("the description is trimmed and capped at 3000 characters", async () => {
  await service.addEvent(body({ description: `  ${"x".repeat(3500)}  ` }), creator);

  expect((state.created[0] as { description: string }).description).toHaveLength(3000);
});

test("an empty URL is allowed", async () => {
  await service.addEvent(body({ url: "" }), creator);

  expect((state.created[0] as { url: string }).url).toBe("");
});

test("a missing venue, city or date is refused", async () => {
  for (const overrides of [{ venue: "" }, { city: "" }, { when: "" }, { when: "2026-07-01" }]) {
    const error = await failure(service.addEvent(body(overrides), creator));

    expect(error.status).toBe(400);
    expect(error.key).toBe("venueCityDateRequired");
  }
  expect(state.created).toEqual([]);
});

test("an extra date separator or an impossible date is refused", async () => {
  for (const when of ["2026-07-01T20:30T00", "2026-02-31T20:30", "2026-07-01T25:00"]) {
    const error = await failure(service.addEvent(body({ when }), creator));

    expect(error.status).toBe(400);
    expect(error.key).toBe("venueCityDateRequired");
  }
});

test("an unknown timezone is refused", async () => {
  const error = await failure(service.addEvent(body({ timezone: "Mars/Olympus" }), creator));

  expect(error.status).toBe(400);
  expect(error.key).toBe("pickEventTimezone");
});

test("a country outside the list is refused", async () => {
  const error = await failure(service.addEvent(body({ country: "Atlantis" }), creator));

  expect(error.status).toBe(400);
  expect(error.key).toBe("pickCountryFromList");
});

test("a blank country is allowed", async () => {
  await service.addEvent(body({ country: "  " }), creator);

  expect((state.created[0] as { country: string }).country).toBe("");
});

test("an event needs at least one artist", async () => {
  const error = await failure(service.addEvent(body({ artists: [] }), creator));

  expect(error.status).toBe(400);
  expect(error.key).toBe("addLeastOneArtistLine");
});

test("a link must start with http or https", async () => {
  const error = await failure(service.addEvent(body({ url: "example.test/event" }), creator));

  expect(error.status).toBe(400);
  expect(error.key).toBe("linkMustStartHttpHttps");
});

test("editEvent applies the same parsing and reports whether it was allowed", async () => {
  expect(await service.editEvent(12, body({ title: "Changed" }), creator)).toBe(true);

  const [id, event, artists, editorId] = state.updated as [number, { title: string }, string[], number];
  expect(id).toBe(12);
  expect(event.title).toBe("Changed");
  expect(artists).toEqual(["Headliner", "Support"]);
  expect(editorId).toBe(7);

  state.updatedResult = false;
  expect(await service.editEvent(12, body(), creator)).toBe(false);
});

test("eventPage reports a missing event", async () => {
  const error = await failure(service.eventPage(12, creator));

  expect(error.status).toBe(404);
  expect(error.key).toBe("eventNotFound");
  expect(state.listCalls).toEqual([{ id: 12 }, 7, "asc", 1]);
});

test("eventPage adds attendance, the creator flag and the discussion count", async () => {
  const going = [{ id: 8 }];
  const interested = [{ id: 9 }];
  state.listed = [summary];
  state.attendees.set("going", going);
  state.attendees.set("interested", interested);
  state.shouts = 3;

  expect(await service.eventPage(12, creator)).toEqual({
    ...summary,
    attendees: { going, interested },
    mine: true,
    shoutCount: 3,
  } as never);
  expect(state.attendeeCalls).toEqual(["12:going", "12:interested"]);
});

test("eventPage is anonymous-safe and marks somebody else's event as not mine", async () => {
  state.listed = [{ ...summary, creator: "someone" }];

  const page = await service.eventPage(12, null);

  expect(page.mine).toBe(false);
  expect(state.listCalls[1]).toBeUndefined();
});
