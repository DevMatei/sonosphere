import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { COSMETICS, type EquippedCosmetic } from "../../shared/cosmetics";
import type { Tx } from "../db/client";
import type { Viewer } from "../http";
import { tr } from "../i18n";

type Query = { sql: string; params: unknown[] };
type Audit = {
  actor: { id: number | null; username: string };
  action: string;
  targetType?: string;
  targetId?: number | null;
  subjectId?: number | null;
  label?: string;
  note?: string;
  data?: object;
};

const member = {
  id: 7,
  username: "member",
  showCosmetics: true,
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", role: "admin", isAdmin: true } as Viewer;
const target = { ...member, id: 9, username: "target" } as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  foundUser: target as Viewer | null,
  owned: [] as string[],
  equipped: [] as EquippedCosmetic[],
  enabled: new Map<string, boolean>(),
  queries: [] as Query[],
  audits: [] as Audit[],
  lookups: [] as string[],
  invalidated: [] as number[],
};

const tx = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  if (sql.startsWith('select "cosmetic_id" from "user_cosmetics"')) return { rows: state.owned.map((id) => [id]) };
  if (sql.startsWith("select coalesce(json_agg")) return { rows: [[state.equipped]] };
  if (sql.startsWith('update "users"')) return { rows: [] };
  if (sql.startsWith('select "id" from "users"')) return { rows: [[state.user?.id ?? 0]] };
  if (sql.startsWith('select "enabled" from "cosmetics"'))
    return { rows: [[state.enabled.get(String(params[0])) ?? true]] };
  if (
    sql.startsWith('insert into "cosmetics"') ||
    sql.startsWith('insert into "user_cosmetics"') ||
    sql.startsWith('insert into "user_equipped"') ||
    sql.startsWith('delete from "user_cosmetics"') ||
    sql.startsWith('delete from "user_equipped"')
  )
    return { rows: [] };
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (connection: Tx) => Promise<T>): Promise<T> => fn(tx as unknown as Tx),
}));
mock.module("../users/repo", () => ({
  findByName: async (name: string) => {
    state.lookups.push(name);
    return state.foundUser;
  },
}));
mock.module("../site/audit", () => ({
  audit: async () => {},
  auditTx: async (_connection: unknown, actor: Audit["actor"], entry: Omit<Audit, "actor">) => {
    state.audits.push({ actor, ...entry });
  },
  auditManyTx: async (_connection: unknown, actor: Audit["actor"], entries: Omit<Audit, "actor">[]) => {
    for (const entry of entries) state.audits.push({ actor, ...entry });
  },
}));
mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
  invalidateSessionViewer: (userId: number) => state.invalidated.push(userId),
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));

const { router } = await import("./routes");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const query = (prefix: string) => state.queries.find((item) => item.sql.startsWith(prefix));

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.foundUser = target;
  state.owned = [];
  state.equipped = [];
  state.enabled.clear();
  state.queries = [];
  state.audits = [];
  state.lookups = [];
  state.invalidated = [];
});

test("the owner reads owned cosmetics with equipped options and the animation preference", async () => {
  state.owned = ["ears.cat", "missing.item"];
  state.equipped = [{ slot: "accessory", id: "ears.cat", options: { color: "black" } }];

  const response = await request("/api/me/cosmetics");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    owned: [COSMETICS.find((item) => item.id === "ears.cat")],
    equipped: state.equipped,
    showCosmetics: true,
  });
});

test("an anonymous visitor cannot read cosmetics", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/me/cosmetics");

  expect(response.status).toBe(401);
  expect(await errorOf(response)).toBe(tr("en", "errors.needLogin"));
});

test("showCosmetics must be a boolean", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { showCosmetics: "no" });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.chooseWhetherShowAnimations"));
  expect(state.queries).toEqual([]);
});

test("the owner can turn off animated cosmetics", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { showCosmetics: false });

  expect(response.status).toBe(200);
  expect((await response.json()) as { showCosmetics: boolean }).toMatchObject({ showCosmetics: false });
  expect(query('update "users"')!.params).toEqual([false, member.id]);
  expect(state.invalidated).toEqual([member.id]);
});

test("an unknown slot is refused before the database is touched", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { slot: "hat", id: "ears.cat" });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.chooseCosmeticSlot"));
  expect(state.queries).toEqual([]);
});

test("a cosmetic from another slot is refused", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { slot: "frame", id: "ears.cat" });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.chooseCosmetic"));
  expect(query('insert into "user_equipped"')).toBeUndefined();
});

