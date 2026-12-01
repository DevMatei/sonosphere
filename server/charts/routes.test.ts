import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = { id: 7, username: "ada", banned: false, suspended: false, role: "user", isAdmin: false } as Viewer;

const state = {
  user: member as Viewer | null,
  target: member as Viewer,
  requireError: null as Error | null,
  canSee: true,
  gatherResult: { status: "Ok", items: [] } as unknown,
  gatherRequests: [] as unknown[],
  rateWait: 0,
  allowed: true,
  slotBusy: 0,
  pictureFails: false,
  pictures: [] as string[],
  spawnCode: 0,
  spawnOutput: '{"drawn":[0],"jpeg":"aGk="}',
  spawnStderr: "",
  spawns: [] as { args: string[]; job: unknown }[],
  counts: { playcount: 0 },
  series: [] as unknown[],
  topArtists: { items: [] as unknown[] },
  topTracks: { items: [] as unknown[] },
  calls: [] as string[],
  leases: [] as { key: string; ttl: number }[],
  cards: new Map<string, unknown>(),
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.user }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  getJson: async (key: string) => state.cards.get(key) ?? null,
  setJson: async (key: string, value: unknown) => {
    state.cards.set(key, value);
  },
  exclusive: async (key: string, ttl: number, job: () => Promise<unknown>) => {
    state.calls.push(key);
    state.leases.push({ key, ttl });
    if (key.startsWith("chart-slot:") && state.slotBusy > 0) {
      state.slotBusy--;
      return null;
    }
    return job();
  },
  attempt: async () => state.allowed,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [state.rateWait, 0],
}));
mock.module("../time", () => ({
  clockOf: async () => 0,
  midnight: (_zone: unknown, year: number, month: number, day: number) => Math.floor(Date.UTC(year, month, day) / 1000),
  zoneFrom: () => ({ name: null, minutes: 0 }),
}));
mock.module("../images/routes", () => ({
  picture: async (id: string, small: boolean) => {
    state.pictures.push(`${id}:${small ? "small" : "full"}`);
    if (state.pictureFails || id === "missing") return null;
    return { data: new Uint8Array([1, 2, 3]), mime: "image/png", etag: "x" };
  },
}));
mock.module("../listening/repo", () => ({
  counts: async (scope: unknown) => {
    state.calls.push(`counts:${JSON.stringify(scope)}`);
    return state.counts;
  },
  series: async (scope: unknown, bucket: string) => {
    state.calls.push(`series:${bucket}:${JSON.stringify(scope)}`);
    return state.series;
  },
  topArtists: async (scope: unknown, limit: number) => {
    state.calls.push(`topArtists:${limit}:${JSON.stringify(scope)}`);
    return state.topArtists;
  },
  topTracks: async (scope: unknown, limit: number) => {
    state.calls.push(`topTracks:${limit}:${JSON.stringify(scope)}`);
    return state.topTracks;
  },
}));
mock.module("../users/service", () => ({
  requireVisibleUser: async (name: string | null, viewer: Viewer | null) => {
    state.calls.push(`user:${name}:${viewer?.id ?? "anon"}`);
    if (state.requireError) throw state.requireError;
    return state.target;
  },
  canSee: () => state.canSee,
}));
mock.module("./data", () => ({
  gather: async (req: unknown, viewer: Viewer) => {
    state.gatherRequests.push({ req, viewer });
    return state.gatherResult;
  },
}));

const realSpawn = Bun.spawn;
(Bun as unknown as { spawn: typeof Bun.spawn }).spawn = ((args: string[], options: { stdin: Uint8Array }) => {
  state.spawns.push({ args, job: JSON.parse(new TextDecoder().decode(options.stdin)) });
  return {
    stdout: new Blob([state.spawnOutput]).stream(),
    stderr: new Blob([state.spawnStderr]).stream(),
    exited: Promise.resolve(state.spawnCode),
  };
}) as unknown as typeof Bun.spawn;

const { HttpError } = await import("../http");
const { router } = await import("./routes");

afterAll(() => {
  (Bun as unknown as { spawn: typeof Bun.spawn }).spawn = realSpawn;
});

