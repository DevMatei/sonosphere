import { beforeEach, expect, mock, test } from "bun:test";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { users } from "../db/schema";
import { digest } from "../util";

const userColumns = Object.keys(getTableColumns(users));
const userRow = (values: Record<string, unknown>) => userColumns.map((column) => values[column] ?? null);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type Query = { sql: string; params: unknown[] };

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({ db }));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("appByKey returns the matching application", async () => {
  state.rows = [[[3, "Relay", "secret"]]];
  expect(await repo.appByKey("relay-key")).toEqual({ id: 3, name: "Relay", secret: "secret" });
  expect(state.queries[0]!.sql).toContain('from "api_apps"');
  expect(state.queries[0]!.params).toEqual(["relay-key", 1]);
});

test("appByKey returns null for an unknown key", async () => {
  expect(await repo.appByKey("missing")).toBeNull();
});

test("appByKey caches a known application by key", async () => {
  state.rows = [[[4, "Player", "secret"]]];

  expect(await repo.appByKey("cached-key")).toEqual({ id: 4, name: "Player", secret: "secret" });
  expect(await repo.appByKey("cached-key")).toEqual({ id: 4, name: "Player", secret: "secret" });
  expect(state.queries).toHaveLength(1);
});

test("sessionUser loads the user with the session and touches a stale session", async () => {
  state.rows = [[[...userRow({ id: 7, username: "alice" }), 0]], []];

  expect((await repo.sessionUser("touch-key", 3))?.user.id).toBe(7);
  await tick();

  const [lookup, touch] = state.queries;
  expect(lookup!.sql).toContain('from "api_sessions"');
  expect(lookup!.sql).toContain('inner join "users"');
  expect(lookup!.params[0]).toBe(digest("touch-key"));
  expect(typeof lookup!.params[1]).toBe("number");
  expect(lookup!.sql).toContain('"api_sessions"."created_at" >');
  expect(lookup!.params.at(-2)).toBe(3);
  expect(touch!.sql).toContain('update "api_sessions"');
  expect(touch!.params[1]).toBe(digest("touch-key"));
});

test("a stale session is touched only once until the debounce expires", async () => {
  const stale = Math.floor(Date.now() / 1000) - 100_000;
  state.rows = [[[...userRow({ id: 7 }), stale]], [], [[...userRow({ id: 7 }), stale]]];

  await repo.sessionUser("debounce-key", 3);
  await tick();
  await repo.sessionUser("debounce-key", 3);
  await tick();

  expect(state.queries.filter((query) => query.sql.startsWith('update "api_sessions"'))).toHaveLength(1);
});

test("sessionUser leaves a recently used session alone", async () => {
  const recent = Math.floor(Date.now() / 1000) - 10;
  state.rows = [[[...userRow({ id: 7 }), recent]]];

  expect((await repo.sessionUser("session-key", 3))?.user.id).toBe(7);
  expect(state.queries).toHaveLength(1);
});

test("sessionUserStatus reads only the link owner's id and ban flag", async () => {
  const stale = Math.floor(Date.now() / 1000) - 100_000;
  state.rows = [[[7, true, stale]], []];

  expect(await repo.sessionUserStatus("status-key", 3)).toEqual({ id: 7, banned: true });
  await tick();

  const [lookup] = state.queries;
  expect(lookup!.sql).toContain('"users"."id"');
  expect(lookup!.sql).toContain('"users"."banned"');
  expect(lookup!.sql).not.toContain('"users"."about"');
  expect(lookup!.params[0]).toBe(digest("status-key"));
  expect(lookup!.params.at(-2)).toBe(3);
  expect(state.queries).toHaveLength(1);
});

test("sessionUser returns null when no active session matches", async () => {
  expect(await repo.sessionUser("session-key", 3)).toBeNull();
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('"api_sessions"."last_used_at" >');
});

test("sessionUserByAppKey joins sessions to applications and users", async () => {
  expect(await repo.sessionUserByAppKey("session-key", "relay-key")).toBeNull();

  const [query] = state.queries;
  expect(query!.sql).toContain('inner join "api_apps"');
  expect(query!.sql).toContain('inner join "users"');
  expect(query!.params[0]).toBe(digest("session-key"));
  expect(query!.params.at(-2)).toBe("relay-key");
});

test("createSession stores a digest and label without marking the session as used", async () => {
  await repo.createSession("session-key", 3, 7, "Kitchen");

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "api_sessions"');
  expect(query!.params.slice(0, 3)).toEqual([digest("session-key"), 3, 7]);
  expect(typeof query!.params[3]).toBe("number");
  expect(query!.params[4]).toBe("Kitchen");
});

test("createToken stores only the digest with its application", async () => {
  await repo.createToken("token", 3);

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "api_tokens"');
  expect(query!.params[0]).toBe(digest("token"));
  expect(query!.params[1]).toBe(3);
});