test("a disabled cosmetic cannot be equipped", async () => {
  state.owned = ["ears.cat"];
  state.enabled.set("ears.cat", false);

  const response = await request("/api/me/cosmetics", "PATCH", { slot: "accessory", id: "ears.cat" });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.cosmeticUnavailable"));
});

test("an unowned cosmetic cannot be equipped", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { slot: "accessory", id: "ears.cat" });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.askAdminCosmeticFirst"));
});

test("a color outside the cosmetic palette is refused", async () => {
  state.owned = ["ears.cat"];

  const response = await request("/api/me/cosmetics", "PATCH", {
    slot: "accessory",
    id: "ears.cat",
    color: "chartreuse",
  });

  expect(response.status).toBe(400);
  expect(await errorOf(response)).toBe(tr("en", "errors.chooseAllowedColor"));
});

test("the owner can equip an owned cosmetic with an allowed color", async () => {
  state.owned = ["ears.cat"];
  state.equipped = [{ slot: "accessory", id: "ears.cat", options: { color: "black" } }];

  const response = await request("/api/me/cosmetics", "PATCH", {
    slot: "accessory",
    id: "ears.cat",
    color: "black",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ equipped: state.equipped });
  const insert = query('insert into "user_equipped"')!;
  expect(insert.sql).toContain('on conflict ("user_id","slot") do update');
  expect(insert.params.slice(0, 4)).toEqual([member.id, "accessory", "ears.cat", '{"color":"black"}']);
});

test("a cosmetic without colors stores empty options", async () => {
  state.owned = ["frame.vinyl"];
  state.equipped = [{ slot: "frame", id: "frame.vinyl", options: {} }];

  const response = await request("/api/me/cosmetics", "PATCH", { slot: "frame", id: "frame.vinyl" });

  expect(response.status).toBe(200);
  expect(query('insert into "user_equipped"')!.params.slice(0, 4)).toEqual([member.id, "frame", "frame.vinyl", "{}"]);
});

test("a null id removes the equipped cosmetic from its slot", async () => {
  const response = await request("/api/me/cosmetics", "PATCH", { slot: "frame", id: null });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ equipped: [] });
  expect(query('delete from "user_equipped"')!.params).toEqual([member.id, "frame"]);
});

test("an admin reads a target user's catalog and state", async () => {
  state.user = admin;
  state.actor = admin;
  state.owned = ["ears.cat"];
  state.equipped = [{ slot: "accessory", id: "ears.cat", options: {} }];

  const response = await request("/api/admin/cosmetics?name=target");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    catalog: COSMETICS,
    user: { id: target.id, username: target.username },
    state: {
      owned: [COSMETICS.find((item) => item.id === "ears.cat")],
      equipped: state.equipped,
      showCosmetics: target.showCosmetics,
    },
  });
  expect(state.lookups).toEqual(["target"]);
});

test("cosmetic administration is limited to admins", async () => {
  const list = await request("/api/admin/cosmetics");
  const grant = await request("/api/admin/cosmetics", "POST", {
    username: "target",
    action: "grant",
    ids: ["ears.cat"],
  });

  expect(list.status).toBe(403);
  expect(await errorOf(list)).toBe(tr("en", "errors.staffOnly"));
  expect(grant.status).toBe(403);
  expect(state.queries).toEqual([]);
});

test("an admin request for an unknown username is missing", async () => {
  state.user = admin;
  state.actor = admin;
  state.foundUser = null;

  const response = await request("/api/admin/cosmetics?name=ghost");

  expect(response.status).toBe(404);
  expect(await errorOf(response)).toBe(tr("en", "errors.userNotFound"));
  expect(state.lookups).toEqual(["ghost"]);
});

test("admin grants validate their input before looking up the user", async () => {
  state.user = admin;
  state.actor = admin;
  const tooMany = Array.from({ length: COSMETICS.length + 1 }, () => "ears.cat");
  const cases = [
    [{ username: "", action: "grant", ids: ["ears.cat"] }, tr("en", "errors.chooseUser")],
    [{ username: "x".repeat(101), action: "grant", ids: ["ears.cat"] }, tr("en", "errors.chooseUser")],
    [{ username: "target", action: "take", ids: ["ears.cat"] }, tr("en", "errors.chooseCosmeticAction")],
    [{ username: "target", action: "grant", ids: [] }, tr("en", "errors.tooManyCosmetics", { max: COSMETICS.length })],
    [
      { username: "target", action: "grant", ids: tooMany },
      tr("en", "errors.tooManyCosmetics", { max: COSMETICS.length }),
    ],
    [
      { username: "target", action: "grant", ids: ["ears.cat"], note: "x".repeat(501) },
      tr("en", "errors.notesMustMost500Characters"),
    ],
    [{ username: "target", action: "grant", ids: ["ears.unknown"] }, tr("en", "errors.unknownCosmetic")],
  ] as const;

  for (const [body, error] of cases) {
    const response = await request("/api/admin/cosmetics", "POST", body);
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe(error);
  }
  expect(state.lookups).toEqual([]);
  expect(state.queries).toEqual([]);
});