const request = (path: string, method = "GET", body?: Record<string, unknown>, accept = "application/json") =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json", accept } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );

const chart = (over: Record<string, unknown> = {}) => ({
  username: "ada",
  kind: "albums",
  period: "weekly",
  width: 2,
  height: 1,
  titles: "titles",
  ...over,
});

const item = (over: Record<string, unknown> = {}) => ({
  id: 1,
  artist: "Radio Head",
  album: "OK Computer",
  image: "cover",
  plays: 12,
  censored: false,
  nsfw: false,
  ...over,
});

beforeEach(() => {
  state.cards.clear();
  state.user = member;
  state.target = member;
  state.requireError = null;
  state.canSee = true;
  state.gatherResult = { status: "Ok", items: [] };
  state.gatherRequests = [];
  state.rateWait = 0;
  state.allowed = true;
  state.slotBusy = 0;
  state.pictureFails = false;
  state.pictures = [];
  state.spawnCode = 0;
  state.spawnOutput = '{"drawn":[0],"jpeg":"aGk="}';
  state.spawnStderr = "";
  state.spawns = [];
  state.counts = { playcount: 0 };
  state.series = [];
  state.topArtists = { items: [] };
  state.topTracks = { items: [] };
  state.calls = [];
  state.leases = [];
});

