import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { PageRef } from "../../shared/admin";

const moderator = {
  id: 7,
  username: "moderator",
  banned: false,
  suspended: false,
  role: "moderator",
  isAdmin: true,
} as Viewer;
const member = { ...moderator, id: 8, username: "member", role: "user", isAdmin: false } as Viewer;

const page: PageRef = { label: "Artist", link: "/music/artist" };

const state = {
  user: moderator as Viewer | null,
  actor: moderator as Viewer | null,
  rows: [] as Record<string, unknown>[],
  count: 0,
  target: null as Record<string, unknown> | null,
  page: page as PageRef | null,
  wikiExists: true,
  isWiki: true,
  revision: null as Record<string, unknown> | null,
  top: 0,
  lock: null as Record<string, unknown> | null,
  addResult: {} as unknown,
  locks: [] as Record<string, unknown>[],
  calls: [] as unknown[][],
  audits: [] as unknown[][],
  removed: null as Record<string, unknown> | null,
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin && u.role !== "moderator",
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({
  audit: async (...args: unknown[]) => {
    state.audits.push(args);
  },
}));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../wiki/repo", () => ({
  addWikiVersion: async (...args: unknown[]) => {
    state.calls.push(["add", ...args]);
    return state.addResult;
  },
  wikiLock: async () => state.lock,
}));
mock.module("../moderation/repo", () => ({
  pageOf: async (...args: unknown[]) => {
    state.calls.push(["page", ...args]);
    return state.page;
  },
  pagesOf: async (targets: { type: string; id: number }[]) => {
    for (const { type, id } of targets) state.calls.push(["page", type, id]);
    const pages = new Map<string, PageRef>();
    if (state.page) for (const { type, id } of targets) pages.set(`${type}:${id}`, state.page);
    return pages;
  },
  reportTarget: async (...args: unknown[]) => {
    state.calls.push(["target", ...args]);
    return state.target;
  },
}));
mock.module("./content.repo", () => ({
  shoutRows: async (...args: unknown[]) => {
    state.calls.push(["shoutRows", ...args]);
    return { rows: state.rows, total: state.count };
  },
  journalRows: async (...args: unknown[]) => {
    state.calls.push(["journalRows", ...args]);
    return { rows: state.rows, total: state.count };
  },
  wikiRows: async (...args: unknown[]) => {
    state.calls.push(["wikiRows", ...args]);
    return { rows: state.rows, total: state.count };
  },
  removeContent: async (...args: unknown[]) => {
    state.calls.push(["remove", ...args]);
    const entry = args[4] as (closed: number) => Record<string, unknown>;
    state.removed = entry(4);
  },
  isWikiType: () => state.isWiki,
  wikiItemExists: async () => state.wikiExists,
  wikiVersions: async (...args: unknown[]) => {
    state.calls.push(["versions", ...args]);
    return [];
  },
  wikiRevision: async (...args: unknown[]) => {
    state.calls.push(["revision", ...args]);
    return state.revision;
  },
  topVersion: async (...args: unknown[]) => {
    state.calls.push(["top", ...args]);
    return state.top;
  },
  lockWiki: async (...args: unknown[]) => {
    state.calls.push(["lock", ...args]);
  },
  unlockWiki: async (...args: unknown[]) => {
    state.calls.push(["unlock", ...args]);
  },
  lockRows: async () => state.locks,
}));

const { router } = await import("./content");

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
  state.user = moderator;
  state.actor = moderator;
  state.rows = [];
  state.count = 0;
  state.target = null;
  state.page = page;
  state.wikiExists = true;
  state.isWiki = true;
  state.revision = null;
  state.top = 0;
  state.lock = null;
  state.addResult = {};
  state.locks = [];
  state.calls = [];
  state.audits = [];
  state.removed = null;
});

test("the content list defaults to shouts and resolves each target page", async () => {
  state.rows = [
    { id: 1, body: "Hello", author: "member", createdAt: 100, targetType: "user", targetId: 9, reports: 2 },
  ];
  state.count = 1;

  const response = await request("/api/admin/content?q=%20hello%20&user=Member&locked=1");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: [
      {
        id: 1,
        body: "Hello",
        author: "member",
        createdAt: 100,
        page,
        targetType: "user",
        reports: 2,
      },
    ],
    total: 1,
    limit: 25,
    page: 1,
    offset: 0,
  });
  expect(state.calls).toEqual([
    ["shoutRows", { author: "Member", term: "hello", locked: true }, { limit: 25, page: 1, offset: 0 }],
    ["page", "user", 9],
  ]);
});

test("journal excerpts stop on a word boundary and link to the journal", async () => {
  state.rows = [
    {
      id: 4,
      title: "A post",
      body: `${"word ".repeat(60)}tail`,
      author: "member",
      createdAt: 100,
      updatedAt: 90,
      comments: 3,
      reports: 1,
    },
  ];
  state.page = { label: "Journal", link: "/journal/4" };

  const response = await request("/api/admin/content?kind=journals&limit=10");
  const body = (await response.json()) as { items: { excerpt: string; link?: string }[] };

  expect(response.status).toBe(200);
  expect(body.items[0]!.excerpt.endsWith("…")).toBe(true);
  expect(body.items[0]!.excerpt).not.toContain("  ");
  expect(body.items[0]!.excerpt.length).toBeLessThanOrEqual(281);
  expect(body.items[0]!.link).toBe("/journal/4");
  expect(state.calls[0]![0]).toBe("journalRows");
});

