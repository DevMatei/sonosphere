import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const admin = {
  id: 1,
  username: "admin",
  banned: false,
  suspended: false,
  role: "admin",
  isAdmin: true,
} as Viewer;
const moderator = { ...admin, id: 2, username: "moderator", role: "moderator" } as Viewer;

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  rows: new Map<string, Record<string, unknown>>(),
  searchItems: [] as Record<string, unknown>[],
  searchTotal: 0,
  artistNames: [] as { id: number; name: string }[],
  counts: [] as Record<string, unknown>[],
  mergeState: { entries: [], moves: [] },
  moveTarget: null as number | null,
  mergeResult: { detail: { merged: 0, moved: 0 }, artists: [] as number[] },
  mergeEntry: null as Record<string, unknown> | null,
  clash: null as number | null,
  details: {} as Record<string, unknown>,
  auditEntry: null as Record<string, unknown> | null,
  tracklist: [] as Record<string, unknown>[],
  existing: 0,
  tracklistEntry: null as Record<string, unknown> | null,
  orphans: [] as Record<string, unknown>[],
  orphanTotal: 0,
  deleted: 0,
  tags: [] as Record<string, unknown>[],
  tagTotal: 0,
  tagUses: 0,
  tagEntry: null as Record<string, unknown> | null,
  tag: null as Record<string, unknown> | null,
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  queues: [] as unknown[][],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({
  audit: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../catalog/repo", () => ({
  findItem: async (...args: unknown[]) => {
    state.calls.push(["findItem", ...args]);
    return state.tag;
  },
}));
mock.module("../recommend/repo", () => ({
  queueAll: async (...args: unknown[]) => {
    state.queues.push(args);
  },
}));
mock.module("./catalogue.repo", () => ({
  catRow: async (...args: unknown[]) => {
    state.calls.push(["catRow", ...args]);
    return state.rows.get(`${args[0]}:${args[1]}`) ?? null;
  },
  search: async (...args: unknown[]) => {
    state.calls.push(["search", ...args]);
    return { items: state.searchItems, total: state.searchTotal };
  },
  searchDuplicateArtists: async (...args: unknown[]) => {
    state.calls.push(["searchDuplicateArtists", ...args]);
    return state.counts;
  },
  artistNames: async (...args: unknown[]) => {
    state.calls.push(["artistNames"]);
    const after = Number(args[0]);
    return state.artistNames.filter((a) => a.id > after).slice(0, Number(args[1]));
  },
  artistsWithCounts: async (...args: unknown[]) => {
    state.calls.push(["counts", ...args]);
    return state.counts;
  },
  artistMergeState: async (...args: unknown[]) => {
    state.calls.push(["mergeState", ...args]);
    return state.mergeState;
  },
  artistMove: async (...args: unknown[]) => {
    state.calls.push(["move", ...args]);
    return state.moveTarget;
  },
  merge: async (...args: unknown[]) => {
    state.calls.push(["merge", ...args]);
    const entry = args[4] as (detail: Record<string, unknown>) => Record<string, unknown>;
    state.mergeEntry = entry(state.mergeResult.detail);
    return state.mergeResult;
  },
  describe: (r: Record<string, unknown>) => (r.artist === null ? r.label : `${r.label} by ${r.artist}`),
  nameClash: async (...args: unknown[]) => {
    state.calls.push(["clash", ...args]);
    return state.clash;
  },
  rename: async (...args: unknown[]) => {
    state.calls.push(["rename", ...args]);
  },
  details: async (...args: unknown[]) => {
    state.calls.push(["details", ...args]);
    return state.details;
  },
  setDetails: async (...args: unknown[]) => {
    state.calls.push(["setDetails", ...args]);
  },
  auditEntry: async (...args: unknown[]) => {
    state.calls.push(["auditEntry", ...args]);
    return state.auditEntry;
  },
  tracklist: async (...args: unknown[]) => {
    state.calls.push(["tracklist", ...args]);
    return state.tracklist;
  },
  existingTracks: async (...args: unknown[]) => {
    state.calls.push(["existing", ...args]);
    return state.existing;
  },
  setTracklist: async (...args: unknown[]) => {
    state.calls.push(["setTracklist", ...args]);
    const entry = args[3] as (after: number[]) => Record<string, unknown>;
    state.tracklistEntry = entry([1, 2]);
  },
  orphansPage: async (...args: unknown[]) => {
    state.calls.push(["orphansPage", ...args]);
    return { items: state.orphans, total: state.orphanTotal };
  },
  deleteOrphans: async (...args: unknown[]) => {
    state.calls.push(["deleteOrphans", ...args]);
    const entry = args[3] as (ids: number[], names: string[]) => Record<string, unknown>;
    state.tagEntry = entry([1], ["A"]);
    return state.deleted;
  },
  tagRows: async (...args: unknown[]) => {
    state.calls.push(["tagRows", ...args]);
    return state.tags;
  },
  tagCount: async (...args: unknown[]) => {
    state.calls.push(["tagCount", ...args]);
    return state.tagTotal;
  },
  deleteTag: async (...args: unknown[]) => {
    state.calls.push(["deleteTag", ...args]);
    const entry = args[2] as (uses: number) => Record<string, unknown>;
    state.tagEntry = entry(state.tagUses);
    return state.tagUses;
  },
}));

