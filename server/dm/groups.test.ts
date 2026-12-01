import { beforeEach, expect, mock, test } from "bun:test";
import type { Locale } from "../../shared/i18n/core";
import type { DmUser } from "../../shared/dm";
import type { User } from "../users/repo";

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string,
    public params?: Record<string, unknown>
  ) {
    super(`${status}:${key}`);
  }
}

type Group = { id: number; title: string; ownerId: number; createdAt: number; lastAt: number };
type Member = { groupId: number; userId: number; joinedAt: number; readId: number; clearedId: number; unread: number };
type GroupMessage = {
  id: number;
  groupId: number;
  senderId: number;
  body: string;
  event: string | null;
  createdAt: number;
  deletedAt: number | null;
  deletedBy: number | null;
  name: string;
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

const group = (overrides: Partial<Group> = {}): Group => ({
  id: 3,
  title: "Band",
  ownerId: 7,
  createdAt: 100,
  lastAt: 200,
  ...overrides,
});

const membership = (userId: number, overrides: Partial<Member> = {}): Member => ({
  groupId: 3,
  userId,
  joinedAt: 100,
  readId: 0,
  clearedId: 0,
  unread: 0,
  ...overrides,
});

const message = (overrides: Partial<GroupMessage> = {}): GroupMessage => ({
  id: 10,
  groupId: 3,
  senderId: 8,
  body: "Hello",
  event: null,
  createdAt: 100,
  deletedAt: null,
  deletedBy: null,
  name: "other",
  ...overrides,
});

const me = member(7, "me");
const other = member(8, "other");
const third = member(9, "third");

const state = {
  group: group(),
  member: membership(7),
  groupFor: true,
  members: [] as (DmUser & { groupId: number })[],
  lastMessages: [] as GroupMessage[],
  unread: new Map<number, number>(),
  mutedMembers: new Set<number>(),
  listGroups: [] as { group: Group; member: Member }[],
  contacts: [] as DmUser[],
  contactCalls: [] as [number, number[], boolean][],
  hasActiveThread: true,
  mentionedBy: [] as number[],
  messages: [] as GroupMessage[],
  messageIds: [] as number[],
  top: 50,
  markRead: 40 as number | null,
  createdSince: 0,
  sentMinute: 0,
  sentDay: 0,
  findGroupResult: group() as Group | null,
  messageById: message() as GroupMessage | null,
  audience: [{ id: 8, unread: 1 }] as { id: number; unread: number }[],
  findMessage: null as GroupMessage | null,
  ownMessage: null as GroupMessage | null,
  softRemoved: null as { id: number; groupId: number } | null,
  lock: true,
  isMember: true,
  longest: null as { id: number; username: string } | null,
  blocked: new Set<number>(),
  blockedEither: false,
  followers: new Set<number>(),
  findUser: (id: number) => (id === 7 ? me : id === 8 ? other : id === 9 ? third : null),
  pushes: [] as { userId: number; event: Record<string, unknown> }[],
  many: [] as { userIds: number[]; event: Record<string, unknown> }[],
  mails: [] as unknown[],
  flags: [] as string[],
  removed: [] as unknown[],
  events: [] as string[],
  inserted: [] as { groupId: number; userId: number; at: number }[],
  removedMembers: [] as { groupId: number; userId: number }[],
  updates: [] as { id: number; set: Record<string, unknown> }[],
  dropped: [] as number[],
  addedMessages: [] as { groupId: number; senderId: number; body: string; event: string | null }[],
  statusChanges: [] as unknown[],
  markReadCalls: [] as unknown[],
  reactions: [] as { emoji: string; users: number[] }[],
  toggleArgs: [] as unknown[],
  canPostFails: false,
  gateFails: false,
  addMemberFails: false,
  checkUnsendFails: false,
  nextMessageId: 100,
};

mock.module("../http", () => ({
  HttpError,
  fail: (status: number, key: string, params?: Record<string, unknown>) => {
    throw new HttpError(status, key, params);
  },
}));
mock.module("../realtime", () => ({
  push: (userId: number, event: Record<string, unknown>) => {
    state.pushes.push({ userId, event });
  },
  pushMany: (userIds: number[], event: Record<string, unknown>) => {
    state.many.push({ userIds: [...userIds], event });
  },
}));
mock.module("../notifications/repo", () => ({ notify: async () => {} }));
mock.module("../notifications/email", () => ({
  mailMessage: async (...args: unknown[]) => {
    state.mails.push(args);
  },
}));
mock.module("../trust/service", () => ({
  PROBATION: { NEW_GROUPS_PER_DAY: 2 },
  onProbation: async () => false,
}));
mock.module("../util", () => ({
  inParallel: async (n: number, jobs: (() => Promise<unknown>)[]) => {
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) await jobs[next++]!();
    };
    await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  },
  now: () => 1_000,
}));
mock.module("../users/repo", () => ({
  findById: async (id: number) => state.findUser(id),
  findByIds: async (ids: number[]) => ids.map((id) => state.findUser(id)).filter((u): u is User => !!u),
  blockedEither: async () => state.blockedEither,
  blockedAmong: async () => state.blocked,
}));
mock.module("../i18n", () => ({
  tr: (_locale: string, key: string) => key,
}));
mock.module("./service", () => ({
  DM: { MAX_LENGTH: 2000, UNSEND_WINDOW: 900 },
  announceRemoved: async (removed: unknown[]) => {
    state.removed.push(...removed);
  },
  canPost: () => {
    if (state.canPostFails) throw new HttpError(403, "messagingTurnedOffAccount");
  },
  checkUnsend: () => {
    if (state.checkUnsendFails) throw new HttpError(403, "messagesOnlyUnsent15Minutes");
  },
  dmCounts: async () => ({ unread: 1, requests: 0 }),
  announceMute: async (userId: number, kind: string, id: number, muted: boolean) => {
    const event = { t: "dm-mute", kind, id, muted, counts: { unread: 1, requests: 0 } };
    state.pushes.push({ userId, event });
    return event;
  },
  dmCountsFor: async (ids: number[]) => new Map(ids.map((id) => [id, { unread: id, requests: 0 }])),
  dmLimits: async () => ({ perMinute: 20, perDay: 500, newThreads: 15, copies: 4 }),
  gate: async () => {
    if (state.gateFails) throw new HttpError(403, "cantMessageUser");
    return "active";
  },
  messageShape: (m: GroupMessage, reactions: unknown[] = []) => ({
    id: m.id,
    from: m.senderId,
    body: m.deletedAt ? "" : m.body,
    at: m.createdAt,
    deleted: !!m.deletedAt,
    reactions: m.deletedAt ? [] : reactions,
  }),
  opening: () => {
    if (state.gateFails) throw new HttpError(403, "cantMessageUser");
    return "active";
  },
  sentSinceTx: async (_tx: unknown, _uid: number, since: number) => (since > 0 ? state.sentMinute : state.sentDay),
  tidy: (v: unknown) => String(v ?? "").trim(),
}));
mock.module("./reactions", () => ({
  checkReaction: async (_uid: number, emoji: unknown) => String(emoji),
  reactionsOf: async () => new Map(),
  toggle: async (...args: unknown[]) => {
    state.toggleArgs.push(args);
    return state.reactions;
  },
}));
mock.module("./repo", () => ({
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
  connection: {},
  followersAmong: async () => state.followers,
  lockSender: async () => {},
  seenUpTo: (v: unknown) => {
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  },
}));
mock.module("./groups.repo", () => ({
  groupFor: async (id: number, userId: number) =>
    state.groupFor && id === state.group.id
      ? { group: state.group, member: state.member.userId === userId ? state.member : membership(userId) }
      : null,
  memberIds: async () => state.members.map((m) => m.id),
  setMuted: async (groupId: number, userId: number) =>
    state.members.some((m) => m.groupId === groupId && m.id === userId),
  membersOf: async () =>
    state.members.map((m) => ({
      ...m,
      unread: m.id === 7 ? (state.unread.get(m.groupId) ?? 0) : 0,
      clearedId: 0,
      muted: state.mutedMembers.has(m.id),
    })),
  lastMessages: async () => state.lastMessages,
  listGroups: async () => state.listGroups,
  contacts: async (id: number, members: number[], admin: boolean) => {
    state.contactCalls.push([id, members, admin]);
    return state.contacts;
  },
  hasActiveThread: async () => state.hasActiveThread,
  activeThreadPeers: async (_userId: number, ids: number[]) => new Set(state.hasActiveThread ? ids : []),
  blockedPairs: async (ids: number[]) =>
    state.blockedEither ? new Set([`${Math.min(...ids)}:${Math.max(...ids)}`]) : new Set<string>(),
  mentionedBy: async () => state.mentionedBy,
  messagesBetween: async () => state.messages,
  topMessageId: async () => state.top,
  markRead: async (...args: unknown[]) => {
    state.markReadCalls.push(args);
    return state.markRead;
  },
  lockTx: async () => state.lock,
  isMemberTx: async () => state.isMember,
  createTx: async (_tx: unknown, ownerId: number, title: string, at: number) => {
    state.group = group({ id: 3, title, ownerId, createdAt: at, lastAt: at });
    return state.group;
  },
  addMemberTx: async (_tx: unknown, groupId: number, userId: number, at: number) => {
    if (state.addMemberFails) throw new HttpError(400, "groupTooBig", { max: 10 });
    state.inserted.push({ groupId, userId, at });
  },
  addMembersTx: async (_tx: unknown, groupId: number, userIds: number[], at: number) => {
    if (state.addMemberFails) throw new HttpError(400, "groupTooBig", { max: 10 });
    for (const userId of userIds) state.inserted.push({ groupId, userId, at });
  },
  removeMemberTx: async (_tx: unknown, groupId: number, userId: number) => {
    state.removedMembers.push({ groupId, userId });
  },
  updateTx: async (_tx: unknown, id: number, set: Record<string, unknown>) => {
    state.updates.push({ id, set });
    state.group = { ...state.group, ...set } as Group;
    return state.group;
  },
  dropTx: async (_tx: unknown, id: number) => {
    state.dropped.push(id);
  },
  longestMemberTx: async () => state.longest,
  addMessageTx: async (_tx: unknown, groupId: number, senderId: number, body: string, event: string | null) => {
    state.addedMessages.push({ groupId, senderId, body, event });
    const id = state.nextMessageId++;
    state.messageById = message({ id, groupId, senderId, body, event, name: username(senderId) });
    return id;
  },
  sentSinceTx: async (_tx: unknown, _uid: number, since: number) => (since > 0 ? state.sentMinute : state.sentDay),
  createdSinceTx: async () => state.createdSince,
  findGroup: async () => state.findGroupResult,
  messageById: async () => state.messageById,
  findMessage: async () => state.findMessage,
  ownMessage: async () => state.ownMessage,
  softDeleteTx: async () => state.softRemoved,
  unreadGroups: async () => 0,
  unreadGroupsFor: async () => new Map(),
}));

