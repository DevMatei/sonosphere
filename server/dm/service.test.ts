import { beforeEach, expect, mock, test } from "bun:test";
import type { Locale } from "../../shared/i18n/core";
import type { DmUser } from "../../shared/dm";
import type { User } from "../users/repo";

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public retryAfter = 0,
    public params?: Record<string, unknown>
  ) {
    super(`${status}:${key}`);
  }
}

type Thread = {
  id: number;
  userLo: number;
  userHi: number;
  status: string;
  requesterId: number;
  createdAt: number;
  lastAt: number;
  lastMessageId: number;
  loRead: number;
  hiRead: number;
  loCleared: number;
  hiCleared: number;
  loUnread: number;
  hiUnread: number;
  loMuted: boolean;
  hiMuted: boolean;
};

type Message = {
  id: number;
  threadId: number;
  senderId: number;
  body: string;
  createdAt: number;
  deletedAt: number | null;
  deletedBy: number | null;
};

const member = (id: number, username: string, extra: Partial<User> = {}): User =>
  ({
    id,
    username,
    realname: username,
    imageId: null,
    emailVerifiedAt: 1,
    banned: false,
    suspended: false,
    dmMuted: false,
    isAdmin: false,
    role: "user",
    dmPolicy: "requests",
    ...extra,
  }) as User;

const person = (id: number, username: string): DmUser => ({
  id,
  username,
  realname: username,
  image: null,
  cosmetics: [],
  showCosmetics: true,
  usernameFont: "default",
  profileAccent: null,
  profileAccentEnd: null,
});

const thread = (overrides: Partial<Thread> = {}): Thread => ({
  id: 3,
  userLo: 7,
  userHi: 8,
  status: "active",
  requesterId: 7,
  createdAt: 100,
  lastAt: 200,
  lastMessageId: 10,
  loRead: 0,
  hiRead: 0,
  loCleared: 0,
  hiCleared: 0,
  loUnread: 0,
  hiUnread: 0,
  loMuted: false,
  hiMuted: false,
  ...overrides,
});

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 10,
  threadId: 3,
  senderId: 8,
  body: "Hello",
  createdAt: 100,
  deletedAt: null,
  deletedBy: null,
  ...overrides,
});

const me = member(7, "me");
const other = member(8, "other");

const state = {
  threads: new Map<number, Thread>(),
  threadOf: null as Thread | null,
  people: new Map<number, DmUser>(),
  following: false,
  blockedEither: false,
  hasBlocked: false,
  sentMinute: 0,
  sentDay: 0,
  sentInThread: 0,
  started: 0,
  copies: 0,
  lastMessages: [] as Message[],
  sentByThread: new Map<number, number>(),
  unreadCounts: { unread: 0, requests: 0 },
  unreadCountsFor: new Map<number, { unread: number; requests: number }>(),
  groupUnread: 0,
  groupUnreadFor: new Map<number, number>(),
  listThreads: [] as Thread[],
  mentions: false,
  messages: [] as Message[],
  pagePeer: null as Record<string, unknown> | null,
  pageCounts: { unread: 0, sent: 0 } as { unread: number; sent: number } | null,
  latestOutside: null as Message | null,
  top: 50,
  markRead: 40 as number | null,
  own: null as Message | null,
  find: null as Message | null,
  active: null as Thread | null,
  softRemoved: null as { id: number; threadId: number; userLo: number; userHi: number } | null,
  flags: [] as unknown[],
  events: [] as string[],
  pushes: [] as { userId: number; event: Record<string, unknown> }[],
  mails: [] as unknown[],
  reactions: [] as { emoji: string; users: number[] }[],
  toggleArgs: [] as unknown[],
  probation: false,
  nextMessageId: 100,
  nextThreadId: 4,
  added: null as { body: string; senderId: number; threadId: number } | null,
  created: null as { from: number; to: number; status: string } | null,
  statusChanges: [] as { id: number; status: string }[],
  clearCalls: [] as unknown[],
  markReadCalls: [] as unknown[],
  memberIds: [7, 8],
};

