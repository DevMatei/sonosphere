import { expect, mock, test } from "bun:test";
import type { DmGroup, DmGroupMessage, DmMessage, DmThread, DmUser } from "../shared/dm";

const store = new Map<string, unknown>();
const invalidated: string[] = [];

mock.module("./lib", () => ({
  mutate: (path: string, fn: (data: unknown) => unknown) => {
    if (store.has(path)) store.set(path, fn(store.get(path)));
  },
  invalidate: (path: string) => {
    invalidated.push(path);
  },
  invalidateMatching: (predicate: (path: string) => boolean) => {
    for (const path of store.keys()) if (predicate(path)) invalidated.push(path);
  },
}));

const dm = await import("./dm");

const me: DmUser = { id: 1, username: "me", realname: "Me", image: null };
const other: DmUser = { id: 2, username: "other", realname: "Other", image: null };

function message(id: number, body = `message ${id}`, from = 2): DmMessage {
  return { id, from, body, at: id, deleted: false, reactions: [] };
}

function thread(overrides: Partial<DmThread> = {}): DmThread {
  return {
    id: 1,
    user: other,
    status: "active",
    incoming: false,
    last: message(5),
    at: 5,
    unread: 0,
    muted: false,
    seen: 0,
    left: null,
    ...overrides,
  };
}

function group(overrides: Partial<DmGroup> = {}): DmGroup {
  return {
    id: 10,
    title: "Group",
    owner: 1,
    members: [me, other],
    last: { ...message(20, "group message"), name: "other", event: null },
    at: 20,
    unread: 0,
    muted: false,
    ...overrides,
  };
}

function groupMessage(id: number, body = `group ${id}`): DmGroupMessage {
  return { ...message(id, body), name: "other", event: null };
}

test("muting a conversation updates its cached state without removing or marking it read", () => {
  store.clear();
  const direct = thread({ unread: 2 });
  const shared = group({ id: direct.id, unread: 1 });
  store.set(dm.INBOX, list([direct], [shared]));
  store.set(dm.threadPath(direct.id), { thread: direct, messages: [direct.last] });
  store.set(dm.groupPath(shared.id), { group: shared, messages: [shared.last] });

  apply({ t: "dm-mute", kind: "thread", id: direct.id, muted: true, counts: { unread: 1, requests: 0 } });
  expect(store.get(dm.INBOX)).toMatchObject({ items: [{ id: direct.id, unread: 2, muted: true }], groups: [shared] });
  expect(store.get(dm.threadPath(direct.id))).toMatchObject({ thread: { muted: true }, messages: [direct.last] });

  apply({ t: "dm-mute", kind: "group", id: shared.id, muted: true, counts: { unread: 0, requests: 0 } });
  expect(store.get(dm.INBOX)).toMatchObject({ groups: [{ id: shared.id, unread: 1, muted: true }] });
  expect(store.get(dm.groupPath(shared.id))).toMatchObject({ group: { muted: true }, messages: [shared.last] });
  store.clear();
});

function list(items: DmThread[], groups: DmGroup[] = []) {
  return { items, groups, counts: { unread: 0, requests: 0 }, policy: "everyone", more: false };
}

function apply(event: unknown) {
  dm.applyDmEvent(event as never);
}

test("builds inbox, request and thread paths", () => {
  expect(dm.INBOX).toBe("/dm");
  expect(dm.REQUESTS).toBe("/dm?box=requests");
  expect(dm.threadPath(7)).toBe("/dm/thread/7");
  expect(dm.groupPath("8")).toBe("/dm/group/8");
});

test("unblocking refreshes relationship-sensitive data without unrelated requests", () => {
  const paths = ["/dm", "/blocks", "/dm/thread/9", "/dm/group/4", "/user?name=Other", "/user?name=someone", "/charts"];
  for (const path of paths) store.set(path, {});
  invalidated.length = 0;
  dm.refreshUnblockedUser("other", "/dm/thread/9");
  expect(invalidated).toEqual(paths.slice(0, 5));
  store.clear();
});