const username = (id: number) => (id === 7 ? "me" : id === 8 ? "other" : "third");

const groups = await import("./groups");

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("Expected the call to fail");
};

beforeEach(() => {
  state.group = group();
  state.member = membership(7);
  state.groupFor = true;
  state.members = [person(7, "me"), person(8, "other")].map((p) => ({ ...p, groupId: 3 }));
  state.lastMessages = [message()];
  state.unread = new Map([[3, 2]]);
  state.mutedMembers = new Set();
  state.listGroups = [{ group: group(), member: membership(7) }];
  state.contacts = [];
  state.contactCalls = [];
  state.hasActiveThread = true;
  state.mentionedBy = [];
  state.messages = [];
  state.messageIds = [];
  state.top = 50;
  state.markRead = 40;
  state.createdSince = 0;
  state.sentMinute = 0;
  state.sentDay = 0;
  state.findGroupResult = group();
  state.messageById = message();
  state.findMessage = null;
  state.ownMessage = null;
  state.softRemoved = null;
  state.lock = true;
  state.isMember = true;
  state.longest = null;
  state.blocked = new Set();
  state.blockedEither = false;
  state.followers = new Set();
  state.pushes = [];
  state.many = [];
  state.mails = [];
  state.flags = [];
  state.removed = [];
  state.events = [];
  state.inserted = [];
  state.removedMembers = [];
  state.updates = [];
  state.dropped = [];
  state.addedMessages = [];
  state.statusChanges = [];
  state.markReadCalls = [];
  state.reactions = [];
  state.toggleArgs = [];
  state.canPostFails = false;
  state.gateFails = false;
  state.addMemberFails = false;
  state.checkUnsendFails = false;
  state.nextMessageId = 100;
});