const updatedThread = (t: Thread, senderId: number, at: number): Thread => ({
  ...t,
  lastAt: at,
  lastMessageId: state.nextMessageId - 1,
  loRead: t.userLo === senderId ? state.nextMessageId - 1 : t.loRead,
  hiRead: t.userHi === senderId ? state.nextMessageId - 1 : t.hiRead,
  loUnread: t.userLo === senderId ? t.loUnread : t.loUnread + 1,
  hiUnread: t.userHi === senderId ? t.hiUnread : t.hiUnread + 1,
});

mock.module("../http", () => ({
  HttpError,
  fail: (status: number, key: string, params?: Record<string, unknown>) => {
    throw new HttpError(status, key, 0, params);
  },
}));
mock.module("../realtime", () => ({
  push: (userId: number, event: Record<string, unknown>) => {
    state.pushes.push({ userId, event });
  },
}));
mock.module("../notifications/repo", () => ({ notify: async () => {} }));
mock.module("../notifications/email", () => ({
  mailMessage: async (...args: unknown[]) => {
    state.mails.push(args);
  },
}));
mock.module("../trust/service", () => ({
  PROBATION: { DM_PER_MINUTE: 6, DM_PER_DAY: 120, NEW_THREADS_PER_DAY: 3, COPIES: 2 },
  onProbation: async () => state.probation,
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => (id === 7 ? me : id === 8 ? other : null),
  blockedEither: async () => state.blockedEither,
  hasBlocked: async () => state.hasBlocked,
}));
mock.module("./reactions", () => ({
  checkReaction: async (_userId: number, emoji: unknown) => String(emoji),
  reactionsOf: async () => new Map(),
  toggle: async (...args: unknown[]) => {
    state.toggleArgs.push(args);
    return state.reactions;
  },
}));
mock.module("./groups.repo", () => ({
  unreadGroups: async () => state.groupUnread,
  unreadGroupsFor: async () => state.groupUnreadFor,
  memberIds: async () => state.memberIds,
  sentSinceTx: async (_tx: unknown, _userId: number, since: number) =>
    since > 1_000_000_000 && since > Math.floor(Date.now() / 1000) - 120 ? state.sentMinute : state.sentDay,
}));
mock.module("./repo", () => ({
  connection: {},
  atomically: async (fn: (tx: unknown) => Promise<unknown>) => {
    state.events.push("begin");
    try {
      const result = await fn({});
      state.events.push("commit");
      return result;
    } catch (error) {
      state.events.push("rollback");
      throw error;
    }
  },
  lockSender: async () => {},
  isFollowing: async () => state.following,
  threadFor: async (id: number) => (state.threadOf?.id === id ? state.threadOf : (state.threads.get(id) ?? null)),
  threadOf: async () => state.threadOf,
  threadOfTx: async () => state.threadOf,
  setStatusTx: async (_tx: unknown, id: number, status: string) => {
    state.statusChanges.push({ id, status });
    const existing = state.threadOf;
    if (existing?.id === id) state.threadOf = { ...existing, status };
  },
  sentInTx: async () => state.sentInThread,
  startedSinceTx: async () => state.started,
  sentSinceTx: async (_tx: unknown, _userId: number, since: number) =>
    since > Math.floor(Date.now() / 1000) - 120 ? state.sentMinute : state.sentDay,
  copiesSinceTx: async () => state.copies,
  createThreadTx: async (_tx: unknown, from: number, to: number, status: string, at: number) => {
    state.created = { from, to, status };
    const t = thread({
      id: state.nextThreadId++,
      userLo: Math.min(from, to),
      userHi: Math.max(from, to),
      status,
      requesterId: from,
      lastAt: at,
    });
    state.threadOf = t;
    return t;
  },
  addMessageTx: async (_tx: unknown, t: Thread, senderId: number, body: string, at: number) => {
    const m = message({ id: state.nextMessageId++, threadId: t.id, senderId, body, createdAt: at });
    state.added = { body, senderId, threadId: t.id };
    const updated = updatedThread(t, senderId, at);
    if (state.threadOf?.id === t.id) state.threadOf = updated;
    return { message: m, thread: updated };
  },
  raiseFlag: async (flag: unknown) => {
    state.flags.push(flag);
  },
  people: async (ids: number[]) => ids.map((id) => state.people.get(id)).filter((p): p is DmUser => !!p),
  lastMessages: async () => state.lastMessages,
  sentByThread: async () => state.sentByThread,
  unreadCounts: async () => state.unreadCounts,
  unreadCountsFor: async (ids: number[]) =>
    new Map(ids.map((id) => [id, state.unreadCountsFor.get(id) ?? { unread: 0, requests: 0 }])),
  listThreads: async () => state.listThreads,
  person: async (id: number) => state.people.get(id) ?? null,
  mentions: async () => state.mentions,
  messagesBetween: async () => state.messages,
  pagePeer: async () => state.pagePeer,
  pageCounts: async () => state.pageCounts,
  latestOutsidePage: async () => state.latestOutside,
  seenUpTo: (v: unknown) => {
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  },
  topMessageId: async () => state.top,
  markRead: async (...args: unknown[]) => {
    state.markReadCalls.push(args);
    return state.markRead;
  },
  setStatus: async (id: number, status: string) => {
    state.statusChanges.push({ id, status });
  },
  clearFor: async (...args: unknown[]) => {
    state.clearCalls.push(args);
  },
  ownMessage: async () => state.own,
  findMessage: async () => state.find,
  activeThreadFor: async () => state.active,
  softDeleteTx: async () => state.softRemoved,
}));