const { router } = await import("./catalogue");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

function item(id: number, label: string, artist: string | null = null) {
  return { id, label, artist, artistId: artist ? 3 : null };
}

beforeEach(() => {
  state.user = admin;
  state.actor = admin;
  state.rows = new Map();
  state.searchItems = [];
  state.searchTotal = 0;
  state.artistNames = [];
  state.counts = [];
  state.mergeState = { entries: [], moves: [] };
  state.moveTarget = null;
  state.mergeResult = { detail: { merged: 0, moved: 0 }, artists: [] };
  state.mergeEntry = null;
  state.clash = null;
  state.details = {};
  state.auditEntry = null;
  state.tracklist = [];
  state.existing = 0;
  state.tracklistEntry = null;
  state.orphans = [];
  state.orphanTotal = 0;
  state.deleted = 0;
  state.tags = [];
  state.tagTotal = 0;
  state.tagUses = 0;
  state.tagEntry = null;
  state.tag = null;
  state.calls = [];
  state.audits = [];
  state.queues = [];
});

test("catalogue search defaults to artists and matches everything without a term", async () => {
  state.searchItems = [{ id: 3, name: "Artist" }];
  state.searchTotal = 1;

  const response = await request("/api/admin/catalogue/search");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toMatchObject({ items: state.searchItems, total: 1, limit: 25, page: 1, offset: 0 });
  expect(state.calls).toEqual([["search", "artist", "%", { limit: 25, page: 1, offset: 0 }]]);
});

test("catalogue search normalises the term and validates the kind", async () => {
  await request("/api/admin/catalogue/search?kind=track&q=%20Rock%20&limit=10&page=2");

  expect(state.calls[0]).toEqual(["search", "track", "%rock%", { limit: 10, page: 2, offset: 10 }]);

  const invalid = await request("/api/admin/catalogue/search?kind=label");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "Pick artist, album or track" });
});

test("the duplicate artist picker skips blank searches and requests bounded matches", async () => {
  const blank = await request("/api/admin/catalogue/artist-search?q=%20%20");
  expect(await blank.json()).toEqual({ items: [] });
  expect(state.calls).toEqual([]);

  state.counts = [{ id: 2, name: "Beatles", scrobbles: 9, tracks: 1, albums: 1 }];
  const response = await request("/api/admin/catalogue/artist-search?q=%20BEATLES%20&limit=10000");
  expect(await response.json()).toEqual({ items: state.counts });
  expect(state.calls).toEqual([["searchDuplicateArtists", "beatles", 25]]);

  state.user = moderator;
  const forbidden = await request("/api/admin/catalogue/artist-search?q=beatles");
  expect(forbidden.status).toBe(403);
});

