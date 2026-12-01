import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const newbie = { ...member, id: 9, username: "newbie", emailVerifiedAt: null } as unknown as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  calls: [] as string[],
  list: { items: [] as { at: number }[], counts: { unread: 1, requests: 0 }, policy: "requests" },
  groups: [] as { at: number }[],
  with: { threadId: 3 },
  page: { thread: { id: 3 } },
  sent: { message: { id: 10 } },
  done: { ok: true, counts: { unread: 0, requests: 0 } },
  accepted: { thread: { id: 3 }, counts: { unread: 0, requests: 0 } },
  reacted: { reactions: [] },
  first: false,
  link: { preview: null },
  picture: new Uint8Array([1, 2, 3]) as Uint8Array | null,
  relayFails: false,
  handler: null as ((userId: number, msg: { t: string; [key: string]: unknown }) => void) | null,
  turnstiles: [] as unknown[],
  limitKeys: [] as string[],
  errors: [] as unknown[],
};

const format = (value: unknown) => {
  if (typeof value === "string") return value;
  if (value instanceof URLSearchParams) return value.toString();
  if (value && typeof value === "object" && "id" in value) return String((value as { id: unknown }).id);
  return JSON.stringify(value);
};
const record =
  (name: string) =>
  (...args: unknown[]) => {
    state.calls.push(`${name}:${args.map(format).join(":")}`);
    return undefined;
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
mock.module("../realtime", () => ({
  onClientMessage: (fn: NonNullable<typeof state.handler>) => {
    state.handler = fn;
  },
}));
mock.module("../auth/turnstile", () => ({
  checkTurnstile: async (...args: unknown[]) => {
    state.turnstiles.push(args);
  },
}));
mock.module("../users/service", () => ({
  requireUser: async (name: string | null) => {
    state.calls.push(`user:${name}`);
    return name === "other" ? { ...member, id: 8, username: "other" } : { ...member, id: 99, username: "missing" };
  },
}));
mock.module("./service", () => ({
  search: record("threadSearch"),
  context: record("threadContext"),
  list: async (...args: unknown[]) => {
    record("list")(...args);
    return state.list;
  },
  withUser: async (...args: unknown[]) => {
    record("with")(...args);
    return state.with;
  },
  page: async (...args: unknown[]) => {
    record("page")(...args);
    return state.page;
  },
  send: async (...args: unknown[]) => {
    record("send")(...args);
    return state.sent;
  },
  sendToThread: async (...args: unknown[]) => {
    record("sendThread")(...args);
    return state.sent;
  },
  firstContact: async (...args: unknown[]) => {
    record("first")(...args);
    return state.first;
  },
  read: async (...args: unknown[]) => {
    record("read")(...args);
    return state.done;
  },
  accept: async (...args: unknown[]) => {
    record("accept")(...args);
    return state.accepted;
  },
  decline: async (...args: unknown[]) => {
    record("decline")(...args);
    return state.done;
  },
  clear: async (...args: unknown[]) => {
    record("clear")(...args);
    return state.done;
  },
  unsend: async (...args: unknown[]) => {
    record("unsend")(...args);
    return { ok: true };
  },
  react: async (...args: unknown[]) => {
    record("react")(...args);
    return state.reacted;
  },
  relayTyping: async (...args: unknown[]) => {
    record("relay")(...args);
    if (state.relayFails) throw new Error("relay failed");
  },
}));
mock.module("./groups", () => ({
  search: record("groupSearch"),
  context: record("groupContext"),
  list: async (...args: unknown[]) => {
    record("groups")(...args);
    return state.groups;
  },
  candidates: async (...args: unknown[]) => {
    record("candidates")(...args);
    return { users: [], size: 10 };
  },
  create: async (...args: unknown[]) => {
    record("createGroup")(...args);
    return state.sent;
  },
  page: async (...args: unknown[]) => {
    record("groupPage")(...args);
    return { group: { id: 5 } };
  },
  send: async (...args: unknown[]) => {
    record("groupSend")(...args);
    return state.sent;
  },
  read: async (...args: unknown[]) => {
    record("groupRead")(...args);
    return state.done;
  },
  rename: async (...args: unknown[]) => {
    record("rename")(...args);
    return state.sent;
  },
  addMember: async (...args: unknown[]) => {
    record("addMember")(...args);
    return state.sent;
  },
  removeMember: async (...args: unknown[]) => {
    record("removeMember")(...args);
    return state.sent;
  },
  makeOwner: async (...args: unknown[]) => {
    record("makeOwner")(...args);
    return state.sent;
  },
  leave: async (...args: unknown[]) => {
    record("leave")(...args);
    return state.done;
  },
  unsend: async (...args: unknown[]) => {
    record("groupUnsend")(...args);
    return { ok: true };
  },
  react: async (...args: unknown[]) => {
    record("groupReact")(...args);
    return state.reacted;
  },
  relayGroupTyping: async (...args: unknown[]) => {
    record("groupRelay")(...args);
    if (state.relayFails) throw new Error("relay failed");
  },
}));
mock.module("./links", () => ({
  linkFor: async (...args: unknown[]) => {
    record("link")(...args);
    return state.link;
  },
  linkPicture: async (id: string) => {
    state.calls.push(`picture:${id}`);
    return state.picture;
  },
}));

const { router, startDm } = await import("./routes");

const request = (path: string, method = "GET", body?: Record<string, unknown>) =>
  router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        "content-type": body ? "application/json" : "text/plain",
        "x-forwarded-for": "203.0.113.9",
        "x-locale": "en",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  );