test("list shapes groups with members, the newest line and unread counts", async () => {
  const result = await groups.list(me, 500, 100);

  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    id: 3,
    title: "Band",
    owner: 7,
    members: [expect.objectContaining({ id: 7 }), expect.objectContaining({ id: 8 })],
    last: { body: "Hello", name: "other" },
    unread: 2,
  });
});

test("list keeps membership lines but drops lines from a blocked sender", async () => {
  state.lastMessages = [
    message({ id: 10, senderId: 8, body: "Visible" }),
    message({ id: 11, senderId: 9, body: "Hidden" }),
    message({ id: 12, senderId: 9, body: "me added third", event: "added" }),
  ];
  state.blocked = new Set([9]);

  const [summary] = await groups.list(me, 500, 100);

  expect(summary!.last).toMatchObject({ id: 12, body: "me added third", event: "added" });
});

test("candidates excludes current members and people who cannot be messaged", async () => {
  state.contacts = [person(9, "third")];
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(8, "other"), groupId: 3 },
  ];
  state.followers = new Set([9]);

  const result = await groups.candidates(me, 3);

  expect(result.users).toEqual([person(9, "third")]);
  expect(result.size).toBe(10);
  expect(state.contactCalls).toEqual([[7, [7, 8], false]]);
});

test("candidates refuses a group the viewer is not in", async () => {
  state.groupFor = false;

  expect((await failure(groups.candidates(me, 3))).key).toBe("conversationNotFound");
});