test("the wiki list marks the latest revision and its page", async () => {
  state.rows = [
    {
      id: 5,
      itemType: "artist",
      itemId: 3,
      version: 2,
      latest: true,
      content: "Some words",
      author: null,
      createdAt: 100,
      locked: true,
      reports: 0,
    },
  ];
  state.locks = [{ type: "artist", id: 3, by: null, reason: "Edit war", at: 100 }];

  const response = await request("/api/admin/content?kind=wikis");
  const body = (await response.json()) as { items: Record<string, unknown>[] };

  expect(response.status).toBe(200);
  expect(body.items[0]).toMatchObject({ latest: true, locked: true, excerpt: "Some words", reports: 0 });
  expect(state.calls).toContainEqual(["page", "artist", 3]);
});

test("an unknown content kind is refused without querying", async () => {
  const response = await request("/api/admin/content?kind=events");

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Unknown content kind" });
  expect(state.calls).toEqual([]);
});

test("deleting reported content closes its reports and records an audit entry", async () => {
  state.target = {
    author: "member",
    authorId: 9,
    where: "a shout",
    text: "Bad words",
    link: "/x",
  };

  const response = await request("/api/admin/content/delete", "POST", {
    kind: "shout",
    id: 12,
    note: "  abusive  ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls[0]).toEqual(["target", "shout", 12]);
  const removal = state.calls.find((call) => call[0] === "remove")!;
  expect(removal.slice(1, 6)).toEqual(["shout", 12, moderator, "abusive", expect.any(Function)]);
  expect(state.removed).toEqual({
    action: "shout.delete",
    targetType: "shout",
    targetId: 12,
    label: "a shout by member",
    subjectId: 9,
    note: "abusive",
    data: { text: "Bad words", closedReports: 4 },
  });
});

test("deleting something that is already gone is a 404", async () => {
  const response = await request("/api/admin/content/delete", "POST", { kind: "journal", id: 4 });

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "That content not found" });
  expect(state.calls).toEqual([["target", "journal", 4]]);
});

test("the wiki history checks the type, the page and the lock", async () => {
  state.lock = { lockedBy: 2, reason: "Edit war", createdAt: 100 };

  const response = await request("/api/admin/wiki?type=artist&id=3");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toEqual({
    type: "artist",
    id: 3,
    page,
    lock: { by: 2, reason: "Edit war", at: 100 },
    versions: [],
  });
  expect(state.calls).toContainEqual(["versions", "artist", 3]);

  state.isWiki = false;
  expect((await request("/api/admin/wiki?type=shout&id=3")).status).toBe(400);

  state.isWiki = true;
  state.wikiExists = false;
  expect((await request("/api/admin/wiki?type=artist&id=3")).status).toBe(404);
});

test("reverting a wiki edits the current version and audits the new number", async () => {
  state.revision = { id: 1, itemType: "artist", itemId: 3, version: 2, content: "Old" };
  state.top = 4;
  state.addResult = {};

  const response = await request("/api/admin/wiki/revert", "POST", { revision: 1, note: "restore" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: 5 });
  expect(state.calls).toContainEqual(["add", "artist", 3, "Old", 7, 4, true]);
  expect(state.audits[0]![1]).toMatchObject({
    action: "wiki.revert",
    targetType: "artist",
    targetId: 3,
    label: "Wiki for Artist",
    note: "restore",
    data: { toVersion: 2, newVersion: 5 },
  });
});

test("reverting the current version or losing a race is refused", async () => {
  state.revision = { id: 1, itemType: "artist", itemId: 3, version: 4, content: "Current" };
  state.top = 4;
  const current = await request("/api/admin/wiki/revert", "POST", { revision: 1 });
  expect(current.status).toBe(400);
  expect(await current.json()).toEqual({ error: "That's already the current version" });

  state.revision = { id: 2, itemType: "artist", itemId: 3, version: 2, content: "Old" };
  state.addResult = "conflict";
  const raced = await request("/api/admin/wiki/revert", "POST", { revision: 2 });
  expect(raced.status).toBe(409);
  expect(state.audits).toEqual([]);
});

test("locking and unlocking a wiki pages the page and writes an audit entry", async () => {
  const locked = await request("/api/admin/wiki/lock", "POST", { type: "artist", id: 3, note: "edit war" });
  expect(locked.status).toBe(200);
  expect(await locked.json()).toEqual({ locked: true });
  expect(state.calls).toContainEqual(["lock", "artist", 3, 7, "edit war"]);
  expect(state.audits[0]![1]).toMatchObject({ action: "wiki.lock", label: "Wiki for Artist" });

  const unlocked = await request("/api/admin/wiki/lock", "POST", { type: "artist", id: 3, locked: false });
  expect(await unlocked.json()).toEqual({ locked: false });
  expect(state.calls).toContainEqual(["unlock", "artist", 3]);
  expect(state.audits[1]![1]).toMatchObject({ action: "wiki.unlock" });
});

test("the lock list resolves each locked page", async () => {
  state.locks = [{ type: "album", id: 4, by: "moderator", reason: "Vandalism", at: 100 }];

  const response = await request("/api/admin/wiki/locks");
  const body = (await response.json()) as { items: Record<string, unknown>[] };

  expect(response.status).toBe(200);
  expect(body.items).toEqual([{ type: "album", id: 4, page, by: "moderator", reason: "Vandalism", at: 100 }]);
  expect(state.calls).toContainEqual(["page", "album", 4]);
});

test("a member cannot read or change moderated content", async () => {
  state.user = member;
  state.actor = member;

  expect((await request("/api/admin/content")).status).toBe(403);
  expect((await request("/api/admin/content/delete", "POST", { kind: "shout", id: 1 })).status).toBe(403);
  expect(state.calls).toEqual([]);
});