const service = await import("./service");

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("Expected the call to fail");
};

const pushesFor = (userId: number) => state.pushes.filter((p) => p.userId === userId).map((p) => p.event.t);

beforeEach(() => {
  const active = thread();
  state.threads = new Map([[3, active]]);
  state.threadOf = active;
  state.people = new Map([
    [7, person(7, "me")],
    [8, person(8, "other")],
  ]);
  state.following = false;
  state.blockedEither = false;
  state.hasBlocked = false;
  state.sentMinute = 0;
  state.sentDay = 0;
  state.sentInThread = 0;
  state.started = 0;
  state.copies = 0;
  state.lastMessages = [];
  state.sentByThread = new Map();
  state.unreadCounts = { unread: 0, requests: 0 };
  state.unreadCountsFor = new Map();
  state.groupUnread = 0;
  state.groupUnreadFor = new Map();
  state.listThreads = [];
  state.mentions = false;
  state.messages = [];
  state.pagePeer = {
    user: person(8, "other"),
    banned: false,
    dmPolicy: "requests",
    blocked: false,
    blockedByPeer: false,
    known: false,
  };
  state.pageCounts = { unread: 0, sent: 0 };
  state.latestOutside = null;
  state.top = 50;
  state.markRead = 40;
  state.own = null;
  state.find = null;
  state.active = null;
  state.softRemoved = null;
  state.flags = [];
  state.events = [];
  state.pushes = [];
  state.mails = [];
  state.reactions = [];
  state.toggleArgs = [];
  state.probation = false;
  state.nextMessageId = 100;
  state.nextThreadId = 4;
  state.added = null;
  state.created = null;
  state.statusChanges = [];
  state.clearCalls = [];
  state.markReadCalls = [];
  state.memberIds = [7, 8];
});

test("tidy normalizes newlines, strips control and bidi marks and trims", () => {
  expect(service.tidy("  a\r\nb\n\n\n\nc\u0007\u200b\u202e  \n")).toBe("a\nb\n\nc");
  expect(service.tidy(null)).toBe("");
  expect(service.tidy(42)).toBe("42");
});

test("canPost refuses suspended and muted accounts", async () => {
  const suspended = await failure((async () => service.canPost(member(7, "me", { suspended: true })))());
  expect(suspended.status).toBe(403);

  const muted = await failure((async () => service.canPost(member(7, "me", { dmMuted: true })))());
  expect(muted.key).toBe("messagingTurnedOffAccount");
});

