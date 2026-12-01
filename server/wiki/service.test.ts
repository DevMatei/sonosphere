import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { WikiVersion } from "../../shared/wiki";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const revision: WikiVersion = { content: "Saved text", version: 2, createdAt: 100, author: "member" };

const state = {
  staff: false,
  locked: false,
  result: revision as WikiVersion | "locked" | "conflict",
  calls: [] as string[],
  saved: [] as unknown[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: null, actor: null }),
  impersonating: () => false,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: () => state.staff,
  isAdmin: () => state.staff,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./repo", () => ({
  wikiLock: async (type: string, id: number) => {
    state.calls.push(`lock:${type}:${id}`);
    return state.locked
      ? { itemType: type, itemId: id, lockedById: 2, lockedBy: "moderator", reason: "Edit war", createdAt: 100 }
      : null;
  },
  addWikiVersion: async (...args: unknown[]) => {
    state.calls.push("add");
    state.saved = args;
    return state.result;
  },
}));

const { edit } = await import("./service");

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { status?: number; key?: string };
  }
  throw new Error("Expected the edit to fail");
};

beforeEach(() => {
  state.staff = false;
  state.locked = false;
  state.result = revision;
  state.calls = [];
  state.saved = [];
});

test("an edit saves trimmed content with its base version", async () => {
  expect(await edit(member, "artist", 7, "  Saved text  ", 1)).toEqual(revision);

  expect(state.calls).toEqual(["lock:artist:7", "add"]);
  expect(state.saved).toEqual(["artist", 7, "Saved text", 7, 1, false]);
});

test("an edit caps content at 20000 characters", async () => {
  await edit(member, "artist", 7, "x".repeat(20_005), 0);

  expect((state.saved[2] as string).length).toBe(20_000);
});

test("an edit accepts exactly ten characters after trimming", async () => {
  await edit(member, "artist", 7, "  1234567890  ", 0);

  expect(state.saved[2]).toBe("1234567890");
});

test("an edit rejects content shorter than ten characters before touching the wiki", async () => {
  const error = await failure(edit(member, "artist", 7, "   nine   ", 0));

  expect(error.status).toBe(400);
  expect(error.key).toBe("wikiTextNeedsLeast10");
  expect(state.calls).toEqual([]);
});

test.each([undefined, null, -1, 1.5, "3"])("an edit rejects an invalid base version (%p)", async (base) => {
  const error = await failure(edit(member, "artist", 7, "Valid content", base));

  expect(error.status).toBe(400);
  expect(error.key).toBe("wikiBaseVersionRequired");
  expect(state.calls).toEqual([]);
});

test("a non-staff edit is refused while the item is locked", async () => {
  state.locked = true;

  const error = await failure(edit(member, "artist", 7, "Valid content", 0));

  expect(error.status).toBe(403);
  expect(error.key).toBe("wikiLockedByModerator");
  expect(state.calls).toEqual(["lock:artist:7"]);
});

test("a staff edit skips the lock check and passes the staff flag", async () => {
  state.staff = true;
  state.locked = true;

  expect(
    await edit(
      { ...member, access: { owner: false, roles: [], permissions: ["content.manage"] } },
      "artist",
      7,
      "Valid content",
      0
    )
  ).toEqual(revision);

  expect(state.calls).toEqual(["add"]);
  expect(state.saved).toEqual(["artist", 7, "Valid content", 7, 0, true]);
});

test("a lock discovered inside the write is still refused", async () => {
  state.staff = true;
  state.result = "locked";

  const error = await failure(edit(member, "artist", 7, "Valid content", 0));

  expect(error.status).toBe(403);
  expect(error.key).toBe("wikiLockedByModerator");
});

test("a concurrent edit is reported as a conflict", async () => {
  state.result = "conflict";

  const error = await failure(edit(member, "artist", 7, "Valid content", 0));

  expect(error.status).toBe(409);
  expect(error.key).toBe("wikiChangedWhileEditing");
});
