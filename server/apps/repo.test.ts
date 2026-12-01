import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";
import { digest } from "../util";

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

test("appsOf lists only the owner's applications, newest first", async () => {
  state.rows = [[[4, "Player", "Listens", "key", "secret", "https://example.com/cb", 100]]];

  expect(await repo.appsOf(7)).toEqual([
    {
      id: 4,
      name: "Player",
      description: "Listens",
      apiKey: "key",
      secret: "secret",
      callbackUrl: "https://example.com/cb",
      createdAt: 100,
    },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "api_apps"');
  expect(query!.sql).toContain('"api_apps"."user_id" =');
  expect(query!.sql).toContain('order by "api_apps"."id" desc');
  expect(query!.params).toEqual([7]);
});

test("sessionsOf joins the application name and scopes sessions to the owner", async () => {
  state.rows = [[["digest", "Player", "Kitchen", 10, null]]];

  expect(await repo.sessionsOf(7)).toEqual([
    { key: "digest", app: "Player", label: "Kitchen", createdAt: 10, lastUsedAt: null },
  ]);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "api_sessions"');
  expect(query!.sql).toContain('inner join "api_apps"');
  expect(query!.sql).toContain('"api_sessions"."user_id" =');
  expect(query!.params).toEqual([7]);
});

test("labelSession matches both the digest and the owner", async () => {
  state.rows = [[["digest"]]];
  expect(await repo.labelSession("digest", 7, "Kitchen")).toBe(true);
  expect(state.queries[0]!.params).toEqual(["Kitchen", "digest", 7]);
  expect(await repo.labelSession("digest", 8, "Kitchen")).toBe(false);
});

test("createApp stores the credentials and creation time", async () => {
  await repo.createApp({
    userId: 7,
    name: "Player",
    description: "Listens",
    apiKey: "key",
    secret: "secret",
    callbackUrl: "",
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "api_apps"');
  expect(query!.params.slice(0, 6)).toEqual([7, "Player", "Listens", "key", "secret", ""]);
  expect(typeof query!.params[6]).toBe("number");
});

test("deleteApp cannot remove another owner's application", async () => {
  await repo.deleteApp(4, 7);

  const [query] = state.queries;
  expect(query!.sql).toContain('delete from "api_apps"');
  expect(query!.sql).toContain('"api_apps"."id" =');
  expect(query!.sql).toContain('"api_apps"."user_id" =');
  expect(query!.params).toEqual([4, 7]);
});

test("setCallback only updates the owner's application", async () => {
  await repo.setCallback(4, 7, "https://example.com/cb");

  const [query] = state.queries;
  expect(query!.sql).toContain('update "api_apps"');
  expect(query!.sql).toContain('"api_apps"."user_id" =');
  expect(query!.params).toEqual(["https://example.com/cb", 4, 7]);
});

test("revokeSession matches the stored digest and owner", async () => {
  await repo.revokeSession("stored-digest", 7);

  const [query] = state.queries;
  expect(query!.sql).toContain('delete from "api_sessions"');
  expect(query!.sql).toContain('"api_sessions"."key" =');
  expect(query!.params).toEqual(["stored-digest", 7]);
});

test("appByKey reads the public application details with a default owner", async () => {
  state.rows = [[["Player", "Listens", "member", "https://example.com/cb"]]];

  expect(await repo.appByKey("key")).toEqual({
    name: "Player",
    description: "Listens",
    owner: "member",
    callbackUrl: "https://example.com/cb",
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('left join "users"');
  expect(query!.params).toEqual(["key", 1]);
});

test("appByKey returns null for an unknown key", async () => {
  expect(await repo.appByKey("missing")).toBeNull();
});

test("appIdByKey returns the application id or null", async () => {
  state.rows = [[[3]]];
  expect(await repo.appIdByKey("key")).toBe(3);

  state.rows = [];
  expect(await repo.appIdByKey("missing")).toBeNull();
});

test("createApprovedToken stores only the token digest", async () => {
  await repo.createApprovedToken("real-token", 3, 7);

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "api_tokens"');
  expect(query!.params[0]).toBe(digest("real-token"));
  expect(query!.params.slice(1, 3)).toEqual([3, 7]);
});

test("approveToken accepts a recently requested token for the key's application", async () => {
  state.rows = [[[digest("real-token")]]];

  expect(await repo.approveToken("real-token", "api-key", 7, 1000)).toBe(true);

  const [query] = state.queries;
  expect(query!.sql).toContain('update "api_tokens"');
  expect(query!.sql).toContain('"api_tokens"."user_id" is null');
  expect(query!.sql).toContain('from "api_apps"');
  expect(query!.params).toEqual([7, digest("real-token"), "api-key", 1000]);
});

test("approveToken reports when no token matched or was already approved", async () => {
  expect(await repo.approveToken("real-token", "api-key", 7, 1000)).toBe(false);
  expect(state.queries[0]!.params).toEqual([7, digest("real-token"), "api-key", 1000]);
});