test("create refuses a bad title, too few people and too many people", async () => {
  expect((await failure(groups.create(me, "x".repeat(81), [8, 9]))).key).toBe("groupNameTooLong");
  expect((await failure(groups.create(me, "Band", [8]))).key).toBe("pickLeastTwoPeopleGroup");

  state.findUser = (id: number) => person(id, `user${id}`) as unknown as User;
  const ids = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11];
  expect((await failure(groups.create(me, "Band", ids))).key).toBe("groupTooBig");
});

test("create removes duplicates and the creator before counting", async () => {
  state.findUser = (id: number) => (id === 8 ? other : id === 9 ? third : id === 7 ? me : null);

  await groups.create(me, "  Band  ", [7, 8, 9, 9, 9]);

  expect(state.inserted.map((m) => m.userId)).toEqual([8, 9]);
  expect(state.events).toEqual(["begin", "commit"]);
  expect(state.addedMessages[0]).toMatchObject({
    senderId: 7,
    body: "me started the group with other, third",
    event: "created",
  });
});

test("create checks every person can be added", async () => {
  state.findUser = () => null;
  expect((await failure(groups.create(me, "Band", [8, 9]))).key).toBe("userNotFound");

  state.findUser = (id: number) => (id === 8 ? other : third);
  state.gateFails = true;
  expect((await failure(groups.create(me, "Band", [8, 9]))).key).toBe("cantAddUser");

  state.gateFails = false;
  state.hasActiveThread = false;
  expect((await failure(groups.create(me, "Band", [8, 9]))).key).toBe("onlyAddPeopleAlreadyConversation");

  state.hasActiveThread = true;
  state.blockedEither = true;
  state.members = [{ ...person(8, "other"), groupId: 3 }];
  const result = await failure(groups.create(me, "Band", [8, 9]));
  expect(result.key).toBe("cantAddUser");
  expect(result.params).toEqual({ username: "third" });
});

