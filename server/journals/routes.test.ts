import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { ErrorKey } from "../i18n";
import type { Journal, JournalListing } from "./repo";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;
const unverified = { ...member, emailVerifiedAt: null } as Viewer;
const suspended = { ...member, suspended: true } as Viewer;
const admin = { ...member, id: 1, username: "admin", emailVerifiedAt: null, role: "admin", isAdmin: true } as Viewer;
const reader = { ...member, id: 8, username: "reader" } as Viewer;

const journal: Journal = {
  id: 4,
  userId: 7,
  title: "A post",
  body: "A long enough body.",
  createdAt: 100,
  updatedAt: 110,
};

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  visible: reader,
  hiddenUser: false,
  author: null as { id: number; username: string; banned: boolean } | null,
  hiddenAuthor: false,
  list: { items: [] as (JournalListing & { comments: number })[], total: 0 },
  journal: null as Journal | null,
  comments: 0,
  own: null as Journal | null,
  created: 11,
  limitFails: false,
  throttleWait: 0,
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
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async (key: string, max: number, seconds: number) => {
    state.calls.push(`hits:${key}:${max}:${seconds}`);
    return state.throttleWait;
  },
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../users/service", () => ({
  requireVisibleUser: async (name: string | null, viewer: Viewer | null) => {
    state.calls.push(`visible:${name ?? ""}:${viewer?.id ?? "anon"}`);
    if (state.hiddenUser) missing("userNotFound");
    return state.visible;
  },
  hiddenFrom: (u: { banned: boolean }, viewer: Viewer | null) => {
    state.calls.push(`hidden:${u.banned}:${viewer?.id ?? "anon"}`);
    return state.hiddenAuthor;
  },
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => {
    state.calls.push(`find:${id}`);
    return state.author;
  },
  publicUser: (u: { id: number }) => {
    state.calls.push(`public:${u.id}`);
    return { id: u.id, username: "author", realname: "", country: "", image: null };
  },
}));
mock.module("../trust/service", () => ({
  limit: async (u: Viewer, key: string, max: number, seconds: number, msg?: ErrorKey) => {
    state.calls.push(`limit:${u.id}:${key}:${max}:${seconds}:${msg}`);
    if (state.limitFails) throw new HttpError(429, "tooManyPostsToday", 30);
  },
}));
mock.module("./repo", () => ({
  journalsWithCommentCounts: async (userId: number, limit: number, offset: number) => {
    state.calls.push(`list:${userId}:${limit}:${offset}`);
    return state.list;
  },
  findJournalWithAuthor: async (id: number) => {
    state.calls.push(`journal:${id}`);
    return state.journal && state.author ? { journal: state.journal, author: state.author } : null;
  },
  commentCount: async (id: number) => {
    state.calls.push(`comments:${id}`);
    return state.comments;
  },
  findOwnJournal: async (id: number, userId: number) => {
    state.calls.push(`own:${id}:${userId}`);
    return state.own;
  },
  createJournal: async (userId: number, text: { title: string; body: string }) => {
    state.calls.push(`create:${userId}:${text.title}:${text.body}`);
    return state.created;
  },
  updateJournal: async (id: number, text: { title: string; body: string }) => {
    state.calls.push(`update:${id}:${text.title}:${text.body}`);
  },
  dropJournal: async (id: number) => {
    state.calls.push(`drop:${id}`);
  },
}));

const { HttpError, missing } = await import("../http");
const { router } = await import("./routes");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        "content-type": body ? "application/json" : "text/plain",
        "x-locale": "en",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.visible = reader;
  state.hiddenUser = false;
  state.author = { id: 9, username: "author", banned: false };
  state.hiddenAuthor = false;
  state.list = { items: [], total: 0 };
  state.journal = null;
  state.comments = 0;
  state.own = null;
  state.created = 11;
  state.limitFails = false;
  state.throttleWait = 0;
  state.calls = [];
});

test("the journal list paging, totals and short excerpts come from the requested user", async () => {
  state.list = {
    items: [
      { id: 4, userId: 8, title: "A post", excerpt: "A short body.", createdAt: 100, updatedAt: 110, comments: 2 },
    ],
    total: 7,
  };

  const response = await request("/api/user/journal?name=Reader&limit=5&page=2");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toEqual({
    items: [
      {
        id: 4,
        title: "A post",
        createdAt: 100,
        updatedAt: 110,
        comments: 2,
        excerpt: "A short body.",
      },
    ],
    total: 7,
    limit: 5,
    page: 2,
    offset: 5,
  });
  expect(state.calls).toEqual(["visible:Reader:7", "list:8:5:5"]);
});

test("a long journal excerpt is cut at a word boundary", async () => {
  state.list = {
    items: [
      {
        id: 4,
        userId: 8,
        title: "A post",
        excerpt: `${"word ".repeat(63)}partial tail`,
        createdAt: 100,
        updatedAt: 110,
        comments: 0,
      },
    ],
    total: 1,
  };

  const response = await request("/api/user/journal?name=Reader");
  const body = (await response.json()) as { items: { excerpt: string }[] };

  expect(response.status).toBe(200);
  expect(body.items[0]!.excerpt).toBe(`${"word ".repeat(63).trimEnd()}…`);
  expect(body.items[0]!.excerpt).not.toContain("parti");
});

test("a hidden journal owner is reported as missing", async () => {
  state.hiddenUser = true;

  const response = await request("/api/user/journal?name=Ghost");

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "User not found" });
  expect(state.calls).toEqual(["visible:Ghost:7"]);
});

