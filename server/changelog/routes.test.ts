import { beforeEach, expect, mock, test } from "bun:test";
import type { ChangelogEntry, ChangelogPost, ChangelogSaved, ChangelogText } from "../../shared/changelog";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const admin = { ...member, id: 1, username: "admin", role: "admin", isAdmin: true } as Viewer;

const state = {
  user: admin as Viewer | null,
  actor: admin as Viewer | null,
  posts: [] as ChangelogPost[],
  total: 0,
  post: null as ChangelogPost | null,
  saved: null as ChangelogSaved | null,
  history: [] as ChangelogEntry[],
  historyFails: false,
  calls: [] as string[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
  configAdminIds: async () => [],
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("./history", () => ({
  getHistory: async () => {
    if (state.historyFails) throw new Error("git failed");
    return state.history;
  },
}));
mock.module("./repo", () => ({
  posts: async (limit: number, offset: number) => {
    state.calls.push(`posts:${limit}:${offset}`);
    return state.posts;
  },
  postCount: async () => {
    state.calls.push("count");
    return state.total;
  },
  findPost: async (id: number) => {
    state.calls.push(`find:${id}`);
    return state.post;
  },
  savePost: async (actor: Viewer, text: ChangelogText, id?: number) => {
    state.calls.push(`save:${id ?? "new"}:${actor.username}:${text.title}`);
    return state.saved;
  },
  deletePost: async (actor: Viewer, post: ChangelogPost, note: string) => {
    state.calls.push(`delete:${actor.username}:${post.id}:${note}`);
  },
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

const post: ChangelogPost = {
  id: 4,
  title: "Release notes",
  body: "A long enough changelog body.",
  author: "admin",
  editor: "admin",
  createdAt: 100,
  updatedAt: 100,
};

const historyEntries = (count: number): ChangelogEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    hash: `hash-${i}`,
    subject: `Commit ${i}`,
    committedAt: "2026-01-01T00:00:00Z",
    author: "Ada",
    additions: i,
    deletions: 0,
  }));

beforeEach(() => {
  state.user = admin;
  state.actor = admin;
  state.posts = [];
  state.total = 0;
  state.post = null;
  state.saved = null;
  state.history = [];
  state.historyFails = false;
  state.calls = [];
});

test("the public list uses the requested paging and returns the total", async () => {
  state.posts = [post];
  state.total = 42;

  const response = await request("/api/changelog?limit=5&page=2");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [post], total: 42, limit: 5 });
  expect(state.calls).toEqual(["posts:5:5", "count"]);
});

test("the commit list returns at most thirty entries", async () => {
  state.history = historyEntries(31);

  const response = await request("/api/admin/changelog/commits");
  const body = (await response.json()) as { items: ChangelogEntry[] };

  expect(response.status).toBe(200);
  expect(body.items).toHaveLength(30);
  expect(body.items[0]!.hash).toBe("hash-0");
  expect(body.items[29]!.hash).toBe("hash-29");
});

test("a failed history read reports that the changelog is unavailable", async () => {
  state.historyFails = true;
  const logged = console.error;
  console.error = () => {};
  try {
    const response = await request("/api/admin/changelog/commits");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Changelog is unavailable. Please try again later." });
  } finally {
    console.error = logged;
  }
});

test("an admin can read a post but a malformed id is refused", async () => {
  state.post = post;
  const found = await request("/api/admin/changelog/4");
  expect(found.status).toBe(200);
  expect(await found.json()).toEqual(post);
  expect(state.calls).toEqual(["find:4"]);

  state.calls = [];
  const invalid = await request("/api/admin/changelog/not-a-number");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "Invalid post" });
  expect(state.calls).toEqual([]);
});

test("a missing post returns 404", async () => {
  const response = await request("/api/admin/changelog/99");

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Changelog post not found" });
  expect(state.calls).toEqual(["find:99"]);
});

test("a member cannot use the admin changelog routes", async () => {
  state.user = member;
  state.actor = member;

  const response = await request("/api/admin/changelog/4");

  expect(response.status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("creating a post trims the title and saves it as the acting account", async () => {
  state.saved = { id: 9 };

  const response = await request("/api/admin/changelog", "POST", {
    title: "  Release notes  ",
    body: "A long enough changelog body.",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 9 });
  expect(state.calls).toEqual(["save:new:admin:Release notes"]);
});

test("creating a post rejects a body that is too short without saving", async () => {
  const response = await request("/api/admin/changelog", "POST", { title: "Release notes", body: "Too short" });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Posts need between 10 and 20,000 characters" });
  expect(state.calls).toEqual([]);
});

test("updating a missing post returns 404", async () => {
  const response = await request("/api/admin/changelog/4", "PATCH", {
    title: "Release notes",
    body: "A long enough changelog body.",
  });

  expect(response.status).toBe(404);
  expect(state.calls).toEqual(["save:4:admin:Release notes"]);
});

test("deleting a post records the supplied note", async () => {
  state.post = post;

  const response = await request("/api/admin/changelog/4/delete", "POST", { note: "  outdated  " });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["find:4", "delete:admin:4:outdated"]);
});

test("deleting a missing post does not run the delete", async () => {
  const response = await request("/api/admin/changelog/4/delete", "POST", {});

  expect(response.status).toBe(404);
  expect(state.calls).toEqual(["find:4"]);
});
