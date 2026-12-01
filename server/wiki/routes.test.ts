import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { WikiHistory, WikiRevision, WikiVersion } from "../../shared/wiki";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const saved: WikiVersion = { content: "Saved text", version: 2, createdAt: 100, author: "member" };

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  itemError: null as Error | null,
  page: [] as WikiRevision[],
  locked: false,
  editError: null as Error | null,
  limitError: null as Error | null,
  calls: [] as string[],
  history: [] as unknown[],
  limited: [] as unknown[],
  edited: [] as unknown[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../catalog/service", () => ({
  requireItem: async (type: unknown, id: unknown, allowed: readonly string[]) => {
    state.calls.push(`item:${type}:${id}:${allowed.join(",")}`);
    if (state.itemError) throw state.itemError;
    return { type: type as string, row: { id: Number(id) } };
  },
}));
mock.module("../trust/service", () => ({
  limit: async (...args: unknown[]) => {
    state.calls.push("limit");
    state.limited = args;
    if (state.limitError) throw state.limitError;
  },
}));
mock.module("./repo", () => ({
  wikiHistory: async (...args: unknown[]) => {
    state.calls.push("history");
    state.history = args;
    return state.page;
  },
  wikiLock: async (type: string, id: number) => {
    state.calls.push(`lock:${type}:${id}`);
    return state.locked
      ? { itemType: type, itemId: id, lockedById: 2, lockedBy: "moderator", reason: "Edit war", createdAt: 100 }
      : null;
  },
}));
mock.module("./service", () => ({
  edit: async (...args: unknown[]) => {
    state.calls.push("edit");
    state.edited = args;
    if (state.editError) throw state.editError;
    return saved;
  },
  restore: async (...args: unknown[]) => {
    state.calls.push("restore");
    state.edited = args;
    return saved;
  },
}));

const { HttpError } = await import("../http");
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

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.itemError = null;
  state.page = [];
  state.locked = false;
  state.editError = null;
  state.limitError = null;
  state.calls = [];
  state.history = [];
  state.limited = [];
  state.edited = [];
});

test("the history route returns one page and says whether older versions exist", async () => {
  state.page = Array.from({ length: 51 }, (_, index) => ({
    id: 100 - index,
    version: 100 - index,
    content: `Version ${100 - index}`,
    createdAt: 1_000 - index,
    author: "member",
  }));
  state.locked = true;

  const response = await request("/api/wiki?type=artist&id=3&before=120");

  expect(response.status).toBe(200);
  const body = (await response.json()) as WikiHistory;
  expect(body.versions).toHaveLength(50);
  expect(body.versions[0]).toEqual(state.page[0]);
  expect(body.locked).toBe(true);
  expect(body.more).toBe(true);
  expect(state.calls).toEqual(["item:artist:3:artist,album,track,tag", "history", "lock:artist:3"]);
  expect(state.history).toEqual(["artist", 3, 51, 120]);
});

test("the history route reports a short page and ignores a malformed before", async () => {
  state.page = [{ id: 9, version: 4, content: "Last", createdAt: 100, author: null }];

  const response = await request("/api/wiki?type=artist&id=3&before=soon");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ versions: state.page, locked: false, more: false });
  expect(state.history).toEqual(["artist", 3, 51, undefined]);
});

test("the history route propagates an item lookup failure without querying the wiki", async () => {
  state.itemError = new HttpError(404, "itemNotFound");

  const response = await request("/api/wiki?type=artist&id=3");

  expect(response.status).toBe(404);
  expect(state.calls).toEqual(["item:artist:3:artist,album,track,tag"]);
});

test("a verified member can save a wiki edit", async () => {
  const response = await request("/api/wiki", "POST", {
    type: "album",
    id: 9,
    content: "Hello wiki",
    base: 4,
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ wiki: saved });
  expect(state.calls).toEqual(["limit", "item:album:9:artist,album,track,tag", "edit"]);
  expect(state.limited).toEqual([member, "wiki:7", 30, 3600, "tooManyWikiEdits"]);
  expect(state.edited).toEqual([member, "album", 9, "Hello wiki", 4]);
});

test("a restore passes the selected version and base through the wiki write limit", async () => {
  const response = await request("/api/wiki/restore", "POST", { type: "album", id: 9, version: 2, base: 4 });

  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["limit", "item:album:9:artist,album,track,tag", "restore"]);
  expect(state.limited).toEqual([member, "wiki:7", 30, 3600, "tooManyWikiEdits"]);
  expect(state.edited).toEqual([member, "album", 9, 2, 4]);
});

test("a restore uses the effective viewer's wiki permission when impersonating", async () => {
  state.user = { ...member, access: { owner: false, roles: [], permissions: [] } };
  state.actor = { ...member, id: 8, isAdmin: true };

  const response = await request("/api/wiki/restore", "POST", { type: "album", id: 9, version: 2, base: 4 });

  expect(response.status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("anonymous and unverified members cannot save", async () => {
  state.user = null;
  state.actor = null;
  expect((await request("/api/wiki", "POST", { type: "artist", id: 3 })).status).toBe(401);
  expect(state.calls).toEqual([]);

  state.user = { ...member, emailVerifiedAt: null } as Viewer;
  state.actor = state.user;
  expect((await request("/api/wiki", "POST", { type: "artist", id: 3 })).status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("a suspended member cannot save", async () => {
  state.user = { ...member, suspended: true } as Viewer;
  state.actor = state.user;

  const response = await request("/api/wiki", "POST", { type: "artist", id: 3 });

  expect(response.status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("the edit limit is applied before the item lookup", async () => {
  state.limitError = new HttpError(429, "tooManyWikiEdits");

  const response = await request("/api/wiki", "POST", { type: "artist", id: 3 });

  expect(response.status).toBe(429);
  expect(state.calls).toEqual(["limit"]);
});

test("an edit failure is returned without wrapping it", async () => {
  state.editError = new HttpError(409, "wikiChangedWhileEditing");

  const response = await request("/api/wiki", "POST", {
    type: "artist",
    id: 3,
    content: "Hello wiki",
    base: 2,
  });

  expect(response.status).toBe(409);
  expect(state.calls).toEqual(["limit", "item:artist:3:artist,album,track,tag", "edit"]);
});