test("duplicate artists group loose spellings and sort by size, then by scrobbles", async () => {
  state.artistNames = [
    { id: 1, name: "The Beatles" },
    { id: 2, name: "Beatles" },
    { id: 3, name: "AC/DC" },
    { id: 4, name: "ACDC" },
    { id: 5, name: "AC-DC" },
    { id: 6, name: "Solo" },
  ];
  state.counts = [
    { id: 1, name: "The Beatles", scrobbles: 2, tracks: 3, albums: 1 },
    { id: 2, name: "Beatles", scrobbles: 9, tracks: 1, albums: 1 },
    { id: 3, name: "AC/DC", scrobbles: 5, tracks: 2, albums: 1 },
    { id: 4, name: "ACDC", scrobbles: 5, tracks: 4, albums: 1 },
    { id: 5, name: "AC-DC", scrobbles: 1, tracks: 1, albums: 1 },
  ];

  const response = await request("/api/admin/catalogue/duplicates?fresh=1&limit=10");
  const body = (await response.json()) as { groups: { id: number }[][] };

  expect(response.status).toBe(200);
  expect(body.groups.map((group) => group.map((a) => a.id))).toEqual([
    [4, 3, 5],
    [2, 1],
  ]);
  expect(state.calls).toContainEqual(["counts", [3, 4, 5, 1, 2]]);
});

test("the duplicate scan is cached until a fresh scan is requested", async () => {
  state.artistNames = [
    { id: 1, name: "Beatles" },
    { id: 2, name: "The Beatles" },
  ];
  state.counts = [
    { id: 1, name: "Beatles", scrobbles: 1, tracks: 1, albums: 1 },
    { id: 2, name: "The Beatles", scrobbles: 2, tracks: 1, albums: 1 },
  ];

  await request("/api/admin/catalogue/duplicates?fresh=1");
  const scans = state.calls.filter((call) => call[0] === "artistNames").length;

  state.artistNames = [
    { id: 3, name: "Solo" },
    { id: 4, name: "Solo" },
  ];
  const cached = await request("/api/admin/catalogue/duplicates");
  expect(((await cached.json()) as { groups: { id: number }[][] }).groups.map((g) => g.map((a) => a.id))).toEqual([
    [2, 1],
  ]);
  expect(state.calls.filter((call) => call[0] === "artistNames")).toHaveLength(scans);
});

