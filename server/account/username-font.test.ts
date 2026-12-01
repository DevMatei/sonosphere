import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

const state = {
  row: null as unknown[] | null,
  queries: [] as { sql: string; params: unknown[] }[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.startsWith("select coalesce")) return { rows: state.row ? [state.row] : [] };
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({ db: tx, transact: async <T>(fn: (tx: unknown) => Promise<T>) => fn(tx) }));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null, actor: null }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: () => false,
  isAdmin: () => false,
  configAdmins: async () => [],
  configAdminClaims: async () => new Map(),
}));
mock.module("../site/audit", () => ({ audit: async () => {}, auditTx: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  getJson: async () => null,
  setJson: async () => {},
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));

const { router } = await import("./username-font");

const request = (path: string) => router.handle(new Request(`https://sonosphere.test${path}`));

beforeEach(() => {
  state.row = [true, "inter", "#112233", "#445566", [{ slot: "badge", id: "x", options: {} }], false];
  state.queries = [];
});

test("a known listener's appearance is returned by name", async () => {
  const response = await request("/api/user/appearance?name=Member");
  expect(await response.json()).toEqual({
    cosmetics: [{ slot: "badge", id: "x", options: {} }],
    showCosmetics: true,
    usernameFont: "inter",
    profileAccent: "#112233",
    profileAccentEnd: "#445566",
  });
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0]!.sql).toContain('from "username_history"');
  expect(state.queries[0]!.params.slice(0, 2)).toEqual(["member", "member"]);
});

test("unknown and banned listeners have no public appearance", async () => {
  state.row = null;
  expect(await (await request("/api/user/appearance?name=nobody")).json()).toEqual({});
  expect(state.queries).toHaveLength(1);

  state.row = [true, "inter", null, null, [], true];
  expect(await (await request("/api/user/appearance?name=member")).json()).toEqual({});
  expect(state.queries).toHaveLength(2);
});

test("stored values outside the known options fall back safely", async () => {
  state.row = [false, "comic-sans", null, undefined, null, false];
  expect(await (await request("/api/user/appearance?name=member")).json()).toEqual({
    cosmetics: null,
    showCosmetics: false,
    usernameFont: "default",
    profileAccent: null,
    profileAccentEnd: null,
  });
});