test("create caps new groups per day unless the creator is staff", async () => {
  state.findUser = (id: number) => (id === 8 ? other : third);
  state.createdSince = 10;

  expect((await failure(groups.create(me, "Band", [8, 9]))).key).toBe("youveStartedLotGroupsToday");

  const admin = member(1, "admin", { isAdmin: true });
  state.findUser = (id: number) => (id === 8 ? other : id === 9 ? third : admin);
  await groups.create(admin, "Band", [8, 9]);
  expect(state.addedMessages[0]!.senderId).toBe(1);
});

test("create announces the group to its members and returns the new group", async () => {
  state.findUser = (id: number) => (id === 8 ? other : third);

  const result = await groups.create(me, "Band", [8, 9]);

  expect(state.inserted.map((m) => m.userId)).toEqual([8, 9]);
  expect(result.group).toMatchObject({ id: 3, title: "Band", owner: 7 });
  expect(result.message).toMatchObject({ event: "created", name: "me" });
  expect(state.pushes.map((p) => p.userId)).toEqual([8]);
  expect(state.pushes[0]!.event).toMatchObject({
    t: "dm-group",
    groupId: 3,
    group: expect.objectContaining({ id: 3, title: "Band" }),
  });
});

test("sharesLink is true only when an unblocked member sent the link", async () => {
  expect(await groups.sharesLink(me, 3, "https://example.test")).toBe(false);

  state.mentionedBy = [8];
  expect(await groups.sharesLink(me, 3, "https://example.test")).toBe(true);

  state.blocked = new Set([8]);
  expect(await groups.sharesLink(me, 3, "https://example.test")).toBe(false);
});

test("page filters blocked senders but keeps membership lines", async () => {
  state.messages = [
    message({ id: 10, senderId: 8, body: "Hidden" }),
    message({ id: 11, senderId: 9, body: "Shown" }),
    message({ id: 12, senderId: 9, body: "me added other", event: "added" }),
  ];
  state.blocked = new Set([8]);

  const page = await groups.page("en" as Locale, me, 3, 100);

  expect(page.messages.map((m) => m.id)).toEqual([12, 11]);
  expect(page.messages[0]).toMatchObject({ event: "added" });
  expect(page.group.id).toBe(3);
  expect(page.size).toBe(10);
});

test("page reports more when a 51st message exists", async () => {
  state.messages = Array.from({ length: 51 }, (_, i) => message({ id: 50 - i }));
  state.messageIds = Array.from({ length: 50 }, (_, i) => 50 - i);

  const page = await groups.page("en" as Locale, me, 3, 100);

  expect(page.messages).toHaveLength(50);
  expect(page.more).toBe(true);
});

test("page explains a suspended or muted account", async () => {
  state.groupFor = true;
  state.messages = [];
  state.members = [{ ...person(7, "me"), groupId: 3 }];

  const page = await groups.page("en" as Locale, member(7, "me", { suspended: true }), 3, 100);
  expect(page.can).toBe(false);
  expect(page.why).toBe("errors.suspendedFromPostingNotice");

  const muted = await groups.page("en" as Locale, member(7, "me", { dmMuted: true }), 3, 100);
  expect(muted.why).toBe("errors.messagingOffNotice");
});

test("page refuses a group the viewer is not in", async () => {
  state.groupFor = false;

  expect((await failure(groups.page("en" as Locale, me, 3, 100))).key).toBe("conversationNotFound");
});

test("send refuses a missing group, empty body and overlong body", async () => {
  state.groupFor = false;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("conversationNotFound");

  state.groupFor = true;
  expect((await failure(groups.send(me, 3, "  "))).key).toBe("writeMessageFirst");
  expect((await failure(groups.send(me, 3, "x".repeat(2001)))).key).toBe("messageTooLong");
});