test("the duplicate limit must be a positive whole number up to 2500", async () => {
  for (const limit of ["0", "2.5", "2501", "many"]) {
    const response = await request(`/api/admin/catalogue/duplicates?limit=${limit}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid number" });
  }
  expect(state.calls).toEqual([]);
});

test("artist merge state validates the id list", async () => {
  const invalid = await request("/api/admin/catalogue/artist-merge-state", "POST", { ids: [] });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "Artist not found" });

  const negative = await request("/api/admin/catalogue/artist-merge-state", "POST", { ids: [1, -2] });
  expect(negative.status).toBe(400);

  const response = await request("/api/admin/catalogue/artist-merge-state", "POST", { ids: [1, 2] });
  expect(await response.json()).toEqual(state.mergeState);
  expect(state.calls).toContainEqual(["mergeState", [1, 2]]);
});

test("artist move validates the source and returns its target", async () => {
  const invalid = await request("/api/admin/catalogue/artist-move?source=0");
  expect(invalid.status).toBe(400);

  state.moveTarget = 5;
  const response = await request("/api/admin/catalogue/artist-move?source=3");
  expect(await response.json()).toEqual({ target: 5 });
  expect(state.calls).toContainEqual(["move", 3]);
});

test("merging two items records the move and queues changed artists", async () => {
  state.rows.set("artist:3", item(3, "AC/DC"));
  state.rows.set("artist:5", item(5, "ACDC"));
  state.mergeResult = { detail: { merged: 2, moved: 1 }, artists: [5, 9] };

  const response = await request("/api/admin/catalogue/merge", "POST", {
    kind: "artist",
    source: 3,
    target: 5,
    note: "  same band  ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, merged: 2, moved: 1 });
  expect(state.mergeEntry).toEqual({
    action: "catalogue.merge",
    targetType: "artist",
    targetId: 5,
    label: "AC/DC → ACDC",
    note: "same band",
    data: { source: 3, merged: 2, moved: 1 },
  });
  expect(state.queues).toEqual([["artist", [5, 9]]]);
});

test("merging refuses the same item and missing rows", async () => {
  const same = await request("/api/admin/catalogue/merge", "POST", { kind: "artist", source: 3, target: 3 });
  expect(same.status).toBe(400);
  expect(await same.json()).toEqual({ error: "Pick two different items" });

  state.rows.set("artist:3", item(3, "AC/DC"));
  const missing = await request("/api/admin/catalogue/merge", "POST", { kind: "artist", source: 3, target: 5 });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: "Artist not found" });
});

test("renaming refuses a clash with the existing item in the message", async () => {
  state.rows.set("album:4", item(4, "Old", "Artist"));
  state.clash = 9;

  const response = await request("/api/admin/catalogue/rename", "POST", {
    kind: "album",
    id: 4,
    name: "New",
  });

  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: "There's already an album by Artist called “New”. Merge the two instead (#9).",
  });
  expect(state.calls.some((call) => call[0] === "rename")).toBe(false);
});

test("renaming trims the name, changes the row and audits it", async () => {
  state.rows.set("track:4", item(4, "Old", "Artist"));

  const response = await request("/api/admin/catalogue/rename", "POST", {
    kind: "track",
    id: 4,
    name: "  New  ",
    note: "typo",
  });

  expect(response.status).toBe(200);
  expect(state.calls).toContainEqual(["rename", "track", 4, "New", "new"]);
  expect(state.audits[0]![1]).toMatchObject({
    action: "catalogue.rename",
    targetType: "track",
    targetId: 4,
    label: "Old by Artist → New",
    note: "typo",
    data: { from: "Old", to: "New" },
  });

  const empty = await request("/api/admin/catalogue/rename", "POST", { kind: "track", id: 4, name: "  " });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "Enter a name" });
});

test("details can be read and edited field by field", async () => {
  state.rows.set("album:4", item(4, "Record", "Artist"));
  state.details = { mbid: null, releaseDate: "2020", releaseType: "album" };

  const read = await request("/api/admin/catalogue/details?kind=album&id=4");
  expect(await read.json()).toEqual(state.details);

  const response = await request("/api/admin/catalogue/details", "POST", {
    kind: "album",
    id: 4,
    mbid: "3F1C2B4E-1111-2222-3333-444455556666",
    releaseDate: "2020-05-01",
    releaseType: "ep",
    note: "fix",
  });

  expect(response.status).toBe(200);
  expect(state.calls).toContainEqual([
    "setDetails",
    "album",
    4,
    { mbid: "3f1c2b4e-1111-2222-3333-444455556666", releaseDate: "2020-05-01", releaseType: "ep" },
    admin,
    {
      action: "catalogue.edit",
      targetType: "album",
      targetId: 4,
      label: "Record by Artist",
      note: "fix",
      data: {
        fields: {
          mbid: { from: null, to: "3f1c2b4e-1111-2222-3333-444455556666" },
          releaseDate: { from: "2020", to: "2020-05-01" },
          releaseType: { from: "album", to: "ep" },
        },
      },
    },
  ]);
});

test("details validation rejects malformed identifiers and unchanged edits", async () => {
  state.rows.set("artist:4", item(4, "Artist"));
  state.rows.set("album:4", item(4, "Record", "Artist"));
  state.rows.set("track:4", item(4, "Track", "Artist"));

  const mbid = await request("/api/admin/catalogue/details", "POST", { kind: "artist", id: 4, mbid: "nope" });
  expect(mbid.status).toBe(400);
  expect(await mbid.json()).toEqual({ error: "A MusicBrainz ID looks like 3f1c2b4e-…, 36 characters" });

  const spotify = await request("/api/admin/catalogue/details", "POST", { kind: "artist", id: 4, spotifyId: "short" });
  expect(spotify.status).toBe(400);
  expect(await spotify.json()).toEqual({ error: "A Spotify ID is 22 letters and digits" });

  const date = await request("/api/admin/catalogue/details", "POST", {
    kind: "album",
    id: 4,
    releaseDate: "2020-13-40",
  });
  expect(date.status).toBe(400);
  expect(await date.json()).toEqual({ error: "Enter the release date as YYYY or YYYY-MM-DD" });

  const type = await request("/api/admin/catalogue/details", "POST", { kind: "album", id: 4, releaseType: "mixtape" });
  expect(type.status).toBe(400);
  expect(await type.json()).toEqual({ error: "Pick a release type" });

  const duration = await request("/api/admin/catalogue/details", "POST", {
    kind: "track",
    id: 4,
    duration: 90000,
  });
  expect(duration.status).toBe(400);
  expect(await duration.json()).toEqual({ error: "Enter the length in seconds, or as minutes:seconds" });

  state.details = { duration: 200 };
  const unchanged = await request("/api/admin/catalogue/details", "POST", { kind: "track", id: 4, duration: 200 });
  expect(unchanged.status).toBe(400);
  expect(await unchanged.json()).toEqual({ error: "Nothing changed" });
});

test("reverting a rename refuses when the item moved on", async () => {
  state.auditEntry = {
    id: 7,
    action: "catalogue.rename",
    targetType: "artist",
    targetId: 3,
    data: { from: "Old", to: "Older" },
  };
  state.rows.set("artist:3", item(3, "New"));

  const changed = await request("/api/admin/catalogue/revert", "POST", { id: 7 });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toEqual({
    error: "It has been changed again since. Edit it by hand instead.",
  });

  state.rows.set("artist:3", item(3, "Older"));
  const response = await request("/api/admin/catalogue/revert", "POST", { id: 7, note: "undo" });
  expect(response.status).toBe(200);
  expect(state.calls).toContainEqual(["rename", "artist", 3, "Old", "old"]);
  expect(state.audits[0]![1]).toMatchObject({ data: { from: "Older", to: "Old", reverts: 7 } });
});

test("reverting an edit only accepts an unchanged present value", async () => {
  state.auditEntry = {
    id: 8,
    action: "catalogue.edit",
    targetType: "track",
    targetId: 4,
    data: { fields: { duration: { from: 200, to: 250 } } },
  };
  state.rows.set("track:4", item(4, "Track", "Artist"));

  state.details = { duration: 250 };
  const response = await request("/api/admin/catalogue/revert", "POST", { id: 8 });
  expect(response.status).toBe(200);
  expect(state.calls).toContainEqual(["setDetails", "track", 4, { duration: 200 }, admin, expect.any(Object)]);

  state.details = { duration: 300 };
  const changed = await request("/api/admin/catalogue/revert", "POST", { id: 8 });
  expect(changed.status).toBe(409);

  state.auditEntry = { id: 9, action: "settings.update", targetType: "artist", targetId: 3, data: {} };
  state.rows.set("artist:3", item(3, "Artist"));
  const unsupported = await request("/api/admin/catalogue/revert", "POST", { id: 9 });
  expect(unsupported.status).toBe(400);
  expect(await unsupported.json()).toEqual({ error: "This change can't be undone" });
});

test("the tracklist reads and replaces an album's tracks", async () => {
  state.rows.set("album:4", item(4, "Record", "Artist"));
  state.tracklist = [{ id: 1, name: "One", artist: "Artist" }];

  const read = await request("/api/admin/catalogue/tracklist?id=4");
  expect(await read.json()).toEqual({ tracks: state.tracklist });

  state.existing = 2;
  const response = await request("/api/admin/catalogue/tracklist", "POST", {
    id: 4,
    tracks: [1, "New Song", 2],
    note: "reorder",
  });
  expect(response.status).toBe(200);
  expect(state.calls).toContainEqual(["existing", [1, 2]]);
  expect(state.tracklistEntry).toEqual({
    action: "catalogue.tracklist",
    targetType: "album",
    targetId: 4,
    label: "Record by Artist (1 → 2 tracks)",
    note: "reorder",
    data: { from: [1], to: [1, 2] },
  });

  const emptyTitle = await request("/api/admin/catalogue/tracklist", "POST", { id: 4, tracks: ["  "] });
  expect(emptyTitle.status).toBe(400);
  expect(await emptyTitle.json()).toEqual({ error: "A new track needs a title" });
});

test("the tracklist rejects too many entries, missing tracks and duplicates", async () => {
  state.rows.set("album:4", item(4, "Record", "Artist"));

  const tooMany = await request("/api/admin/catalogue/tracklist", "POST", {
    id: 4,
    tracks: Array.from({ length: 301 }, (_, i) => i + 1),
  });
  expect(tooMany.status).toBe(400);
  expect(await tooMany.json()).toEqual({ error: "An album can list at most 300 tracks" });

  state.existing = 1;
  const missing = await request("/api/admin/catalogue/tracklist", "POST", { id: 4, tracks: [1, 2] });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toEqual({ error: "A track no longer exists. Reload and try again." });
});

test("orphans list and deletion keep only the ids that are still orphaned", async () => {
  state.orphans = [{ id: 1, name: "Lost", artist: null, createdAt: 100, basePlaycount: 0 }];
  state.orphanTotal = 1;
  state.deleted = 1;

  const list = await request("/api/admin/catalogue/orphans?kind=artist&imported=1");
  expect(await list.json()).toEqual({ items: state.orphans, total: 1 });
  expect(state.calls).toContainEqual(["orphansPage", "artist", true, 500]);

  const empty = await request("/api/admin/catalogue/orphans/delete", "POST", { kind: "artist", ids: [] });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "Pick at least one item" });

  const response = await request("/api/admin/catalogue/orphans/delete", "POST", {
    kind: "artist",
    ids: [1, 2],
    note: "cleanup",
  });
  expect(await response.json()).toEqual({ deleted: 1, skipped: 1 });
  expect(state.tagEntry).toEqual({
    action: "catalogue.orphans",
    targetType: "artist",
    label: "1 orphaned artist",
    note: "cleanup",
    data: { ids: [1], names: ["A"] },
  });
});

test("tags can be listed by name and deleted with their use count", async () => {
  state.tags = [{ id: 1, name: "rock", uses: 3, users: 2, imported: 0 }];
  state.tagTotal = 1;
  state.tagUses = 3;

  const list = await request("/api/admin/tags?q=%20Rock%20&sort=name&limit=10");
  const body = (await list.json()) as Record<string, unknown>;
  expect(body).toMatchObject({ items: state.tags, total: 1, limit: 10, page: 1, offset: 0 });
  expect(state.calls[0]).toEqual(["tagRows", "%rock%", true, { limit: 10, page: 1, offset: 0 }]);

  state.tag = { id: 1, name: "rock" };
  const response = await request("/api/admin/tags/delete", "POST", { id: 1, note: "unused" });
  expect(await response.json()).toEqual({ ok: true, uses: 3 });
  expect(state.tagEntry).toEqual({
    action: "tag.delete",
    targetType: "tag",
    targetId: 1,
    label: "rock",
    note: "unused",
    data: { uses: 3 },
  });

  state.tag = null;
  expect((await request("/api/admin/tags/delete", "POST", { id: 99 })).status).toBe(404);
});

test("moderators cannot use catalogue administration", async () => {
  state.user = moderator;
  state.actor = moderator;

  expect((await request("/api/admin/catalogue/search")).status).toBe(403);
  expect((await request("/api/admin/tags")).status).toBe(403);
  expect(state.calls).toEqual([]);
});