const json = async <T>(response: Response) => (await response.json()) as T;

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.calls = [];
  state.list = { items: [], counts: { unread: 1, requests: 0 }, policy: "requests" };
  state.groups = [];
  state.with = { threadId: 3 };
  state.page = { thread: { id: 3 } };
  state.sent = { message: { id: 10 } };
  state.done = { ok: true, counts: { unread: 0, requests: 0 } };
  state.accepted = { thread: { id: 3 }, counts: { unread: 0, requests: 0 } };
  state.reacted = { reactions: [] };
  state.first = false;
  state.link = { preview: null };
  state.picture = new Uint8Array([1, 2, 3]);
  state.relayFails = false;
  state.handler = null;
  state.turnstiles = [];
  state.limitKeys = [];
  state.errors = [];
});

test("the inbox merges direct and group threads at one boundary second", async () => {
  state.list = {
    items: Array.from({ length: 100 }, (_, i) => ({ at: 1000 - i })),
    counts: { unread: 2, requests: 1 },
    policy: "everyone",
  };
  state.groups = [{ at: 950 }, { at: 899 }];

  const response = await request("/api/dm?before=2000");

  expect(response.status).toBe(200);
  const body = await json<{ items: { at: number }[]; groups: { at: number }[]; more: boolean }>(response);
  expect(state.calls).toEqual(["list:7:inbox:2000:101", "groups:7:2000:101"]);
  expect(body.items).toHaveLength(99);
  expect(body.groups).toEqual([{ at: 950 }]);
  expect(body.more).toBe(true);
});

test("the requests box leaves groups out and defaults a bad cursor", async () => {
  await request("/api/dm?box=requests&before=oops");

  expect(state.calls).toEqual(["list:7:requests:2147483647:101"]);
});

test("with returns the conversation view for the requested name", async () => {
  expect(await json(await request("/api/dm/with?name=other"))).toEqual(state.with);

  expect(state.calls[0]).toBe("user:other");
  expect(state.calls[1]!.startsWith("with:en:")).toBe(true);
});

test("a thread page uses the before cursor or the newest boundary", async () => {
  await request("/api/dm/thread/3?before=123");
  await request("/api/dm/thread/3?before=oops");

  expect(state.calls).toHaveLength(2);
  expect(state.calls[0]!.startsWith("page:en:")).toBe(true);
  expect(state.calls[0]!.endsWith(":3:123")).toBe(true);
  expect(state.calls[1]!.endsWith(":3:2147483647")).toBe(true);
});

test("search and context are scoped to the authenticated viewer and conversation", async () => {
  await request("/api/dm/thread/3/search?q=hello&before=90");
  await request("/api/dm/group/5/search?q=hello");
  await request("/api/dm/thread/3/context/80");
  await request("/api/dm/group/5/context/81");
  expect(state.calls).toEqual([
    "threadSearch:7:3:hello:90",
    "groupSearch:7:5:hello:2147483648",
    "threadContext:7:3:80",
    "groupContext:7:5:81",
  ]);

  expect((await request("/api/dm/group/5/context/1.5")).status).toBe(400);
  state.user = null;
  state.actor = null;
  expect((await request("/api/dm/thread/3/search?q=hello")).status).toBe(401);
  expect(state.calls).toHaveLength(4);
});

test("sending to an existing thread skips the recipient lookup", async () => {
  const response = await request("/api/dm/send", "POST", { thread: 3, body: "Hello" });

  expect(response.status).toBe(200);
  expect(state.calls).toEqual(["sendThread:7:3:Hello"]);
  expect(state.turnstiles).toEqual([]);
});

test("a first message to a stranger needs the robot check", async () => {
  state.first = true;

  await request("/api/dm/send", "POST", { to: "other", body: "Hello", turnstile: "token" });

  expect(state.calls).toEqual(["user:other", "first:7:8", "send:7:8:Hello"]);
  expect(state.turnstiles).toEqual([["token", "203.0.113.9", "dm"]]);
});