test("a journal page returns its author and live comment count", async () => {
  state.journal = journal;
  state.comments = 3;

  const response = await request("/api/journal/4");
  const body = (await response.json()) as Record<string, unknown>;

  expect(response.status).toBe(200);
  expect(body).toEqual({
    id: 4,
    title: "A post",
    createdAt: 100,
    updatedAt: 110,
    comments: 3,
    body: "A long enough body.",
    author: { id: 9, username: "author", realname: "", country: "", image: null },
  });
  expect(state.calls).toEqual(["journal:4", "comments:4", "hidden:false:7", "public:9"]);
});

test("a missing journal page does not load an author", async () => {
  const response = await request("/api/journal/99");

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Post not found" });
  expect(state.calls).toEqual(["journal:99", "comments:99"]);
});

test("a journal whose author is gone or hidden is reported as missing", async () => {
  state.journal = journal;
  state.author = null;

  const gone = await request("/api/journal/4");
  expect(gone.status).toBe(404);
  expect(await gone.json()).toEqual({ error: "Post not found" });

  state.calls = [];
  state.author = { id: 9, username: "author", banned: true };
  state.hiddenAuthor = true;

  const hidden = await request("/api/journal/4");
  expect(hidden.status).toBe(404);
  expect(await hidden.json()).toEqual({ error: "Post not found" });
  expect(state.calls).toEqual(["journal:4", "comments:4", "hidden:true:7"]);
});

test("posting cleans the text and counts against the daily allowance", async () => {
  const response = await request("/api/journal", "POST", {
    title: "  My\u0000   post  ",
    body: "  A long enough body.  ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 11 });
  expect(state.calls).toEqual(["limit:7:journal:7:10:86400:tooManyPostsToday", "create:7:My post:A long enough body."]);
});

test("a held title or a short body is refused before saving", async () => {
  const noTitle = await request("/api/journal", "POST", { body: "A long enough body." });
  expect(noTitle.status).toBe(400);
  expect(await noTitle.json()).toEqual({ error: "Give the post a title" });

  state.calls = [];
  const shortBody = await request("/api/journal", "POST", { title: "A post", body: "  too short  " });
  expect(shortBody.status).toBe(400);
  expect(await shortBody.json()).toEqual({ error: "Posts need at least 10 characters" });
  expect(state.calls.filter((call) => call.startsWith("create:"))).toEqual([]);
});

test("the daily post limit stops the save", async () => {
  state.limitFails = true;

  const response = await request("/api/journal", "POST", {
    title: "A post",
    body: "A long enough body.",
  });

  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("30");
  expect(await response.json()).toEqual({ error: "You have written a lot of posts today. Try again tomorrow." });
  expect(state.calls).toEqual(["limit:7:journal:7:10:86400:tooManyPostsToday"]);
});

test("posting needs a login, a confirmed email and an unsuspended account", async () => {
  state.user = null;
  state.actor = null;
  const anonymous = await request("/api/journal", "POST", { title: "A post", body: "A long enough body." });
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toEqual({ error: "You need to log in to do that" });

  state.user = unverified;
  state.actor = unverified;
  const unconfirmed = await request("/api/journal", "POST", { title: "A post", body: "A long enough body." });
  expect(unconfirmed.status).toBe(403);

  state.user = suspended;
  state.actor = suspended;
  const blocked = await request("/api/journal", "POST", { title: "A post", body: "A long enough body." });
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toEqual({ error: "Your account is suspended from posting" });
  expect(state.calls).toEqual([]);
});

test("staff can post without confirming their email", async () => {
  state.user = admin;
  state.actor = admin;

  const response = await request("/api/journal", "POST", { title: "A post", body: "A long enough body." });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 11 });
});

test("editing rewrites an owned journal after the edit throttle", async () => {
  state.own = journal;

  const response = await request("/api/journal/4", "PATCH", {
    title: "  New title  ",
    body: "  A newer and longer body.  ",
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 4 });
  expect(state.calls).toEqual([
    "hits:journal-edit:7:60:3600",
    "own:4:7",
    "update:4:New title:A newer and longer body.",
  ]);
});

test("editing a journal that is not yours is refused without an update", async () => {
  const response = await request("/api/journal/4", "PATCH", {
    title: "New title",
    body: "A newer and longer body.",
  });

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Post not found" });
  expect(state.calls).toEqual(["hits:journal-edit:7:60:3600", "own:4:7"]);
});

test("a rapid editor is throttled before the journal is loaded", async () => {
  state.throttleWait = 12;

  const response = await request("/api/journal/4", "PATCH", {
    title: "New title",
    body: "A newer and longer body.",
  });

  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("12");
  expect(state.calls).toEqual(["hits:journal-edit:7:60:3600"]);
});

test("editing needs a login, a confirmed email and an unsuspended account", async () => {
  state.user = null;
  state.actor = null;
  expect((await request("/api/journal/4", "PATCH", { title: "New title", body: "A newer body." })).status).toBe(401);

  state.user = unverified;
  state.actor = unverified;
  expect((await request("/api/journal/4", "PATCH", { title: "New title", body: "A newer body." })).status).toBe(403);

  state.user = suspended;
  state.actor = suspended;
  expect((await request("/api/journal/4", "PATCH", { title: "New title", body: "A newer body." })).status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("a suspended account may still take down its own journal", async () => {
  state.user = suspended;
  state.actor = suspended;
  state.own = journal;

  const response = await request("/api/journal/4", "DELETE");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["own:4:7", "drop:4"]);
});

test("deleting a journal that is not yours does not drop it", async () => {
  const response = await request("/api/journal/4", "DELETE");

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Post not found" });
  expect(state.calls).toEqual(["own:4:7"]);
});

test("deleting needs a login", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/journal/4", "DELETE");

  expect(response.status).toBe(401);
  expect(state.calls).toEqual([]);
});