test("send refuses a muted account and a group that vanished inside the lock", async () => {
  state.canPostFails = true;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("messagingTurnedOffAccount");

  state.canPostFails = false;
  state.lock = false;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("conversationNotFound");

  state.lock = true;
  state.isMember = false;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("conversationNotFound");
});

test("send applies both rate limits before writing", async () => {
  state.sentMinute = 20;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("youreSendingMessagesTooQuickly");

  state.sentMinute = 0;
  state.sentDay = 500;
  expect((await failure(groups.send(me, 3, "Hello"))).key).toBe("youveReachedTodaysMessageLimit");
  expect(state.addedMessages).toEqual([]);
});

test("send writes the line, announces it and mails the other members", async () => {
  const result = await groups.send(me, 3, "  Hello  ");

  expect(state.addedMessages).toEqual([{ groupId: 3, senderId: 7, body: "Hello", event: null }]);
  expect(result.message).toMatchObject({ id: 100, body: "Hello", from: 7 });
  expect(state.mails).toEqual([[other, "me", "g3", false, "Hello"]]);
  expect(state.pushes.map((p) => p.userId)).toEqual([8]);
});

test("a muted group still delivers the message without a toast or email", async () => {
  state.mutedMembers.add(8);
  await groups.send(me, 3, "Hello");

  const event = state.pushes.find((p) => p.userId === 8)?.event;
  expect(event).toMatchObject({ t: "dm-group", groupId: 3, muted: true, message: { body: "Hello" } });
  expect(event).not.toHaveProperty("toast");
  expect(state.mails).toEqual([]);
});

test("only group members can mute, and only their own sessions receive the change", async () => {
  expect((await failure(groups.mute(third, 3, true))).status).toBe(404);
  expect((await failure(groups.mute(me, 3, "false"))).key).toBe("invalidBoolean");
  const event = await groups.mute(me, 3, true);
  expect(event).toMatchObject({ t: "dm-mute", kind: "group", id: 3, muted: true });
  expect(state.pushes).toEqual([{ userId: 7, event }]);
});

test("read clamps to the newest message and pushes counts when it advances", async () => {
  const result = await groups.read(me, 3, 45);

  expect(state.markReadCalls).toEqual([[3, 7, 45]]);
  expect(state.pushes).toEqual([{ userId: 7, event: { t: "dm-counts", counts: { unread: 1, requests: 0 } } }]);
  expect(result).toEqual({ ok: true, counts: { unread: 1, requests: 0 } });
});

test("read pushes nothing when the marker did not move", async () => {
  state.markRead = 5;
  state.member = membership(7, { readId: 10 });

  await groups.read(me, 3, 45);

  expect(state.pushes).toEqual([]);
});

test("rename is only for the owner, needs a new name and records the change", async () => {
  state.group = group({ ownerId: 8 });
  expect((await failure(groups.rename(me, 3, "New"))).key).toBe("onlyGroupsOwnerDo");

  state.group = group();
  expect((await failure(groups.rename(me, 3, "Band"))).key).toBe("thatsAlreadyGroupsName");

  const result = await groups.rename(me, 3, "New name");
  expect(state.updates).toEqual([{ id: 3, set: { title: "New name" } }]);
  expect(state.addedMessages[0]).toMatchObject({
    body: 'me named the group "New name"',
    event: "title",
  });
  expect(result.group.title).toBe("New name");
});

test("rename to nothing records that the name was removed", async () => {
  await groups.rename(me, 3, "");

  expect(state.addedMessages[0]!.body).toBe("me removed the group's name");
});

