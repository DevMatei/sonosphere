import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  visible: { ...member, id: 8, username: "visible" } as Viewer,
  visibleCalls: [] as unknown[],
  item: { id: 12 } as { id: number },
  itemCalls: [] as unknown[],
  calls: [] as string[],
  entries: [] as { name: string; args: unknown[] }[],
  events: [] as unknown[],
  total: 2,
  counts: [] as unknown[],
  places: [] as unknown[],
  addResult: 12,
  editResult: true,
  deleted: true,
  page: { id: 12 } as unknown,
  attendance: [] as unknown[],
  throttleWait: 0,
  place: null as { lat: number; lon: number; city: string; country: string } | null,
};

const format = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const record =
  (name: string) =>
  (...args: unknown[]) => {
    state.calls.push(`${name}:${args.map(format).join(":")}`);
    state.entries.push({ name, args });
  };

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => state.throttleWait,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../catalog/service", () => ({
  requireItem: async (...args: unknown[]) => {
    state.itemCalls.push(args);
    return { row: state.item };
  },
}));
mock.module("../users/service", () => ({
  requireVisibleUser: async (...args: unknown[]) => {
    state.visibleCalls.push(args);
    return state.visible;
  },
}));
mock.module("./where", () => ({
  whereFrom: (headers: Headers) => {
    record("where")(headers.get("cf-ipcountry"));
    return state.place;
  },
}));
mock.module("./repo", () => ({
  listEvents: async (...args: unknown[]) => {
    record("list")(...args);
    return state.events;
  },
  countEvents: async (...args: unknown[]) => {
    record("count")(...args);
    const next = state.counts.shift();
    return typeof next === "number" ? next : state.total;
  },
  countEventsMany: async (filters: unknown[]) => {
    record("countMany")(filters);
    return filters.map(() => {
      const next = state.counts.shift();
      return typeof next === "number" ? next : state.total;
    });
  },
  places: async (...args: unknown[]) => {
    record("places")(...args);
    return state.places;
  },
  deleteOwnEvent: async (...args: unknown[]) => {
    record("delete")(...args);
    return state.deleted;
  },
  setAttendance: async (...args: unknown[]) => {
    record("attend")(...args);
    state.attendance.push(args);
  },
}));
mock.module("./service", () => ({
  eventPage: async (...args: unknown[]) => {
    record("page")(...args);
    return state.page;
  },
  addEvent: async (...args: unknown[]) => {
    record("add")(...args);
    return state.addResult;
  },
  editEvent: async (...args: unknown[]) => {
    record("edit")(...args);
    return state.editResult;
  },
}));

const feedPath = "/api/me/event-calendar";
let feedToken: string | null = null;
let tokenCount = 0;

mock.module("../mail", () => ({ SITE_URL: "https://sonosphere.test" }));
mock.module("./calendar-repo", () => ({
  hasCalendarFeed: async () => !!feedToken,
  createCalendarFeed: async () => (feedToken = String(++tokenCount).padStart(64, "0")),
  revokeCalendarFeed: async () => {
    feedToken = null;
  },
  attendingCalendar: async (token: string) => (token === feedToken ? [] : null),
  calendarEvent: async (id: number) =>
    id === 12
      ? {
          id,
          title: "Show",
          venue: "Hall",
          city: "Berlin",
          country: "Germany",
          startsAt: 1_700_000_000,
          createdAt: 1_600_000_000,
          timeKnown: true,
          timezone: "Europe/Berlin",
          description: "",
        }
      : null,
}));

const { router } = await import("./routes");

const request = (path: string, method = "GET", body?: Record<string, unknown>) =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        "content-type": body ? "application/json" : "text/plain",
        "x-locale": "en",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );

const json = async <T>(response: Response) => (await response.json()) as T;