test("opening explains every way a new conversation can start", async () => {
  expect(service.opening(me, other, false, false)).toBe("request");
  expect(service.opening(me, { ...other, dmPolicy: "everyone" }, false, false)).toBe("active");
  expect(service.opening(me, { ...other, dmPolicy: "requests" }, false, true)).toBe("active");
  expect(service.opening(member(7, "me", { isAdmin: true }), other, false, false)).toBe("active");

  const refuses = async (from: User, to: User, blocked = false, known = false) =>
    failure((async () => service.opening(from, to, blocked, known))());

  expect((await refuses(me, me)).key).toBe("cantMessageYourself");
  expect((await refuses(me, { ...other, banned: true })).key).toBe("cantMessageUser");
  expect((await refuses(me, other, true, true)).key).toBe("cantMessageUser");
  expect((await refuses(me, { ...other, dmPolicy: "nobody" })).key).toBe("cantMessageUser");
  expect((await refuses(me, { ...other, dmPolicy: "following" })).key).toBe("cantMessageUser");
});

test("gate combines the block and follow lookups", async () => {
  state.following = true;
  expect(await service.gate(me, other)).toBe("active");

  state.blockedEither = true;
  expect((await failure(service.gate(me, other))).key).toBe("cantMessageUser");
});

test("messageShape hides the body and reactions of a deleted message", () => {
  expect(service.messageShape(message({ senderId: 8 }), [{ emoji: "❤️", users: [7] }])).toEqual({
    id: 10,
    from: 8,
    body: "Hello",
    at: 100,
    deleted: false,
    reactions: [{ emoji: "❤️", users: [7] }],
  });
  expect(service.messageShape(message({ deletedAt: 200 }))).toMatchObject({
    body: "",
    deleted: true,
    reactions: [],
  });
});

test("checkUnsend only allows the fifteen minute window", () => {
  const now = Math.floor(Date.now() / 1000);
  expect(() => service.checkUnsend({ createdAt: now - 60, deletedAt: null })).not.toThrow();
  expect(() => service.checkUnsend({ createdAt: now - 20 * 60, deletedAt: 5 })).not.toThrow();

  expect(() => service.checkUnsend({ createdAt: now - 20 * 60, deletedAt: null })).toThrow(
    "403:messagesOnlyUnsent15Minutes"
  );
});

test("dmLimits tightens on probation", async () => {
  expect(await service.dmLimits(me)).toEqual({
    perMinute: 20,
    perDay: 500,
    newThreads: 15,
    copies: 4,
  });

  state.probation = true;
  expect(await service.dmLimits(me)).toEqual({
    perMinute: 6,
    perDay: 120,
    newThreads: 3,
    copies: 2,
  });
});

test("firstContact stops for admins, self, existing threads and followers", async () => {
  expect(await service.firstContact(member(7, "me", { isAdmin: true }), other)).toBe(false);
  expect(await service.firstContact(me, me)).toBe(false);

  state.threadOf = thread();
  expect(await service.firstContact(me, other)).toBe(false);

  state.threadOf = null;
  state.following = true;
  expect(await service.firstContact(me, other)).toBe(false);

  state.following = false;
  expect(await service.firstContact(me, other)).toBe(true);
});

test("send delivers a message to an accepted thread and mails the recipient", async () => {
  const result = await service.send(me, other, "  Hello  ");

  expect(state.added).toEqual({ body: "Hello", senderId: 7, threadId: 3 });
  expect(result.message).toMatchObject({ id: 100, from: 7, body: "Hello", deleted: false });
  expect(result.thread).toMatchObject({ id: 3, status: "active", incoming: false, unread: 0, seen: 0, left: null });
  expect(pushesFor(7)).toEqual(["dm"]);
  expect(pushesFor(8)).toEqual(["dm"]);
  expect(state.mails).toEqual([[other, "me", 3, false, "Hello"]]);
  expect(state.events).toEqual(["begin", "commit"]);
});

test("a muted direct thread still delivers the message with the recipient's mute state", async () => {
  state.threadOf = thread({ hiMuted: true });
  const result = await service.send(me, other, "Hello");

  expect(result.thread.muted).toBe(false);
  expect(state.pushes.find((p) => p.userId === 8)?.event).toMatchObject({
    t: "dm",
    thread: { muted: true, unread: 1 },
    message: { body: "Hello" },
  });
  expect(state.mails).toEqual([]);
});