test("addMember checks ownership and whether the person can be added", async () => {
  state.group = group({ ownerId: 8 });
  expect((await failure(groups.addMember(me, 3, 9))).key).toBe("onlyGroupsOwnerDo");

  state.group = group();
  state.findUser = () => null;
  expect((await failure(groups.addMember(me, 3, 9))).key).toBe("userNotFound");

  state.findUser = (id: number) => (id === 9 ? third : null);
  state.hasActiveThread = false;
  expect((await failure(groups.addMember(me, 3, 9))).key).toBe("onlyAddPeopleAlreadyConversation");

  state.hasActiveThread = true;
  state.members = [{ ...person(9, "third"), groupId: 3 }];
  expect((await failure(groups.addMember(me, 3, 9))).key).toBe("alreadyInGroup");

  state.members = [{ ...person(7, "me"), groupId: 3 }];
  state.addMemberFails = true;
  expect((await failure(groups.addMember(me, 3, 9))).key).toBe("groupTooBig");
});

test("addMember adds the person and records the membership line", async () => {
  state.findUser = (id: number) => (id === 9 ? third : null);
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(8, "other"), groupId: 3 },
  ];

  const result = await groups.addMember(me, 3, 9);

  expect(state.inserted).toEqual([{ groupId: 3, userId: 9, at: 1_000 }]);
  expect(state.addedMessages[0]).toMatchObject({ body: "me added third", event: "added" });
  expect(result.group.id).toBe(3);
});

test("removeMember needs a target in the group and cannot be used on yourself", async () => {
  state.findUser = (id: number) => (id === 9 ? third : null);
  state.groupFor = true;
  state.members = [{ ...person(7, "me"), groupId: 3 }];

  state.findUser = () => null;
  expect((await failure(groups.removeMember(me, 3, 9))).key).toBe("personIsntGroup");

  state.findUser = (id: number) => (id === me.id ? me : null);
  expect((await failure(groups.removeMember(me, 3, 7))).key).toBe("leaveGroupInstead");
});

test("removeMember removes the membership and tells the removed person", async () => {
  state.findUser = (id: number) => (id === 9 ? third : null);
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(9, "third"), groupId: 3 },
  ];

  await groups.removeMember(me, 3, 9);

  expect(state.removedMembers).toEqual([{ groupId: 3, userId: 9 }]);
  expect(state.addedMessages[0]).toMatchObject({ body: "me removed third", event: "removed" });
  expect(state.pushes.map((p) => p.userId)).toContain(9);
  expect(state.pushes.find((p) => p.userId === 9)!.event).toMatchObject({ t: "dm-group-gone" });
});

test("makeOwner requires ownership and another member", async () => {
  state.group = group({ ownerId: 8 });
  expect((await failure(groups.makeOwner(me, 3, 9))).key).toBe("onlyGroupsOwnerDo");

  state.group = group();
  state.findUser = () => null;
  expect((await failure(groups.makeOwner(me, 3, 9))).key).toBe("personIsntGroup");

  state.findUser = (id: number) => (id === me.id ? me : null);
  expect((await failure(groups.makeOwner(me, 3, 7))).key).toBe("youreAlreadyOwner");
});

test("makeOwner passes the group to the other member", async () => {
  state.findUser = (id: number) => (id === 9 ? third : null);
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(9, "third"), groupId: 3 },
  ];

  await groups.makeOwner(me, 3, 9);

  expect(state.updates).toEqual([{ id: 3, set: { ownerId: 9 } }]);
  expect(state.addedMessages[0]).toMatchObject({ body: "me made third the owner", event: "owner" });
});

test("leave hands the group to the longest member when the owner leaves", async () => {
  state.longest = { id: 8, username: "other" };
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(8, "other"), groupId: 3 },
  ];

  const result = await groups.leave(me, 3);

  expect(state.removedMembers).toEqual([{ groupId: 3, userId: 7 }]);
  expect(state.updates).toEqual([{ id: 3, set: { ownerId: 8 } }]);
  expect(state.addedMessages[0]).toMatchObject({
    body: "me left the group, so other is now the owner",
    event: "left",
  });
  expect(result).toEqual({ ok: true, counts: { unread: 7, requests: 0 } });
});