beforeEach(() => {
  feedToken = null;
  state.user = member;
  state.actor = member;
  state.visible = { ...member, id: 8, username: "visible" } as Viewer;
  state.visibleCalls = [];
  state.item = { id: 12 };
  state.itemCalls = [];
  state.calls = [];
  state.entries = [];
  state.events = [{ id: 12 }];
  state.total = 2;
  state.counts = [];
  state.places = [];
  state.addResult = 12;
  state.editResult = true;
  state.deleted = true;
  state.page = { id: 12 };
  state.attendance = [];
  state.throttleWait = 0;
  state.place = null;
});

test("a user's events use the visible account as the attendee", async () => {
  const response = await request("/api/user/events?name=visible");

  expect(response.status).toBe(200);
  expect(await json(response)).toEqual({ items: state.events });
  expect(state.entries[0]).toEqual({ name: "list", args: [{ attendee: 8 }, 7, "desc", 100] });
  expect(state.visibleCalls).toEqual([["visible", state.user]]);
});

test("the upcoming list keeps events for six hours and pages upward", async () => {
  const before = Math.floor(Date.now() / 1000);

  await request("/api/events");

  const after = Math.floor(Date.now() / 1000);
  const list = state.entries.find((e) => e.name === "list")!;
  const count = state.entries.find((e) => e.name === "count")!;
  const filter = list.args[0] as Record<string, unknown>;
  expect(filter.text).toBe("");
  expect(filter.from).toBeGreaterThanOrEqual(before - 6 * 3600);
  expect(filter.from).toBeLessThanOrEqual(after - 6 * 3600);
  expect(list.args).toEqual([filter, 7, "asc", 30, 0]);
  expect(count.args).toEqual([filter]);
});

test("the past list ends now and pages downward", async () => {
  const before = Math.floor(Date.now() / 1000);

  await request("/api/events?when=past");

  const after = Math.floor(Date.now() / 1000);
  const list = state.entries.find((e) => e.name === "list")!;
  const filter = list.args[0] as Record<string, unknown>;
  expect(filter.before).toBeGreaterThanOrEqual(before);
  expect(filter.before).toBeLessThanOrEqual(after);
  expect(list.args).toEqual([filter, 7, "desc", 30, 0]);
});

test("search text is normalized and mine turns into a fan filter", async () => {
  await request("/api/events?q=%20Rock%20%20Fest%20&mine=1");

  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ text: "rock fest", fanOf: 7 });
});

test("paging clamps and offsets as the shared helper does", async () => {
  const response = await request("/api/events?limit=999&page=3");

  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args.slice(1)).toEqual([7, "asc", 200, 400]);
  expect(await json<{ limit: number }>(response)).toMatchObject({ limit: 200 });
});

test("a page with no limit uses thirty and one by default", async () => {
  await request("/api/events?limit=0&page=-2");

  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args.slice(1)).toEqual([7, "asc", 30, 0]);
});

test("near prefers the city picked by hand over the connection headers", async () => {
  state.counts = [4];

  const response = await request("/api/events?when=near&country=Germany&city=Berlin");

  expect(response.status).toBe(200);
  const counts = state.entries.filter((e) => e.name === "countMany");
  expect(counts).toHaveLength(1);
  expect(counts[0]!.args[0]).toMatchObject([{ country: "Germany", city: "Berlin" }, { country: "Germany" }]);
  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ country: "Germany", city: "Berlin" });
  const body = await json<{ near: unknown; total: number }>(response);
  expect(body.near).toEqual({ city: "Berlin", country: "Germany", wide: false, manual: true });
  expect(body.total).toBe(4);
  expect(state.calls.filter((c) => c.startsWith("where:"))).toEqual([]);
});

test("a hand-picked city with no local events widens to the country", async () => {
  state.counts = [0, 2];

  const response = await request("/api/events?when=near&country=Germany&city=Berlin");

  const counts = state.entries.filter((e) => e.name === "countMany");
  expect(counts).toHaveLength(1);
  expect(counts[0]!.args[0]).toMatchObject([{ country: "Germany", city: "Berlin" }, { country: "Germany" }]);
  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ country: "Germany" });
  expect((list.args[0] as Record<string, unknown>).city).toBeUndefined();
  const body = await json<{ near: unknown; total: number }>(response);
  expect(body.near).toMatchObject({ wide: true, manual: true });
  expect(body.total).toBe(2);
});