test("send refuses empty and oversized messages before touching the database", async () => {
  expect((await failure(service.send(me, other, "   "))).key).toBe("writeMessageFirst");

  const error = await failure(service.send(me, other, "x".repeat(2001)));
  expect(error.key).toBe("messageTooLong");
  expect(error.params).toEqual({ max: 2000 });

  expect(state.events).toEqual([]);
});

test("send refuses a link in the first message of a request", async () => {
  state.threadOf = null;

  const error = await failure(service.send(me, other, "look at https://example.test"));

  expect(error.key).toBe("linksNeedAcceptedRequest");
  expect(state.created).toBeNull();
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("a first message starts a request when the recipient asks for requests", async () => {
  state.threadOf = null;

  const result = await service.send(me, other, "Hello");

  expect(state.created).toEqual({ from: 7, to: 8, status: "request" });
  expect(result.thread).toMatchObject({ status: "request", incoming: false, left: 2 });
});

test("answering an incoming request accepts it and tells the requester", async () => {
  state.threadOf = thread({ status: "request", requesterId: 8 });

  const result = await service.send(me, other, "Sure");

  expect(state.statusChanges).toEqual([{ id: 3, status: "active" }]);
  expect(result.thread.status).toBe("active");
  expect(pushesFor(7)[0]).toBe("dm");
  expect(pushesFor(8)).toEqual(["dm"]);
  expect(state.mails).toEqual([[other, "me", 3, false, "Sure"]]);
});

test("a pending request that the recipient now follows is accepted on the next send", async () => {
  state.threadOf = thread({ status: "request", requesterId: 7 });
  state.following = true;

  await service.send(me, other, "Hello again");

  expect(state.statusChanges).toEqual([{ id: 3, status: "active" }]);
  expect(state.mails).toEqual([[other, "me", 3, false, "Hello again"]]);
});

test("a pending request stops at three messages", async () => {
  state.threadOf = thread({ status: "request", requesterId: 7 });
  state.sentInThread = 3;

  expect((await failure(service.send(me, other, "One more"))).key).toBe("waitReplyBeforeSendingMore");
  expect(state.added).toBeNull();
  expect(state.events).toEqual(["begin", "rollback"]);
});

test("a declined request is delivered nowhere", async () => {
  state.threadOf = thread({ status: "declined", requesterId: 7 });

  const result = await service.send(me, other, "Hello");

  expect(result.thread).toMatchObject({ status: "request", incoming: false, left: 2 });
  expect(pushesFor(8)).toEqual([]);
  expect(state.mails).toEqual([]);
});

test("the per-minute allowance refuses before adding", async () => {
  state.sentMinute = 20;

  expect((await failure(service.send(me, other, "Hello"))).key).toBe("youreSendingMessagesTooQuickly");
  expect(state.added).toBeNull();
  expect(state.flags).toEqual([]);
});

test("the daily allowance rolls back and raises a volume flag", async () => {
  state.sentDay = 500;

  expect((await failure(service.send(me, other, "Hello"))).key).toBe("youveReachedTodaysMessageLimit");
  expect(state.events).toEqual(["begin", "rollback"]);
  expect(state.flags).toEqual([{ userId: 7, kind: "volume", detail: "500 messages in a day", sample: "Hello" }]);
});

test("new conversations are capped with a flag", async () => {
  state.threadOf = null;
  state.started = 15;

  expect((await failure(service.send(me, other, "Hello"))).key).toBe("youveStartedLotNewConversations");
  expect(state.flags).toEqual([
    { userId: 7, kind: "new-conversations", detail: "15 new conversations in a day", sample: "Hello" },
  ]);
});

test("the same long message to four people is refused with a flag", async () => {
  state.copies = 4;

  expect((await failure(service.send(me, other, "This is a copy pasted message"))).key).toBe("duplicateMessageBlocked");
  expect(state.flags).toEqual([
    {
      userId: 7,
      kind: "copy-paste",
      detail: "The same message to 4 people within an hour",
      sample: "This is a copy pasted message",
    },
  ]);
});

test("admins skip the new-conversation and copy limits", async () => {
  const admin = member(1, "admin", { isAdmin: true });
  state.threadOf = null;
  state.started = 100;
  state.copies = 100;
  state.people.set(1, person(1, "admin"));

  await service.send(admin, other, "This is a long enough copy message");

  expect(state.added?.senderId).toBe(1);
  expect(state.flags).toEqual([]);
});

test("read clamps to the newest message and sends receipts for accepted threads", async () => {
  const result = await service.read(me, 3, 45);

  expect(state.markReadCalls).toEqual([[3, "lo", 45]]);
  expect(pushesFor(8)).toEqual(["dm-read"]);
  expect(pushesFor(7)).toEqual(["dm-counts"]);
  expect(result).toEqual({ ok: true, counts: { unread: 0, requests: 0 } });
});

test("read sends no receipt for a request", async () => {
  state.threadOf = thread({ status: "request", requesterId: 8 });

  await service.read(me, 3, 45);

  expect(pushesFor(8)).toEqual([]);
  expect(pushesFor(7)).toEqual(["dm-counts"]);
});

test("read ignores a cursor older than what is already read", async () => {
  state.markRead = 5;
  state.threadOf = thread({ loRead: 10 });

  await service.read(me, 3, 45);

  expect(state.pushes).toEqual([]);
});

test("accept turns an incoming request active and tells the requester", async () => {
  state.threadOf = thread({ status: "request", requesterId: 8 });

  const result = await service.accept(me, 3);

  expect(state.statusChanges).toEqual([{ id: 3, status: "active" }]);
  expect(result.thread.status).toBe("active");
  expect(pushesFor(8)).toEqual(["dm-thread"]);
});

test("accepting your own request changes nothing", async () => {
  state.threadOf = thread({ status: "request", requesterId: 7 });

  const result = await service.accept(me, 3);

  expect(state.statusChanges).toEqual([]);
  expect(result.thread.status).toBe("request");
});

test("decline only accepts an incoming request", async () => {
  state.threadOf = thread({ status: "request", requesterId: 8 });

  expect(await service.decline(me, 3)).toEqual({ ok: true, counts: { unread: 0, requests: 0 } });
  expect(state.statusChanges).toEqual([{ id: 3, status: "declined" }]);

  state.threadOf = thread({ status: "request", requesterId: 7 });
  expect((await failure(service.decline(me, 3))).key).toBe("isntPendingRequest");

  state.threadOf = thread();
  expect((await failure(service.decline(me, 3))).key).toBe("isntPendingRequest");
});

test("clear hides the thread up to the newest message on the viewer's side", async () => {
  expect(await service.clear(me, 3)).toEqual({ ok: true, counts: { unread: 0, requests: 0 } });
  expect(state.clearCalls).toEqual([[3, "lo", 50]]);

  state.clearCalls = [];
  state.threadOf = thread({ userLo: 8, userHi: 9 });
  await service.clear(member(9, "other"), 3);
  expect(state.clearCalls).toEqual([[3, "hi", 50]]);
});

test("a non-participant gets the same missing thread as a stranger", async () => {
  state.threads = new Map();

  expect((await failure(service.read(me, 99, 10))).key).toBe("conversationNotFound");
  expect((await failure(service.clear(me, 99))).key).toBe("conversationNotFound");
});

test("unsend removes a recent own message and announces it to both people", async () => {
  state.own = message({ senderId: 7, createdAt: Math.floor(Date.now() / 1000) - 60 });
  state.softRemoved = { id: 10, threadId: 3, userLo: 7, userHi: 8 };

  expect(await service.unsend(me, 10)).toEqual({ ok: true });

  expect(pushesFor(7)).toEqual(["dm-deleted"]);
  expect(pushesFor(8)).toEqual(["dm-deleted"]);
  expect(state.pushes[0]!.event).toMatchObject({ t: "dm-deleted", threadId: 3, id: 10 });
  expect(state.events).toEqual([]);
});

test("unsend refuses a missing, foreign or old message", async () => {
  expect((await failure(service.unsend(me, 10))).key).toBe("messageNotFound");

  state.own = message({ senderId: 7 });
  state.threads = new Map();
  state.threadOf = null;
  expect((await failure(service.unsend(me, 10))).key).toBe("conversationNotFound");

  state.threads = new Map([[3, thread()]]);
  state.threadOf = thread();
  state.own = message({ senderId: 7, createdAt: 1 });
  expect((await failure(service.unsend(me, 10))).key).toBe("messagesOnlyUnsent15Minutes");
});

test("react toggles a reaction and pushes it to both people", async () => {
  state.find = message({ id: 10, threadId: 3, senderId: 8 });
  state.reactions = [{ emoji: "❤️", users: [7] }];

  expect(await service.react(me, 10, "❤️")).toEqual({ reactions: state.reactions });

  expect(state.toggleArgs).toEqual([["dm", 10, 7, "❤️"]]);
  expect(pushesFor(7)).toEqual(["dm-react"]);
  expect(pushesFor(8)).toEqual(["dm-react"]);
});

test("react refuses cleared, closed and deleted messages", async () => {
  state.find = message({ id: 10, threadId: 3 });
  state.threadOf = thread({ loCleared: 10 });
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("messageNotFound");

  state.threadOf = thread({ status: "request" });
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("cantReactMessage");

  state.threadOf = thread();
  state.find = message({ id: 10, threadId: 3, deletedAt: 50 });
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("cantReactMessage");

  state.find = message({ id: 10, threadId: 3 });
  state.blockedEither = true;
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("cantReactMessage");
});

test("react refuses a message from another thread and a muted account", async () => {
  state.find = null;
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("messageNotFound");

  state.find = message({ id: 10, threadId: 3 });
  state.threads = new Map();
  state.threadOf = null;
  expect((await failure(service.react(me, 10, "❤️"))).key).toBe("conversationNotFound");

  state.threads = new Map([[3, thread()]]);
  state.threadOf = thread();
  expect((await failure(service.react(member(7, "me", { dmMuted: true }), 10, "❤️"))).key).toBe(
    "messagingTurnedOffAccount"
  );
});

test("relayTyping only reaches the other person in an active, unblocked thread", async () => {
  state.active = thread();

  await service.relayTyping(7, 3);

  expect(pushesFor(8)).toEqual(["dm-typing"]);

  state.pushes = [];
  state.blockedEither = true;
  await service.relayTyping(7, 3);
  expect(state.pushes).toEqual([]);

  state.active = null;
  await service.relayTyping(7, 3);
  expect(state.pushes).toEqual([]);
});

test("list shapes active and pending threads with their unread counts", async () => {
  const active = thread({ id: 3, lastAt: 300, loUnread: 2 });
  const outgoing = thread({ id: 4, userHi: 9, status: "request", requesterId: 7, lastAt: 200 });
  state.people.set(9, person(9, "third"));
  state.listThreads = [active, outgoing];
  state.lastMessages = [message({ id: 10, threadId: 3, senderId: 8, body: "Hi" })];
  state.sentByThread = new Map([[4, 1]]);

  const result = await service.list(me, "inbox", 500, 100);

  expect(result.items).toHaveLength(2);
  expect(result.items[0]).toMatchObject({
    id: 3,
    status: "active",
    incoming: false,
    unread: 2,
    seen: 0,
    left: null,
    last: { body: "Hi" },
  });
  expect(result.items[1]).toMatchObject({ id: 4, status: "request", incoming: false, left: 2 });
  expect(result.counts).toEqual({ unread: 0, requests: 0 });
  expect(result.policy).toBe("requests");
});

test("list turns an incoming request around and drops threads whose person is gone", async () => {
  const incoming = thread({ id: 5, status: "request", requesterId: 8 });
  const missing = thread({ id: 6, userHi: 99 });
  state.listThreads = [incoming, missing];

  const result = await service.list(me, "requests", 500, 100);

  expect(result.items).toEqual([expect.objectContaining({ id: 5, status: "request", incoming: true, left: null })]);
});

test("dmCounts adds group unread to direct unread", async () => {
  state.unreadCounts = { unread: 2, requests: 1 };
  state.groupUnread = 3;

  expect(await service.dmCounts(7)).toEqual({ unread: 5, requests: 1 });
});

test("dmCountsFor de-duplicates viewers and keeps defaults for absent rows", async () => {
  state.unreadCountsFor = new Map([[7, { unread: 2, requests: 1 }]]);
  state.groupUnreadFor = new Map([[7, 3]]);

  const counts = await service.dmCountsFor([7, 7, 8]);

  expect(counts.get(7)).toEqual({ unread: 5, requests: 1 });
  expect(counts.get(8)).toEqual({ unread: 0, requests: 0 });
});

test("dmCountsFor resolves an empty list without asking", async () => {
  expect((await service.dmCountsFor([])).size).toBe(0);
});

test("withUser reports the thread, permission, block state and robot check need", async () => {
  state.threadOf = thread({ status: "declined", requesterId: 8 });
  state.following = false;

  const result = await service.withUser("en" as Locale, me, other);

  expect(result).toMatchObject({
    user: person(8, "other"),
    threadId: null,
    can: true,
    why: "",
    blocked: false,
    request: true,
    human: false,
  });
});

test("withUser explains a block and a missing account", async () => {
  state.hasBlocked = true;
  expect(await service.withUser("en" as Locale, me, other)).toMatchObject({
    can: false,
    blocked: true,
    why: "You blocked other.",
  });

  state.hasBlocked = false;
  state.people.delete(8);
  expect((await failure(service.withUser("en" as Locale, me, other))).key).toBe("userNotFound");
});

test("withUser reports a declined request as gone for the recipient", async () => {
  state.threadOf = thread({ status: "declined", requesterId: 8 });

  expect((await service.withUser("en" as Locale, me, other)).threadId).toBeNull();

  state.threadOf = thread({ status: "declined", requesterId: 7 });
  expect((await service.withUser("en" as Locale, me, other)).threadId).toBe(3);
});

test("sharesLink requires an active thread and a live mention", async () => {
  expect(await service.sharesLink(me, 3, "https://example.test")).toBe(false);

  state.mentions = true;
  expect(await service.sharesLink(me, 3, "https://example.test")).toBe(true);

  state.threadOf = thread({ status: "request" });
  expect(await service.sharesLink(me, 3, "https://example.test")).toBe(false);

  state.threadOf = thread({ status: "declined", requesterId: 8 });
  expect((await failure(service.sharesLink(me, 3, "https://example.test"))).key).toBe("conversationNotFound");
});

test("page returns the newest fifty messages oldest first with reactions", async () => {
  state.messages = Array.from({ length: 51 }, (_, i) => message({ id: 50 - i, threadId: 3 }));
  state.pagePeer = {
    user: person(8, "other"),
    banned: false,
    dmPolicy: "requests",
    blocked: false,
    blockedByPeer: false,
    known: true,
  };
  state.pageCounts = { unread: 2, sent: 0 };
  state.latestOutside = null;

  const page = await service.page("en" as Locale, me, 3, 100);

  expect(page.messages).toHaveLength(50);
  expect(page.messages[0]!.id).toBe(1);
  expect(page.messages[49]!.id).toBe(50);
  expect(page.more).toBe(true);
  expect(page.thread).toMatchObject({ id: 3, unread: 2, status: "active" });
  expect(page.max).toBe(2000);
  expect(page.unsendFor).toBe(900);
});

test("page reports a missing peer", async () => {
  state.pagePeer = null;

  expect((await failure(service.page("en" as Locale, me, 3, 100))).key).toBe("conversationNotFound");
});

test("page explains why a conversation cannot continue", async () => {
  state.pagePeer = {
    user: person(8, "other"),
    banned: true,
    dmPolicy: "requests",
    blocked: false,
    blockedByPeer: false,
    known: false,
  };

  const page = await service.page("en" as Locale, me, 3, 100);

  expect(page.can).toBe(false);
  expect(page.why).toBe("You can't message this user");
});

test("sendToThread loads the other participant and sends", async () => {
  const result = await service.sendToThread(me, 3, "Hello");

  expect(result.message).toMatchObject({ body: "Hello" });
  expect(state.added).toEqual({ body: "Hello", senderId: 7, threadId: 3 });
});