test("a non-owner leaving records a plain departure", async () => {
  state.group = group({ ownerId: 8 });
  state.longest = { id: 9, username: "third" };

  await groups.leave(me, 3);

  expect(state.updates).toEqual([]);
  expect(state.addedMessages[0]!.body).toBe("me left the group");
});

test("the last member out deletes the group", async () => {
  state.longest = null;

  const result = await groups.leave(me, 3);

  expect(state.dropped).toEqual([3]);
  expect(result).toEqual({ ok: true, counts: { unread: 1, requests: 0 } });
  expect(state.pushes).toEqual([
    { userId: 7, event: { t: "dm-group-gone", groupId: 3, counts: { unread: 1, requests: 0 } } },
  ]);
  expect(state.addedMessages).toEqual([]);
});

test("leave refuses a group the viewer is not in", async () => {
  state.groupFor = false;

  expect((await failure(groups.leave(me, 3))).key).toBe("conversationNotFound");
});

test("unsend needs a current group message and announces its removal", async () => {
  expect((await failure(groups.unsend(me, 10))).key).toBe("messageNotFound");

  state.ownMessage = message({ senderId: 7 });
  state.groupFor = false;
  expect((await failure(groups.unsend(me, 10))).key).toBe("conversationNotFound");

  state.groupFor = true;
  state.checkUnsendFails = true;
  expect((await failure(groups.unsend(me, 10))).key).toBe("messagesOnlyUnsent15Minutes");
});

test("unsend soft deletes the message through the announcement path", async () => {
  state.ownMessage = message({ id: 10, senderId: 7 });
  state.softRemoved = { id: 10, groupId: 3 };

  expect(await groups.unsend(me, 10)).toEqual({ ok: true });
  expect(state.removed).toEqual([{ id: 10, groupId: 3 }]);
});

test("react needs a group message the viewer can see and an open, unmuted account", async () => {
  expect((await failure(groups.react(me, 10, "❤️"))).key).toBe("messageNotFound");

  state.findMessage = message({ id: 10 });
  state.groupFor = false;
  expect((await failure(groups.react(me, 10, "❤️"))).key).toBe("conversationNotFound");

  state.groupFor = true;
  state.member = membership(7, { clearedId: 10 });
  expect((await failure(groups.react(me, 10, "❤️"))).key).toBe("messageNotFound");

  state.member = membership(7);
  state.canPostFails = true;
  expect((await failure(groups.react(me, 10, "❤️"))).key).toBe("messagingTurnedOffAccount");

  state.canPostFails = false;
  state.findMessage = message({ id: 10, deletedAt: 50 });
  expect((await failure(groups.react(me, 10, "❤️"))).key).toBe("cantReactMessage");
});

test("react toggles and pushes to the unblocked audience", async () => {
  state.findMessage = message({ id: 10, senderId: 8 });
  state.reactions = [{ emoji: "❤️", users: [7] }];

  expect(await groups.react(me, 10, "❤️")).toEqual({ reactions: state.reactions });

  expect(state.toggleArgs).toEqual([["group", 10, 7, "❤️"]]);
  expect(state.many).toEqual([
    {
      userIds: [7, 8],
      event: { t: "dm-group-react", groupId: 3, id: 10, reactions: state.reactions },
    },
  ]);
});

test("relayGroupTyping reaches only other unblocked members", async () => {
  state.findUser = (id: number) => (id === 7 ? me : null);
  state.members = [
    { ...person(7, "me"), groupId: 3 },
    { ...person(8, "other"), groupId: 3 },
  ];

  await groups.relayGroupTyping(7, 3);

  expect(state.many).toEqual([{ userIds: [8], event: { t: "dm-group-typing", groupId: 3, name: "me" } }]);
});

test("relayGroupTyping stays quiet without a group or account", async () => {
  state.groupFor = false;
  await groups.relayGroupTyping(7, 3);
  expect(state.many).toEqual([]);

  state.groupFor = true;
  state.findUser = () => null;
  await groups.relayGroupTyping(7, 3);
  expect(state.many).toEqual([]);
});