test("findToken reports whether the token was approved", async () => {
  state.rows = [[[null, 100]]];
  expect(await repo.findToken("token", 3)).toEqual({ userId: null, createdAt: 100 });

  state.rows = [[[7, 100]]];
  expect(await repo.findToken("token", 3)).toEqual({ userId: 7, createdAt: 100 });
});

test("takeToken deletes the digest and reports whether it was there", async () => {
  state.rows = [[[digest("token")]]];
  expect(await repo.takeToken("token")).toBe(true);
  expect(state.queries[0]!.sql).toContain('delete from "api_tokens"');
  expect(state.queries[0]!.params).toEqual([digest("token")]);

  state.rows = [];
  expect(await repo.takeToken("token")).toBe(false);
});

test("lovedPage returns the newest loved tracks with their pictures", async () => {
  state.rows = [[["Echoes", 245, "Glass Harbor", "img", 100]]];

  expect(await repo.lovedPage(7, 10, 20)).toEqual([
    { title: "Echoes", duration: 245, artist: "Glass Harbor", image: "img", at: 100 },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "loved_tracks"');
  expect(query!.sql).toContain('order by "loved_tracks"."created_at" desc');
  expect(query!.params).toEqual([7, 10, 20]);
});

test("friendsPage returns people the user follows", async () => {
  state.rows = [[["Bob", "Bob Real", "DE", "pic", 100]]];

  expect(await repo.friendsPage(7, 10, 0)).toEqual([
    { username: "Bob", realname: "Bob Real", country: "DE", imageId: "pic", registeredAt: 100 },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "follows"');
  expect(query!.sql).toContain('inner join "users"');
  expect(query!.params).toEqual([7, 10]);
});

test("userTopTags groups the user's taggings and orders by use", async () => {
  state.rows = [[["shoegaze", 4]]];

  expect(await repo.userTopTags(7, 10)).toEqual([{ name: "shoegaze", count: 4 }]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "taggings"');
  expect(query!.sql).toContain("group by");
  expect(query!.params).toEqual([7, 10]);
});

test("artist, album and track searches use the escaped pattern", async () => {
  state.rows = [[["Glass Harbor", "pic", 10]]];
  expect(await repo.searchArtists("%glass%", 5, 0)).toEqual([{ name: "Glass Harbor", image: "pic", listeners: 10 }]);
  expect(state.queries[0]!.sql).toContain('"artists"."name_norm" ILIKE');
  expect(state.queries[0]!.sql).toContain("ESCAPE");
  expect(state.queries[0]!.sql).toContain('"base_listeners"');
  expect(state.queries[0]!.sql).toContain('"local_listeners"');
  expect(state.queries[0]!.sql).not.toContain("SELECT COUNT(*)");
  expect(state.queries[0]!.params).toEqual(["%glass%", 5]);

  state.rows = [[[3]]];
  expect(await repo.countArtists("%glass%")).toBe(3);
  expect(state.queries[1]!.params).toEqual(["%glass%"]);

  state.rows = [[["Tides", "pic", "Glass Harbor"]]];
  expect(await repo.searchAlbums("%tides%", 5, 10)).toEqual([{ title: "Tides", image: "pic", artist: "Glass Harbor" }]);
  expect(state.queries[2]!.params).toEqual(["%tides%", 5, 10]);

  state.rows = [[[2]]];
  expect(await repo.countAlbums("%tides%")).toBe(2);

  state.rows = [[["Echoes", 245, "Glass Harbor", "pic", 9]]];
  expect(await repo.searchTracks("%echoes%", "glass harbor", 5, 0)).toEqual([
    { title: "Echoes", duration: 245, artist: "Glass Harbor", image: "pic", listeners: 9 },
  ]);
  const tracks = state.queries[4]!;
  expect(tracks.sql).toContain('"artists"."name_norm" =');
  expect(tracks.sql).toContain('"base_listeners"');
  expect(tracks.sql).toContain('"local_listeners"');
  expect(tracks.sql).not.toContain("SELECT COUNT(*)");
  expect(tracks.params).toEqual(["%echoes%", "glass harbor", 5]);

  state.rows = [[]];
  await repo.searchTracks("%echoes%", null, 5, 0);
  expect(state.queries[5]!.sql).not.toContain('"artists"."name_norm" =');
});

test("albumTrackList keeps the album's own order", async () => {
  state.rows = [[["Echoes", 245, 1]]];

  expect(await repo.albumTrackList(12)).toEqual([{ title: "Echoes", duration: 245, position: 1 }]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "album_tracks"');
  expect(query!.sql).toContain('order by "album_tracks"."position"');
  expect(query!.params).toEqual([12]);
});

test("tag charts group and count artist taggings", async () => {
  state.rows = [[["Glass Harbor", "pic", 4]]];
  const tagged = (await repo.tagTopArtists(5, 10, 0)) as unknown as { name: string; image: string; c: number }[];
  expect(tagged).toEqual([{ name: "Glass Harbor", image: "pic", c: 4 }]);
  expect(state.queries[0]!.sql).toContain('"taggings"."item_type" =');
  expect(state.queries[0]!.params).toEqual([5, "artist", 10]);

  state.rows = [[["shoegaze", 4, 2]]];
  expect(await repo.chartTopTags(10, 0)).toEqual([{ name: "shoegaze", taggings: 4, reach: 2 }]);

  state.rows = [[[6]]];
  expect(await repo.tagCount()).toBe(6);
  expect(state.queries[2]!.sql).toContain('from "tags"');
});

test("userArtistTagCounts selects its own page of artists in one query", async () => {
  state.rows = [
    [
      [3, 2],
      [4, 1],
    ],
  ];
  expect(await repo.userArtistTagCounts(7, 10, 20)).toEqual(
    new Map([
      [3, 2],
      [4, 1],
    ])
  );
  const [query] = state.queries;
  expect(state.queries).toHaveLength(1);
  expect(query!.sql).toContain('from "taggings"');
  expect(query!.sql).toContain('from "user_artists"');
  expect(query!.sql).toContain("order by");
  expect(query!.params).toEqual([7, "artist", 7, 10, 20]);
});

test("personal tag pages scope by user, tag and item type", async () => {
  state.rows = [[[2]]];
  expect(await repo.personalTagCount(7, 5, "artist")).toBe(2);
  expect(state.queries[0]!.params).toEqual([7, 5, "artist"]);

  state.rows = [[["Glass Harbor", "pic"]]];
  expect(await repo.personalTagArtists(7, 5, 10, 0)).toEqual([{ name: "Glass Harbor", image: "pic" }]);
  expect(state.queries[1]!.params).toEqual([7, 5, "artist", 10]);

  state.rows = [[["Tides", "pic", "Glass Harbor"]]];
  expect(await repo.personalTagAlbums(7, 5, 10, 0)).toEqual([{ title: "Tides", image: "pic", artist: "Glass Harbor" }]);
  expect(state.queries[2]!.params).toEqual([7, 5, "album", 10]);

  state.rows = [[["Echoes", "pic", "Glass Harbor"]]];
  expect(await repo.personalTagTracks(7, 5, 10, 0)).toEqual([
    { title: "Echoes", image: "pic", artist: "Glass Harbor" },
  ]);
  expect(state.queries[3]!.params).toEqual([7, 5, "track", 10]);
});

test("geoTopArtists reads the country code and pages in SQL", async () => {
  state.rows = [[[1, "Glass Harbor", "pic", 4, 20, 1500]]];

  expect(await repo.geoTopArtists("US", 50, 100)).toEqual({
    items: [{ id: 1, name: "Glass Harbor", image: "pic", listeners: 4, playcount: 20 }],
    total: 1500,
  });

  const [items] = state.queries;
  expect(items!.sql).toContain('"users"."country_code" =');
  expect(items!.sql).toContain("limit");
  expect(items!.params.slice(0, 3)).toEqual(["US", false, false]);
  expect(items!.params.slice(3)).toEqual([50, 100]);
  expect(items!.sql).toContain("count(*) over ()");
  expect(state.queries).toHaveLength(1);
});

test("geoTopTracks returns plays with their artist and picture", async () => {
  state.rows = [[[1, "Echoes", 245, "Glass Harbor", "pic", 3, 9, 1]]];

  expect(await repo.geoTopTracks("DE", 25, 50)).toEqual({
    items: [
      { id: 1, title: "Echoes", duration: 245, artist: "Glass Harbor", image: "pic", listeners: 3, playcount: 9 },
    ],
    total: 1,
  });

  expect(state.queries[0]!.sql).toContain('from "user_tracks"');
  expect(state.queries[0]!.sql).toContain('"users"."country_code" =');
  expect(state.queries[0]!.params.slice(0, 3)).toEqual(["DE", false, false]);
  expect(state.queries[0]!.params.slice(3)).toEqual([25, 50]);
  expect(state.queries[0]!.sql).toContain("count(*) over ()");
  expect(state.queries).toHaveLength(1);
});

test("a geo chart page beyond the last result still returns the total", async () => {
  state.rows = [[], [[3]]];
  expect(await repo.geoTopTracks("DE", 25, 50)).toEqual({ items: [], total: 3 });
  expect(state.queries).toHaveLength(2);
});

test("dropStaleTokens removes old requests and idle sessions", async () => {
  await repo.dropStaleTokens();

  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('delete from "api_tokens"');
  expect(state.queries[1]!.sql).toContain('delete from "api_sessions"');
  expect(typeof state.queries[0]!.params[0]).toBe("number");
  expect(typeof state.queries[1]!.params[0]).toBe("number");
});