test("a known recipient skips the robot check", async () => {
  state.first = false;

  await request("/api/dm/send", "POST", { to: "other", body: "Hello" });

  expect(state.turnstiles).toEqual([]);
  expect(state.calls).toEqual(["user:other", "first:7:8", "send:7:8:Hello"]);
});

test("an unconfirmed sender cannot post", async () => {
  state.user = newbie;

  const response = await request("/api/dm/send", "POST", { thread: 3, body: "Hello" });

  expect(response.status).toBe(403);
  expect(state.calls).toEqual([]);
});

test("anonymous callers cannot read or write messages", async () => {
  state.user = null;

  for (const [path, method] of [
    ["/api/dm", "GET"],
    ["/api/dm/thread/3", "GET"],
    ["/api/dm/message/10/react", "POST"],
    ["/api/dm/link", "GET"],
  ] as const) {
    const response = await request(path, method, method === "POST" ? { emoji: "❤️" } : undefined);
    expect(response.status).toBe(401);
  }
  expect(state.calls).toEqual([]);
});

test("message routes pass ids and bodies through", async () => {
  await request("/api/dm/thread/3/read", "POST", { upTo: 40 });
  await request("/api/dm/thread/3/accept", "POST");
  await request("/api/dm/thread/3/decline", "POST");
  await request("/api/dm/thread/3", "DELETE");
  await request("/api/dm/message/10", "DELETE");
  await request("/api/dm/message/10/react", "POST", { emoji: "🔥" });

  expect(state.calls).toEqual([
    "read:7:3:40",
    "accept:7:3",
    "decline:7:3",
    "clear:7:3",
    "unsend:7:10",
    "react:7:10:🔥",
  ]);
});

test("group routes dispatch their handlers", async () => {
  await request("/api/dm/group/candidates?group=5");
  await request("/api/dm/group", "POST", { title: "Band", users: [8, 9] });
  await request("/api/dm/group/5?before=99");
  await request("/api/dm/group/5/send", "POST", { body: "Hello" });
  await request("/api/dm/group/5/read", "POST", { upTo: 40 });
  await request("/api/dm/group/5/title", "POST", { title: "New" });
  await request("/api/dm/group/5/members", "POST", { user: 9 });
  await request("/api/dm/group/5/members/9", "DELETE");
  await request("/api/dm/group/5/owner", "POST", { user: 9 });
  await request("/api/dm/group/5/leave", "POST");
  await request("/api/dm/group/message/10", "DELETE");
  await request("/api/dm/group/message/10/react", "POST", { emoji: "😮" });

  expect(state.calls[0]).toBe("candidates:7:5");
  expect(state.calls[1]).toBe("createGroup:7:Band:[8,9]");
  expect(state.calls[2]!.startsWith("groupPage:en:")).toBe(true);
  expect(state.calls[2]!.endsWith(":5:99")).toBe(true);
  expect(state.calls.slice(3)).toEqual([
    "groupSend:7:5:Hello",
    "groupRead:7:5:40",
    "rename:7:5:New",
    "addMember:7:5:9",
    "removeMember:7:5:9",
    "makeOwner:7:5:9",
    "leave:7:5",
    "groupUnsend:7:10",
    "groupReact:7:10:😮",
  ]);
});

test("link previews and pictures use the shared link helpers", async () => {
  await request("/api/dm/link?url=https%3A%2F%2F8.8.8.8%2Fpage&thread=3");
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0]!.startsWith("link:7:")).toBe(true);

  const ok = await request(`/api/dm/link/picture/${"a".repeat(32)}`);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("image/webp");
  expect(ok.headers.get("cache-control")).toBe("private, no-store");
  expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
});

test("a bad picture id or a missing picture is a 404", async () => {
  state.calls = [];
  expect((await request("/api/dm/link/picture/not-a-hash")).status).toBe(404);
  expect(state.calls).toEqual([]);

  state.picture = null;
  expect((await request(`/api/dm/link/picture/${"b".repeat(32)}`)).status).toBe(404);
});

test("typing messages are relayed to the right thread or group", async () => {
  startDm();
  expect(state.handler).toBeFunction();

  state.handler!(7, { t: "ping" });
  state.handler!(7, { t: "typing", thread: "3" });
  state.handler!(7, { t: "typing", group: "5" });
  await Promise.resolve();

  expect(state.calls).toEqual(["relay:7:3", "groupRelay:7:5"]);
});

test("a failed typing relay is logged instead of thrown", async () => {
  state.relayFails = true;
  const original = console.error;
  console.error = (...args: unknown[]) => {
    state.errors.push(args);
  };
  try {
    startDm();
    state.handler!(7, { t: "typing", thread: 3 });
    await Promise.resolve();
    expect(state.errors).toHaveLength(1);
  } finally {
    console.error = original;
  }
});

test("unknown routes are not found", async () => {
  const response = await request("/api/dm/nope");

  expect(response.status).toBe(404);
});