test("an admin grant seeds the catalog, grants the cosmetic, and audits it", async () => {
  state.user = admin;
  state.actor = admin;

  const response = await request("/api/admin/cosmetics", "POST", {
    username: " target ",
    action: "grant",
    ids: ["ears.cat"],
    note: " gift ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.lookups).toEqual(["target"]);
  expect(state.queries[0]!.sql).toStartWith('insert into "cosmetics"');
  const insert = query('insert into "user_cosmetics"')!;
  expect(insert.sql).toContain('on conflict ("user_id","cosmetic_id") do update');
  expect(insert.sql).toContain('"granted_by" is null');
  expect(insert.params.slice(0, 5)).toEqual([target.id, "ears.cat", expect.any(Number), admin.id, "gift"]);
  expect(insert.params[8]).toBe("invite tier");
  expect(state.audits).toHaveLength(1);
  expect(state.audits[0]).toMatchObject({
    action: "cosmetics.grant",
    targetType: "user",
    targetId: target.id,
    subjectId: target.id,
    label: "target",
    note: "gift",
    data: { cosmeticId: "ears.cat" },
  });
  expect(state.audits[0]!.actor).toMatchObject({ id: admin.id, username: admin.username });
});

test("an admin grant batches every cosmetic and audit into one write", async () => {
  state.user = admin;
  state.actor = admin;

  const response = await request("/api/admin/cosmetics", "POST", {
    username: "target",
    action: "grant",
    ids: ["ears.cat", "frame.vinyl"],
  });

  expect(response.status).toBe(200);
  const inserts = state.queries.filter((item) => item.sql.startsWith('insert into "user_cosmetics"'));
  expect(inserts).toHaveLength(1);
  expect(inserts[0]!.params).toHaveLength(14);
  expect(inserts[0]!.params.slice(0, 5)).toEqual([target.id, "ears.cat", expect.any(Number), admin.id, ""]);
  expect(inserts[0]!.params.slice(5, 10)).toEqual([target.id, "frame.vinyl", expect.any(Number), admin.id, ""]);
  expect(state.audits.map((entry) => entry.data)).toEqual([{ cosmeticId: "ears.cat" }, { cosmeticId: "frame.vinyl" }]);
});

test("an admin apply grants and revokes only the differences from ownership", async () => {
  state.user = admin;
  state.actor = admin;
  state.owned = ["ears.cat", "frame.vinyl"];

  const response = await request("/api/admin/cosmetics", "POST", {
    username: "target",
    action: "apply",
    ids: ["ears.cat", "name.rainbow"],
  });

  expect(response.status).toBe(200);
  const inserts = state.queries.filter((item) => item.sql.startsWith('insert into "user_cosmetics"'));
  expect(inserts).toHaveLength(1);
  expect(inserts[0]!.params.slice(0, 2)).toEqual([target.id, "name.rainbow"]);
  const unequipped = state.queries.filter((item) => item.sql.startsWith('delete from "user_equipped"'));
  const unowned = state.queries.filter((item) => item.sql.startsWith('delete from "user_cosmetics"'));
  expect(unequipped.map((item) => item.params)).toEqual([[target.id, "frame.vinyl"]]);
  expect(unowned.map((item) => item.params)).toEqual([[target.id, "frame.vinyl"]]);
  expect(state.audits.map((entry) => [entry.action, entry.data])).toEqual([
    ["cosmetics.revoke", { cosmeticId: "frame.vinyl" }],
    ["cosmetics.grant", { cosmeticId: "name.rainbow" }],
  ]);
});

test("an admin grant for an unknown user writes nothing", async () => {
  state.user = admin;
  state.actor = admin;
  state.foundUser = null;

  const response = await request("/api/admin/cosmetics", "POST", {
    username: "ghost",
    action: "grant",
    ids: ["ears.cat"],
  });

  expect(response.status).toBe(404);
  expect(await errorOf(response)).toBe(tr("en", "errors.userNotFound"));
  expect(state.queries).toEqual([]);
});