test("moves a conversation between the inbox and request lists", () => {
  store.set(dm.INBOX, list([thread()]));
  store.set(dm.REQUESTS, list([thread({ id: 9, incoming: true })]));
  const incoming = thread({ id: 9, incoming: true });

  dm.place(incoming);
  expect((store.get(dm.INBOX) as ReturnType<typeof list>).items.map((t) => t.id)).toEqual([1]);
  expect((store.get(dm.REQUESTS) as ReturnType<typeof list>).items[0]).toEqual(incoming);

  dm.place(null, incoming.id);
  expect((store.get(dm.REQUESTS) as ReturnType<typeof list>).items).toEqual([]);
});

test("adds and removes groups from the inbox", () => {
  store.set(dm.INBOX, list([], [group({ id: 9 })]));
  dm.placeGroup(group({ id: 10 }));
  expect((store.get(dm.INBOX) as ReturnType<typeof list>).groups.map((g) => g.id)).toEqual([10, 9]);

  dm.placeGroup(null, 10);
  expect((store.get(dm.INBOX) as ReturnType<typeof list>).groups.map((g) => g.id)).toEqual([9]);
});

test("applies a new thread message once and updates the preview", () => {
  const t = thread();
  const m = message(6);
  store.set(dm.INBOX, list([thread({ id: 2 })]));
  store.set(dm.REQUESTS, list([]));
  store.set(dm.threadPath(1), { thread: t, messages: [message(5)] });

  apply({ t: "dm", thread: t, message: m });
  apply({ t: "dm", thread: t, message: m });

  const inbox = store.get(dm.INBOX) as ReturnType<typeof list>;
  expect(inbox.items[0]?.id).toBe(1);
  const page = store.get(dm.threadPath(1)) as { thread: DmThread; messages: DmMessage[] };
  expect(page.messages.map((x) => x.id)).toEqual([5, 6]);
  expect(page.thread).toEqual(t);
});

test("updates thread metadata without duplicating messages", () => {
  const updated = thread({ seen: 4 });
  store.set(dm.INBOX, list([thread()]));
  store.set(dm.REQUESTS, list([]));
  store.set(dm.threadPath(1), { thread: thread(), messages: [message(5)] });

  apply({ t: "dm-thread", thread: updated });

  const page = store.get(dm.threadPath(1)) as { thread: DmThread; messages: DmMessage[] };
  expect(page.thread.seen).toBe(4);
  expect(page.messages).toHaveLength(1);
});

test("marks a deleted message in both the list preview and the thread", () => {
  const deleted = message(5, "gone");
  store.set(dm.INBOX, list([thread()]));
  store.set(dm.REQUESTS, list([]));
  store.set(dm.threadPath(1), { thread: thread(), messages: [deleted, message(6)] });

  apply({ t: "dm-deleted", threadId: 1, id: 5, counts: { unread: 0, requests: 0 } });

  const inbox = store.get(dm.INBOX) as ReturnType<typeof list>;
  expect(inbox.items[0]?.last).toEqual({ ...deleted, body: "", deleted: true, reactions: [] });
  const page = store.get(dm.threadPath(1)) as { thread: DmThread; messages: DmMessage[] };
  expect(page.messages[0]?.deleted).toBe(true);
  expect(page.messages[0]?.body).toBe("");
  expect(page.messages[1]?.body).toBe("message 6");
});

test("adds a group message and keeps groups ordered by activity", () => {
  store.set(dm.INBOX, list([], [group({ id: 10 }), group({ id: 11 })]));
  const m = groupMessage(21);
  apply({
    t: "dm-group",
    groupId: 10,
    message: m,
    counts: { unread: 1, requests: 0 },
    unread: 2,
  });

  const inbox = store.get(dm.INBOX) as ReturnType<typeof list>;
  expect(inbox.groups.map((g) => g.id)).toEqual([10, 11]);
  expect(inbox.groups[0]?.last).toEqual(m);
  expect(inbox.groups[0]?.unread).toBe(2);
});

test("invalidates the inbox when a group message arrives for an unknown group", () => {
  store.clear();
  invalidated.length = 0;
  store.set(dm.INBOX, list([], [group({ id: 11 })]));
  apply({
    t: "dm-group",
    groupId: 10,
    message: groupMessage(21),
    counts: { unread: 1, requests: 0 },
    unread: 1,
  });
  expect(invalidated).toEqual([dm.INBOX]);
});