test("a connection coordinate tries 150 km, then 400 km", async () => {
  state.place = { lat: 52.52, lon: 13.405, city: "Berlin", country: "Germany" };
  state.counts = [0, 3, 9];

  const response = await request("/api/events?when=near");

  const counts = state.entries.filter((e) => e.name === "countMany");
  expect(counts).toHaveLength(1);
  const [tries] = counts[0]!.args as [Record<string, unknown>[]];
  expect(tries[0]).toMatchObject({ near: { lat: 52.52, lon: 13.405, km: 150 } });
  expect(tries[1]).toMatchObject({ near: { lat: 52.52, lon: 13.405, km: 400 } });
  expect(tries[2]).toMatchObject({ country: "Germany" });
  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ near: { lat: 52.52, lon: 13.405, km: 400 } });
  const body = await json<{ near: unknown; total: number }>(response);
  expect(body.near).toEqual({ city: "Berlin", country: "Germany", wide: true, manual: false });
  expect(body.total).toBe(3);
});

test("no location at all yields an empty, unreachable list", async () => {
  const response = await request("/api/events?when=near");

  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ id: -1, from: expect.any(Number) });
  expect(state.entries.some((e) => e.name === "count" || e.name === "countMany")).toBe(false);
  expect(await json<{ total: number; near: unknown }>(response)).toMatchObject({ total: 0, near: null });
});

test("a country picked by hand without a city searches the whole country", async () => {
  state.counts = [0];

  const response = await request("/api/events?when=near&country=Germany");

  const list = state.entries.find((e) => e.name === "list")!;
  expect(list.args[0]).toMatchObject({ country: "Germany" });
  const counts = state.entries.filter((e) => e.name === "countMany");
  expect(counts).toHaveLength(1);
  expect(counts[0]!.args[0]).toMatchObject([{ country: "Germany" }]);
  const body = await json<{ near: unknown; total: number }>(response);
  expect(body.near).toMatchObject({ wide: false, manual: true });
  expect(body.total).toBe(0);
});

test("places needs a known field and passes a normalized query", async () => {
  expect((await request("/api/events/places?field=wrong&q=Berlin")).status).toBe(400);

  state.places = [{ name: "Berlin", count: 2 }];
  const response = await request(`/api/events/places?field=city&q=${"  Berlin  "}`);

  expect(response.status).toBe(200);
  expect(await json(response)).toEqual({ items: state.places });
  expect(state.calls).toEqual(["places:city:berlin"]);
});

test("the event page passes the id and viewer", async () => {
  const response = await request("/api/event/12");

  expect(await json(response)).toEqual(state.page);
  expect(state.entries[0]!.name).toBe("page");
  expect(state.entries[0]!.args[0]).toBe(12);
  expect(state.entries[0]!.args[1]).toMatchObject({ id: 7 });
});

test("creating an event needs a confirmed, unsuspended account", async () => {
  state.user = { ...member, emailVerifiedAt: null } as unknown as Viewer;
  expect((await request("/api/events", "POST", { title: "Show" })).status).toBe(403);

  state.user = { ...member, suspended: true } as Viewer;
  expect((await request("/api/events", "POST", { title: "Show" })).status).toBe(403);

  state.user = null;
  expect((await request("/api/events", "POST", { title: "Show" })).status).toBe(401);
  expect(state.calls).toEqual([]);
});

test("creating an event passes the body to the event service", async () => {
  const response = await request("/api/events", "POST", { title: "Show", venue: "Venue" });

  expect(response.status).toBe(200);
  expect(await json(response)).toEqual({ id: 12 });
  expect(state.entries).toHaveLength(1);
  expect(state.entries[0]!.name).toBe("add");
  expect(state.entries[0]!.args[0]).toEqual({ title: "Show", venue: "Venue" });
  expect(state.entries[0]!.args[1]).toMatchObject({ id: 7 });
});