test("chart requests need a session and a sensible size", async () => {
  state.user = null;
  expect((await request("/api/charts", "POST", chart())).status).toBe(401);
  expect(state.gatherRequests).toEqual([]);

  state.user = member;
  for (const width of [0, 16, 1.5, "2"]) {
    const response = await request("/api/charts", "POST", chart({ width }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid number" });
  }
  expect(state.gatherRequests).toEqual([]);
});

test("chart moment bounds must be whole, ordered and in range", async () => {
  for (const body of [
    chart({ from: -1 }),
    chart({ from: 1.5 }),
    chart({ from: 200, to: 100 }),
    chart({ to: 4_102_444_801 }),
  ]) {
    const response = await request("/api/charts", "POST", body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid number" });
  }

  const missingName = await request("/api/charts", "POST", chart({ username: "  " }));
  expect(missingName.status).toBe(400);
  expect(await missingName.json()).toEqual({ error: "User not found" });
});

test("chart fields are trimmed, capped and fall back to defaults", async () => {
  state.gatherResult = { status: "Hidden", amount: 0, extra: 0 };
  const genres = Array.from({ length: 12 }, (_, i) => `  genre-${i}  `);

  const response = await request(
    "/api/charts",
    "POST",
    chart({
      username: "a".repeat(80),
      kind: "tracks",
      period: "not-a-period",
      titles: "other",
      width: 1,
      height: 1,
      skip: true,
      rainbow: "yes",
      sfw: 1,
      hideSingles: true,
      releaseFilter: "1990s-extra-long",
      artist: "x".repeat(300),
      genres,
      censorArtists: "a".repeat(2200),
    })
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "Hidden", amount: 0, extra: 0 });
  const [call] = state.gatherRequests as [{ req: Record<string, unknown>; viewer: Viewer }];
  expect(call.viewer).toBe(member);
  expect(call.req).toMatchObject({
    username: "a".repeat(64),
    kind: "albums",
    period: "weekly",
    titles: "titles",
    width: 1,
    height: 1,
    skip: true,
    rainbow: false,
    sfw: false,
    hideSingles: true,
    releaseFilter: "1990s-extra-long",
    artist: "x".repeat(200),
    censorArtists: "a".repeat(2000),
  });
  expect((call.req.genres as string[]).slice(0, 2)).toEqual(["  genre-0  ", "  genre-1  "]);
  expect(call.req.genres).toHaveLength(10);
  expect(state.spawns).toEqual([]);
});

test("a completed album chart returns the rendered image and names", async () => {
  state.gatherResult = {
    status: "Ok",
    items: [item(), item({ id: 2, artist: "Blur", album: null, image: null, titles: "none", censored: true })],
  };
  state.spawnOutput = '{"drawn":[0,1],"jpeg":"aGk="}';

  const response = await request("/api/charts", "POST", chart({ titles: "plays" }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    status: "Ok",
    image: "aGk=",
    width: 1280,
    height: 640,
    drawn: 2,
    names: [
      { artist: "Radio Head", album: "OK Computer" },
      { artist: "Blur", album: null },
    ],
  });
  expect(state.pictures).toEqual(["cover:full"]);
  const [spawn] = state.spawns as [{ args: string[]; job: Record<string, unknown> }];
  expect(spawn.args[1]).toContain("render.ts");
  expect(spawn.job).toMatchObject({
    width: 2,
    height: 1,
    cellSize: 640,
    titles: "plays",
    artistChart: false,
    rainbow: false,
    skipWithoutImage: false,
    skipNsfw: false,
    labels: { censored: "CENSORED", noImage: "No image" },
  });
  const cells = spawn.job.cells as Record<string, unknown>[];
  expect(cells[0]).toMatchObject({
    index: 0,
    top: "Radio Head",
    bottom: "OK Computer",
    plays: "12 plays",
    image: Buffer.from([1, 2, 3]).toString("base64"),
    censored: false,
  });
  expect(cells[1]).toMatchObject({ top: "Blur", bottom: null, plays: "12 plays", image: null, censored: true });
});

test("chart responses include binary JPEG and metadata when requested", async () => {
  state.gatherResult = { status: "Ok", items: [item()] };
  const response = await request("/api/charts", "POST", chart(), "multipart/form-data");
  expect(response.status).toBe(200);
  const form = await response.formData();
  const image = form.get("image") as File;
  expect(image.type).toBe("image/jpeg");
  expect(await image.text()).toBe("hi");
  expect(JSON.parse(form.get("chart") as string)).toEqual({
    status: "Ok",
    width: 1280,
    height: 640,
    drawn: 1,
    names: [{ artist: "Radio Head", album: "OK Computer" }],
  });
});

test("chart thumbnails are reused across renders", async () => {
  state.gatherResult = { status: "Ok", items: [item({ image: "thumb-cache" })] };

  await request("/api/charts", "POST", chart());
  await request("/api/charts", "POST", chart());

  expect(state.pictures).toEqual(["thumb-cache:full"]);
});

test("artist charts and artist-filtered album charts show different titles", async () => {
  state.gatherResult = { status: "Ok", items: [item()] };

  await request("/api/charts", "POST", chart({ kind: "artists", titles: "none" }));
  await request("/api/charts", "POST", chart({ artist: "Radio Head", titles: "none" }));

  const [artists, filtered] = state.spawns as { job: Record<string, unknown> }[];
  expect(artists!.job).toMatchObject({ artistChart: true, titles: "none" });
  expect((artists!.job.cells as Record<string, unknown>[])[0]).toMatchObject({
    top: "Radio Head",
    bottom: null,
  });
  expect((filtered!.job.cells as Record<string, unknown>[])[0]).toMatchObject({
    top: "OK Computer",
    bottom: null,
  });
});

test("skipping and SFW requests leave every cell out when nothing survives", async () => {
  state.gatherResult = { status: "Ok", items: [item({ image: "missing" })] };
  state.spawnOutput = '{"drawn":[],"jpeg":""}';

  const response = await request("/api/charts", "POST", chart({ skip: true, sfw: true, rainbow: false }));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "NothingDrawn", amount: 0, extra: 0 });
  const [spawn] = state.spawns as { job: Record<string, unknown> }[];
  expect(spawn.job).toMatchObject({ skipWithoutImage: true, skipNsfw: true });
});

test("a failed render process becomes a server error", async () => {
  state.gatherResult = { status: "Ok", items: [item()] };
  state.spawnCode = 1;
  state.spawnStderr = "boom";
  const logged = console.error;
  console.error = () => {};
  try {
    const response = await request("/api/charts", "POST", chart());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
  } finally {
    console.error = logged;
  }
});

test("chart limits reject before gathering", async () => {
  state.rateWait = 1;
  const response = await request("/api/charts", "POST", chart());
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: "You are going a bit fast. Wait a moment and try again." });
  expect(state.gatherRequests).toEqual([]);
});

test("consecutive chart requests are not held behind a per-user lease", async () => {
  state.gatherResult = { status: "Hidden", amount: 0, extra: 0 };

  const first = await request("/api/charts", "POST", chart());
  const second = await request("/api/charts", "POST", chart());

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(state.calls.filter((call) => call.startsWith("chart-user:"))).toEqual([]);
});

