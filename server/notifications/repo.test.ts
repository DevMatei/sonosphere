import { expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

const state = {
  queries: [] as string[],
  mail: undefined as Promise<void> | undefined,
  enrichment: undefined as Promise<void> | undefined,
};

const db = drizzle(async (sql) => {
  state.queries.push(sql);
  if (sql.startsWith('insert into "notifications"')) return { rows: [[1, 7, "follow", 8, null, "{}", false, 100]] };
  if (sql.startsWith("select ")) {
    await state.enrichment;
    return { rows: [] };
  }
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({ db }));
mock.module("../realtime", () => ({ push: () => {} }));
mock.module("./email", () => ({ mailNotice: () => (state.mail ??= new Promise(() => {})) }));
mock.module("../auth/repo", () => ({ unreadCount: async () => 0 }));

const { shape, notify } = await import("./repo");

const row = {
  id: 1,
  type: "follow",
  data: '{"body":"hello"}',
  read: false,
  createdAt: 100,
  actorId: 7,
  username: "alice",
  image: null,
  owner: null,
  showCosmetics: true,
  usernameFont: "default",
  profileAccent: null,
  profileAccentEnd: null,
};

test("shape parses data once and merges the owner", () => {
  expect(shape({ ...row, owner: "bob" }).data).toEqual({ body: "hello", owner: "bob" });
});

test("shape tolerates malformed data", () => {
  expect(shape({ ...row, data: "not json" }).data).toEqual({});
  expect(shape({ ...row, data: "null", owner: "bob" }).data).toEqual({ owner: "bob" });
});

test("notify persists the notification without waiting for enrichment or mail", async () => {
  state.mail = new Promise(() => {});
  state.enrichment = new Promise(() => {});
  const result = await Promise.race([
    notify(7, "follow", 8, {}, true).then(() => "sent"),
    Bun.sleep(100).then(() => "waited"),
  ]);
  expect(result).toBe("sent");
  expect(state.queries[0]?.startsWith('insert into "notifications"')).toBe(true);
});
