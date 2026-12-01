import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { RoleIds } from "./repo";

type Query = { sql: string; params: unknown[] };

const state = {
  queries: [] as Query[],
  discordIds: [] as string[][],
  optins: [] as unknown[][],
  changed: [] as unknown[][],
  watched: [] as unknown[][],
  sent: [] as unknown[][],
  linked: [] as unknown[][],
  meta: [] as unknown[][],
};

const tx = drizzle(async (query, params) => {
  state.queries.push({ sql: query, params });
  if (query.startsWith('select "subject" from "oauth_accounts"')) return { rows: state.discordIds };
  if (query.includes('returning "user_id"')) return { rows: state.changed };
  if (query.startsWith('select "user_id", "last_play_at", "created_at" from "discord_presence"'))
    return { rows: state.optins };
  if (query.includes('"discord_presence"."user_id"')) return { rows: state.watched };
  if (query.startsWith('select "sent_artist", "sent_track" from "scrobbles"')) return { rows: state.sent };
  if (query.includes('"users"."id"')) return { rows: state.linked };
  if (query.startsWith('select "value" from "meta"')) return { rows: state.meta };
  return { rows: [] };
});

mock.module("../db/client", () => ({
  db: tx,
  transact: (job: (conn: typeof tx) => Promise<void>) => job(tx),
  pg: { listen: () => ({ unlisten: async () => {} }) },
}));

const repo = await import("./repo");

beforeEach(() => {
  state.queries = [];
  state.discordIds = [];
  state.optins = [];
  state.changed = [];
  state.watched = [];
  state.sent = [];
  state.linked = [];
  state.meta = [];
});

test("a linked Discord account is read by provider and user", async () => {
  state.discordIds = [["discord-7"]];

  expect(await repo.discordIdOf(7)).toBe("discord-7");
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('"oauth_accounts"."provider" =');
  expect(state.queries[0]!.params).toEqual([7, "discord"]);

  state.discordIds = [];
  expect(await repo.discordIdOf(8)).toBeNull();
});

test("opting in or out notifies the watcher only when a row changes", async () => {
  state.changed = [[7]];
  const before = Math.floor(Date.now() / 1000);
  await repo.setOptin(7, true);
  const after = Math.floor(Date.now() / 1000);

  const insert = state.queries[0]!;
  expect(insert.sql).toContain('insert into "discord_presence"');
  expect(insert.sql).toContain("on conflict do nothing");
  expect(insert.params[0]).toBe(7);
  expect(insert.params[1]).toBeGreaterThanOrEqual(before);
  expect(insert.params[1]).toBeLessThanOrEqual(after);
  expect(state.queries[1]).toEqual({ sql: "select pg_notify($1, $2)", params: ["discord_watched", "7"] });

  await repo.setOptin(7, false);
  const remove = state.queries[2]!;
  expect(remove.sql).toContain('delete from "discord_presence"');
  expect(remove.params).toEqual([7]);
  expect(state.queries[3]).toEqual(state.queries[1]!);

  state.changed = [];
  await repo.setOptin(7, false);
  expect(state.queries).toHaveLength(5);
});

test("an opt-in row is returned with its last play time, or null when absent", async () => {
  state.optins = [[7, 1_700_000_000, 1_600_000_000]];

  expect(await repo.findOptin(7)).toEqual({
    userId: 7,
    lastPlayAt: 1_700_000_000,
    createdAt: 1_600_000_000,
  });
  expect(state.queries[0]!.params).toEqual([7]);

  state.optins = [];
  expect(await repo.findOptin(8)).toBeNull();
});

test("watched listeners are filtered to linked accounts in good standing", async () => {
  state.watched = [["discord-7", 7, true]];

  expect(await repo.watched()).toEqual([{ discordId: "discord-7", userId: 7, spotify: true }]);

  const query = state.queries[0]!;
  expect(query.sql).toContain('inner join "users"');
  expect(query.sql).toContain('inner join "oauth_accounts"');
  expect(query.sql).toContain('left join "spotify_links"');
  expect(query.sql).toContain('"users"."banned" =');
  expect(query.sql).toContain('"users"."suspended" =');
  expect(query.params).toEqual(["discord", false, false]);

  await repo.watched([7, 8]);
  expect(state.queries[1]!.sql).toContain('"discord_presence"."user_id" in (');
  expect(state.queries[1]!.params).toEqual(["discord", false, false, 7, 8]);
});

test("existing sent plays are searched around the play start", async () => {
  state.sent = [["Artist", "Track"]];

  expect(await repo.sentAround(7, 1_000, 240)).toEqual([{ artist: "Artist", track: "Track" }]);

  const query = state.queries[0]!;
  expect(query.sql).toContain('"scrobbles"."played_at" >=');
  expect(query.sql).toContain('"scrobbles"."played_at" <=');
  expect(query.params).toEqual([7, 760, 1240]);
});

test("counting a play stamps the opt-in row", async () => {
  const before = Math.floor(Date.now() / 1000);
  await repo.counted(7);
  const after = Math.floor(Date.now() / 1000);

  const query = state.queries[0]!;
  expect(query.sql).toContain('update "discord_presence"');
  expect(query.sql).toContain('set "last_play_at" =');
  expect(query.params[0]).toBeGreaterThanOrEqual(before);
  expect(query.params[0]).toBeLessThanOrEqual(after);
  expect(query.params[1]).toBe(7);
});

test("linked accounts are mapped from Discord id to user", async () => {
  state.linked = [
    ["discord-7", 7],
    ["discord-8", 8],
  ];

  expect(await repo.linkedAccounts()).toEqual(
    new Map([
      ["discord-7", 7],
      ["discord-8", 8],
    ])
  );

  const query = state.queries[0]!;
  expect(query.sql).toContain('"oauth_accounts"."provider" =');
  expect(query.sql).toContain('"users"."banned" =');
  expect(query.sql).toContain('"users"."suspended" =');
  expect(query.params).toEqual(["discord", false, false]);
});

test("stored role ids are read back, or null before they are configured", async () => {
  expect(await repo.roleIds()).toBeNull();
  expect(state.queries[0]!.params).toEqual(["discord-roles"]);

  const ids: RoleIds = { linked: "linked", tiers: ["t0", "t1"] };
  state.meta = [[JSON.stringify(ids)]];
  expect(await repo.roleIds()).toEqual(ids);
});

test("saving role ids upserts the meta row", async () => {
  const ids: RoleIds = { linked: "linked", tiers: ["t0"] };

  await repo.saveRoleIds(ids);

  const query = state.queries[0]!;
  expect(query.sql).toContain('insert into "meta"');
  expect(query.sql).toContain('on conflict ("key") do update');
  expect(query.params).toEqual(["discord-roles", JSON.stringify(ids), JSON.stringify(ids)]);
});