test("a busy render slot is retried on a backoff instead of blocking the request", async () => {
  state.gatherResult = { status: "Ok", items: [item()] };
  state.slotBusy = 2;

  const response = await request("/api/charts", "POST", chart());

  expect(response.status).toBe(200);
  expect(state.spawns).toHaveLength(1);
  expect(state.calls.filter((call) => call.startsWith("chart-slot:"))).toHaveLength(3);
});

test("chart render slots take short renewable leases", async () => {
  state.gatherResult = { status: "Ok", items: [item()] };

  await request("/api/charts", "POST", chart());

  const slot = state.leases.find((lease) => lease.key.startsWith("chart-slot:"));
  expect(slot?.ttl).toBe(10_000);
});

test("a year card is a downloadable PNG built from the year's listening", async () => {
  state.counts = { playcount: 1234 };
  state.series = Array.from({ length: 10 }, (_, i) => ({ day: i, plays: i }));
  state.topArtists = {
    items: [
      { id: 1, name: "Radio Head", playcount: 500, image: "artist-cover" },
      { id: 2, name: "Blur", playcount: 200, image: "ignored" },
    ],
  };
  state.topTracks = {
    items: [
      { id: 3, title: "Airbag", artist: "Radio Head", playcount: 40, image: "track-cover" },
      { id: 4, title: "Song 2", artist: "Blur", playcount: 30, image: null },
    ],
  };
  state.spawnOutput = `{"png":"${Buffer.from("png-bytes").toString("base64")}"}`;

  const response = await request("/api/user/year-card?name=ada&year=2024");

  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("content-disposition")).toBe('attachment; filename="ada-2024.png"');
  expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from("png-bytes"));
  expect(state.calls).toContain(`counts:${JSON.stringify({ userId: 7, from: 1704067200, to: 1735689600 })}`);
  const [spawn] = state.spawns as { args: string[]; job: Record<string, unknown> }[];
  expect(spawn.args[1]).toContain("year-card.ts");
  expect(spawn.job).toMatchObject({
    name: "ada",
    title: "2024 in music",
    plays: "1,234",
    playsLabel: "Scrobbles",
    days: "10",
    daysLabel: "Days with music",
    artistsLabel: "Top artists",
    tracksLabel: "Top tracks",
  });
  const artists = spawn.job.artists as Record<string, unknown>[];
  expect(artists).toHaveLength(2);
  expect(artists[0]!.image).toBe(Buffer.from([1, 2, 3]).toString("base64"));
  expect(artists[1]!.image).toBeNull();
  const tracks = spawn.job.tracks as Record<string, unknown>[];
  expect(tracks[0]!.image).toBe(Buffer.from([1, 2, 3]).toString("base64"));
  expect(tracks[1]!.image).toBeNull();
  expect(state.pictures).toEqual(["artist-cover:full", "track-cover:small"]);
  const repeat = await request("/api/user/year-card?name=ada&year=2024");
  expect(Buffer.from(await repeat.arrayBuffer())).toEqual(Buffer.from("png-bytes"));
  expect(state.spawns).toHaveLength(1);
});

test("year cards reject malformed years, private listeners and rate limits", async () => {
  let response = await request("/api/user/year-card?name=ada&year=soon");
  expect(response.status).toBe(400);
  response = await request("/api/user/year-card?name=ada&year=1999");
  expect(response.status).toBe(400);
  expect(state.spawns).toEqual([]);

  state.canSee = false;
  response = await request("/api/user/year-card?name=ada&year=2024");
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "This user keeps their listening private" });

  state.canSee = true;
  state.allowed = false;
  response = await request("/api/user/year-card?name=ada&year=2024");
  expect(response.status).toBe(429);
  expect(state.spawns).toEqual([]);
});

test("a missing year-card user propagates the visibility error before drawing", async () => {
  state.requireError = new HttpError(404, "userNotFound");

  const response = await request("/api/user/year-card?name=ghost&year=2024");

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "User not found" });
  expect(state.spawns).toEqual([]);
});
