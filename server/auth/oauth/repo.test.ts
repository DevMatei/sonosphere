import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

const state = {
  user: { passwordHash: "" } as { passwordHash: string } | null,
  links: [] as string[],
  events: [] as string[],
};

const tx = drizzle(async (sql) => {
  if (sql.includes("pg_notify")) return { rows: [] };
  if (sql.includes("for update")) {
    state.events.push("lock");
    return { rows: state.user ? [[state.user.passwordHash]] : [] };
  }
  if (sql.startsWith('select "provider" from "oauth_accounts"')) {
    state.events.push("links");
    return { rows: state.links.map((provider) => [provider]) };
  }
  if (sql.startsWith('delete from "oauth_accounts"')) {
    state.events.push("delete");
    return { rows: [] };
  }
  throw new Error(`Unexpected query: ${sql}`);
});

mock.module("../../db/client", () => ({
  db: tx,
  transact: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    state.events.push("begin");
    try {
      const result = await fn(tx);
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
}));

const { unlink } = await import("./repo");

beforeEach(() => {
  state.user = { passwordHash: "" };
  state.links = ["github", "google"];
  state.events = [];
});

test("passwordless accounts keep one login method", async () => {
  expect(await unlink(7, "github")).toBe("ok");
  expect(state.events).toEqual(["begin", "lock", "links", "delete", "commit"]);
  expect(state.links).toEqual(["github", "google"]);
});

test("removing the last passwordless login method is rejected", async () => {
  state.links = ["github"];
  expect(await unlink(7, "github")).toBe("last");
  expect(state.events).toEqual(["begin", "lock", "links", "commit"]);
});

test("password accounts may remove their last provider", async () => {
  state.user = { passwordHash: "hash" };
  state.links = ["github"];
  expect(await unlink(7, "github")).toBe("ok");
});

test("an unconnected provider is reported as missing", async () => {
  expect(await unlink(7, "discord")).toBe("missing");
  expect(state.events).toEqual(["begin", "lock", "links", "commit"]);
});
