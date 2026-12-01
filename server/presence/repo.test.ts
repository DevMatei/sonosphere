import { beforeEach, expect, mock, test } from "bun:test";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { PgColumn } from "drizzle-orm/pg-core";
import { discordRichPresence } from "../db/schema";

type Query = { sql: string; params: unknown[] };

const T = 1_700_000_000;

const state = {
  rows: [] as unknown[][],
  queries: [] as Query[],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  return { rows: state.rows.shift() ?? [] };
});

mock.module("../db/client", () => ({
  db: tx,
  retrySql: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
}));
mock.module("../util", () => ({ now: () => T }));

const repo = await import("./repo");

const blank = (column: PgColumn) => {
  if (column.dataType === "boolean") return false;
  if (column.dataType === "number") return 0;
  return "";
};

const valuesOf = (table: Parameters<typeof getTableColumns>[0], overrides: Record<string, unknown> = {}) =>
  Object.entries(getTableColumns(table)).map(([name, column]) => overrides[name] ?? blank(column));

beforeEach(() => {
  state.rows = [];
  state.queries = [];
});

test("findLink returns the grant without joining users", async () => {
  state.rows = [
    [
      [
        ...valuesOf(discordRichPresence, {
          userId: 7,
          discordId: "discord-7",
          name: "edi",
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: T + 3600,
          on: true,
          image: "logo",
          details: "artist",
          layout: "inline",
          branding: false,
          activityType: "listening",
          customStatus: "",
          broken: true,
          createdAt: T - 100,
        }),
      ],
    ],
  ];

  expect(await repo.findLink(7)).toEqual({
    userId: 7,
    discordId: "discord-7",
    name: "edi",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: T + 3600,
    on: true,
    image: "logo",
    details: "artist",
    layout: "inline",
    branding: false,
    activityType: "listening",
    customStatus: "",
    broken: true,
    createdAt: T - 100,
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('from "discord_rich_presence"');
  expect(state.queries[0]!.sql).not.toContain('join "users"');
  expect(state.queries[0]!.params).toEqual([7]);
});

test("findLinkStatus reads preferences without the grant tokens", async () => {
  state.rows = [[["discord-7", "edi", true, false, T, "logo", "artist", "inline", false, "playing", "vibing"]]];
  expect(await repo.findLinkStatus(7)).toEqual({
    discordId: "discord-7",
    name: "edi",
    on: true,
    broken: false,
    createdAt: T,
    image: "logo",
    details: "artist",
    layout: "inline",
    branding: false,
    activityType: "playing",
    customStatus: "vibing",
  });
  expect(state.queries[0]!.sql).not.toContain("token");
  expect(state.queries[0]!.params).toEqual([7]);
});

test("a bot relink cannot replace a different Discord account or reset the on/off setting", async () => {
  const saved = await repo.saveLink(
    {
      userId: 7,
      discordId: "discord-7",
      accessToken: "sealed-access",
      refreshToken: "sealed-refresh",
      expiresAt: T + 3600,
      createdAt: T,
    },
    true
  );
  expect(saved).toBe(false);
  const [query] = state.queries;
  expect(query!.sql).toContain('where "discord_rich_presence"."discord_id" =');
  expect(query!.sql).not.toContain('"on" =');
});

test("findLink returns null when the user has no grant", async () => {
  expect(await repo.findLink(8)).toBeNull();
  expect(state.queries).toHaveLength(1);
});

test("saveLink upserts only the grant fields", async () => {
  await repo.saveLink({
    userId: 7,
    discordId: "discord-7",
    name: "edi",
    accessToken: "sealed-access",
    refreshToken: "sealed-refresh",
    expiresAt: T + 3600,
    on: true,
    broken: false,
    createdAt: T,
  });

  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "discord_rich_presence"');
  expect(query!.sql).toContain('on conflict ("user_id") do update set');
  expect(query!.sql).toContain("default, default, default, default, default, default");
  expect(query!.params).toEqual([
    7,
    "discord-7",
    "edi",
    "sealed-access",
    "sealed-refresh",
    T + 3600,
    true,
    false,
    T,
    "discord-7",
    "edi",
    "sealed-access",
    "sealed-refresh",
    T + 3600,
    true,
    false,
    T,
  ]);
});

test("updateLink returns the changed grant", async () => {
  state.rows = [
    [
      valuesOf(discordRichPresence, {
        userId: 7,
        discordId: "discord-7",
        name: "edi",
        on: false,
        image: "logo",
        broken: false,
        createdAt: T,
      }),
    ],
  ];

  expect(await repo.updateLink(7, { on: false, image: "logo" })).toMatchObject({
    userId: 7,
    discordId: "discord-7",
    name: "edi",
    on: false,
    image: "logo",
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('update "discord_rich_presence"');
  expect(query!.sql).toContain('"discord_rich_presence"."user_id" =');
  expect(query!.sql).toContain("returning");
  expect(query!.params).toEqual([false, "logo", 7]);
});

test("updateLink returns null when there was no grant", async () => {
  state.rows = [[]];

  expect(await repo.updateLink(7, { broken: true })).toBeNull();
});

test("dropLink deletes the grant for one user", async () => {
  await repo.dropLink(7);

  const [query] = state.queries;
  expect(query!.sql).toContain('delete from "discord_rich_presence"');
  expect(query!.params).toEqual([7]);
});

test("playingLinks joins the current track and keeps only active, connected listeners", async () => {
  state.rows = [
    [
      [
        ...valuesOf(discordRichPresence, {
          userId: 7,
          discordId: "discord-7",
          name: "edi",
          on: true,
          broken: false,
          image: "album",
          details: "trackArtist",
          layout: "stacked",
          branding: true,
          activityType: "listening",
          customStatus: "",
          createdAt: T,
        }),
        42,
        "Song",
        180,
        "Artist",
        "Album",
        "cover",
        T - 30,
      ],
    ],
  ];

  const rows = await repo.playingLinks(7);

  expect(rows).toEqual([
    {
      link: {
        userId: 7,
        discordId: "discord-7",
        name: "edi",
        accessToken: "",
        refreshToken: "",
        expiresAt: 0,
        on: true,
        image: "album",
        details: "trackArtist",
        layout: "stacked",
        branding: true,
        activityType: "listening",
        customStatus: "",
        broken: false,
        createdAt: T,
      },
      playing: {
        trackId: 42,
        title: "Song",
        duration: 180,
        artist: "Artist",
        album: "Album",
        image: "cover",
        startedAt: T - 30,
      },
    },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "now_playing"');
  expect(query!.sql).toContain('inner join "discord_rich_presence"');
  expect(query!.sql).toContain('inner join "users"');
  expect(query!.sql).toContain('inner join "tracks"');
  expect(query!.sql).toContain('inner join "artists"');
  expect(query!.sql).toContain('left join "albums"');
  expect(query!.sql).toContain('left join "albums" "track_album"');
  expect(query!.sql).toContain("COALESCE");
  expect(query!.sql).toContain('"now_playing"."expires_at" >');
  expect(query!.sql).toContain('"discord_rich_presence"."on" =');
  expect(query!.sql).toContain('"discord_rich_presence"."broken" =');
  expect(query!.sql).toContain('"users"."banned" =');
  expect(query!.params).toEqual([7, T, true, false, false]);
});

test("playingLinks without a user scans every active listener", async () => {
  await repo.playingLinks();

  const [query] = state.queries;
  expect(query!.sql).not.toContain('"now_playing"."user_id" =');
  expect(query!.params).toEqual([T, true, false, false]);
});

test("playingLink reads only the first row for a user", async () => {
  await repo.playingLink(7);

  const [query] = state.queries;
  expect(query!.sql).toContain('"now_playing"."user_id" =');
  expect(query!.sql).toContain("limit");
  expect(query!.params).toEqual([7, T, true, false, false, 1]);
});

test("the current track's album is preferred over its track album", () => {
  const query = repo.playingLinks(7).toSQL();

  const coalesce = query.sql.slice(
    query.sql.indexOf("COALESCE"),
    query.sql.indexOf(")", query.sql.indexOf("COALESCE"))
  );
  expect(coalesce.indexOf('"albums"."image_id"')).toBeLessThan(coalesce.indexOf('"track_album"."image_id"'));
  expect(coalesce).toContain('"artists"."image_id"');
  expect(query.params).toEqual([7, T, true, false, false]);
});

test("nowPlaying timestamps and albums are selected", () => {
  const query = repo.playingLinks(7).toSQL();

  expect(query.sql).toContain('"now_playing"."started_at"');
  expect(query.sql).toContain('"albums"."image_id"');
  expect(query.sql).toContain('"artists"."image_id"');
  expect(query.sql).toContain('"tracks"."album_id"');
});