test("the daily event allowance is reported with a retry delay", async () => {
  state.throttleWait = 120;

  const response = await request("/api/events", "POST", { title: "Show" });

  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("120");
  expect(state.calls).toEqual([]);
});

test("editing is refused when the event belongs to somebody else", async () => {
  state.editResult = false;

  const response = await request("/api/event/12", "PATCH", { title: "New" });

  expect(response.status).toBe(403);
  expect(state.entries[0]!.name).toBe("edit");
  expect(state.entries[0]!.args[0]).toBe(12);
});

test("editing an own event reports ok", async () => {
  const response = await request("/api/event/12", "PATCH", { title: "New" });

  expect(response.status).toBe(200);
  expect(await json(response)).toEqual({ ok: true });
  expect(state.entries[0]!.name).toBe("edit");
});

test("deleting is refused unless the creator owns it", async () => {
  state.deleted = false;

  expect((await request("/api/event/12", "DELETE")).status).toBe(403);
  expect(state.calls).toEqual(["delete:12:7"]);

  state.deleted = true;
  expect(await json(await request("/api/event/12", "DELETE"))).toEqual({ ok: true });
});

test("attendance accepts the two answers and withdrawal", async () => {
  expect(await json(await request("/api/event/12/attend", "POST", { status: "going" }))).toEqual({
    status: "going",
  });
  expect(await json(await request("/api/event/12/attend", "POST", { status: "interested" }))).toEqual({
    status: "interested",
  });
  expect(await json(await request("/api/event/12/attend", "POST", { status: null }))).toEqual({ status: null });

  expect(state.calls).toEqual(["attend:12:7:going", "attend:12:7:interested", "attend:12:7:null"]);
  expect(state.itemCalls).toHaveLength(3);
  expect(state.itemCalls[0]).toEqual(["event", "12", ["event"]]);
});

test("an unknown attendance answer is a 400 before the event is loaded", async () => {
  expect((await request("/api/event/12/attend", "POST", { status: "maybe" })).status).toBe(400);
  expect((await request("/api/event/12/attend", "POST", { status: 1 })).status).toBe(400);
  expect(state.itemCalls).toEqual([]);
});

test("attendance still needs a confirmed account", async () => {
  state.user = { ...member, emailVerifiedAt: null } as unknown as Viewer;

  expect((await request("/api/event/12/attend", "POST", { status: "going" })).status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("downloads a public event as an iCalendar attachment", async () => {
  state.user = state.actor = null;
  const response = await request("/api/event/12/calendar.ics");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
  expect(response.headers.get("content-disposition")).toBe('attachment; filename="event-12.ics"');
  expect(await response.text()).toContain("SUMMARY:Show\r\n");
  expect((await request("/api/event/999/calendar.ics")).status).toBe(404);
});

test("a subscription needs its current token even when signed in", async () => {
  expect((await request("/api/calendar/attending.ics")).status).toBe(404);
  const first = await json<{ url: string }>(await request(feedPath, "POST"));
  expect(await json(await request(feedPath))).toEqual({ active: true });
  state.user = state.actor = null;
  const feed = await request(first.url.replace("https://sonosphere.test", ""));
  expect(feed.status).toBe(200);
  expect(feed.headers.get("cache-control")).toBe("private, no-store");
  expect(await feed.text()).toContain("END:VCALENDAR\r\n");
  expect((await request(feedPath, "POST")).status).toBe(401);

  state.user = state.actor = member;
  const replacement = await json<{ url: string }>(await request(feedPath, "POST"));
  expect((await request(first.url.replace("https://sonosphere.test", ""))).status).toBe(404);
  expect((await request(feedPath, "DELETE")).status).toBe(200);
  expect((await request(replacement.url.replace("https://sonosphere.test", ""))).status).toBe(404);
  expect(await json(await request(feedPath))).toEqual({ active: false });
});

test("impersonation cannot manage a private subscription", async () => {
  state.user = state.visible;
  expect((await request(feedPath)).status).toBe(403);
  expect((await request(feedPath, "POST")).status).toBe(403);
  expect((await request(feedPath, "DELETE")).status).toBe(403);
});