test("does not replace a newer cached group preview with an older message", () => {
  const cached = group({ id: 10, last: groupMessage(30) });
  store.set(dm.INBOX, list([], [cached]));
  apply({
    t: "dm-group",
    groupId: 10,
    message: groupMessage(21),
    counts: { unread: 0, requests: 0 },
    unread: 0,
  });
  const inbox = store.get(dm.INBOX) as ReturnType<typeof list>;
  expect(inbox.groups[0]?.last?.id).toBe(30);
});

test("adds a new group from a full group event and sorts its messages", () => {
  const g = group({ id: 12, last: null, at: 0 });
  store.set(dm.INBOX, list([], []));
  store.set(dm.groupPath(12), { group: g, messages: [groupMessage(40)] });
  apply({ t: "dm-group", group: g, message: groupMessage(39), counts: { unread: 0, requests: 0 }, unread: 0 });

  const page = store.get(dm.groupPath(12)) as { group: DmGroup; messages: DmGroupMessage[] };
  expect(page.group.id).toBe(12);
  expect(page.messages.map((m) => m.id)).toEqual([39, 40]);
});

test("removes and deletes groups", () => {
  store.set(dm.INBOX, list([], [group({ id: 10 }), group({ id: 11 })]));
  apply({ t: "dm-group-gone", groupId: 10, counts: { unread: 0, requests: 0 } });
  expect((store.get(dm.INBOX) as ReturnType<typeof list>).groups.map((g) => g.id)).toEqual([11]);

  const m = groupMessage(20);
  store.set(dm.INBOX, list([], [group({ id: 11, last: m })]));
  store.set(dm.groupPath(11), { group: group({ id: 11 }), messages: [m] });
  apply({ t: "dm-group-deleted", groupId: 11, id: 20, counts: { unread: 0, requests: 0 } });

  const inbox = store.get(dm.INBOX) as ReturnType<typeof list>;
  expect(inbox.groups[0]?.last).toEqual({ ...m, body: "", deleted: true, reactions: [] });
  const page = store.get(dm.groupPath(11)) as { messages: DmGroupMessage[] };
  expect(page.messages[0]?.deleted).toBe(true);
});

test("updates reactions on direct and group messages", () => {
  store.set(dm.threadPath(1), { thread: thread(), messages: [message(5), message(6)] });
  apply({ t: "dm-react", threadId: 1, id: 5, reactions: [{ emoji: "❤️", users: [1] }] });
  const page = store.get(dm.threadPath(1)) as { messages: DmMessage[] };
  expect(page.messages[0]?.reactions).toEqual([{ emoji: "❤️", users: [1] }]);
  expect(page.messages[1]?.reactions).toEqual([]);

  store.set(dm.groupPath(10), { group: group(), messages: [groupMessage(20)] });
  apply({ t: "dm-group-react", groupId: 10, id: 20, reactions: [{ emoji: "🔥", users: [2] }] });
  const groupPage = store.get(dm.groupPath(10)) as { messages: DmGroupMessage[] };
  expect(groupPage.messages[0]?.reactions).toEqual([{ emoji: "🔥", users: [2] }]);
});

test("advances the seen marker to the newest read message", () => {
  store.set(dm.INBOX, list([thread({ seen: 3 })]));
  store.set(dm.REQUESTS, list([]));
  store.set(dm.threadPath(1), { thread: thread({ seen: 3 }), messages: [] });
  apply({ t: "dm-read", threadId: 1, seen: 5 });

  const page = store.get(dm.threadPath(1)) as { thread: DmThread };
  expect(page.thread.seen).toBe(5);
  expect((store.get(dm.INBOX) as ReturnType<typeof list>).items[0]?.seen).toBe(5);

  apply({ t: "dm-read", threadId: 1, seen: 4 });
  expect((store.get(dm.threadPath(1)) as { thread: DmThread }).thread.seen).toBe(5);
});

test("ignores unrelated live events", () => {
  expect(() => apply({ t: "dm-typing", threadId: 1 })).not.toThrow();
});

test("names groups by title or by the other members", () => {
  expect(dm.groupName(group({ title: "Band" }), 1)).toBe("Band");
  expect(dm.groupName(group({ title: "" }), 1)).toBe("other");
  expect(dm.groupName(group({ title: "", members: [me] }), 1)).toBe("Just you");
});
