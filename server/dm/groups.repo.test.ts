import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

const group = (id: number, title = "Band", owner = 7) => [id, title, owner, 100, 200];
const member = (groupId: number, userId: number, joinedAt = 100, readId = 0, clearedId = 0, unread = 0) => [
  groupId,
  userId,
  joinedAt,
  readId,
  clearedId,
  unread,
  false,
];
const message = (
  id: number,
  groupId: number,
  senderId: number,
  body: string,
  event: string | null = null,
  name = "member"
) => [id, groupId, senderId, body, event, 100 + id, null, null, name];

const state = {
  queries: [] as Query[],
  group: null as unknown[] | null,
  groupFor: [] as unknown[][],
  lock: false,
  isMember: false,
  members: [] as unknown[][],
  memberIds: [] as unknown[][],
  listGroups: [] as { group: unknown[]; member: unknown[] }[],
  contacts: [] as unknown[][],
  activeThread: false,
  peers: [] as unknown[][],
  pairs: [] as unknown[][],
  lastMessages: [] as unknown[][],
  message: null as unknown[][] | null,
  messages: [] as unknown[][],
  messageIds: [] as unknown[][],
  senders: [] as unknown[][],
  counts: [] as unknown[][],
  top: 0,
  longest: [] as unknown[][],
  equipped: [] as unknown[][],
  updated: [] as unknown[][],
  updatedGroup: [] as unknown[][],
  insertedGroup: [] as unknown[][],
  insertedMessage: [] as unknown[][],
  executeRows: [] as unknown[],
  removed: false,
  reportMessage: null as unknown[][] | null,
  reportBatch: [] as unknown[][],
  near: [] as unknown[][],
  peopleNames: [] as unknown[][],
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.toLowerCase();
  if (query.startsWith("insert into")) {
    if (query.includes('"dm_groups"')) return { rows: state.insertedGroup };
    if (query.includes('"dm_group_messages"')) return { rows: state.insertedMessage };
    return { rows: [] };
  }
  if (query.startsWith("update")) {
    if (query.includes('"dm_groups"')) return { rows: state.updatedGroup };
    if (query.includes('"dm_group_messages"')) return { rows: state.updated };
    if (query.includes('"dm_group_members"')) return { rows: state.updated };
    return { rows: [] };
  }
  if (query.startsWith("delete")) return { rows: [] };
  if (query.includes("unnest(")) return { rows: state.executeRows };
  if (query.includes('from "user_equipped"')) return { rows: state.equipped };
  if (query.includes('select "group_id", count(*)')) return { rows: state.counts };
  if (query.includes("count(*)")) return { rows: state.counts };
  if (query.includes("max(")) return { rows: [[state.top]] };
  if (query.includes("select 1") && query.includes('"dm_threads"')) return { rows: state.activeThread ? [[1]] : [] };
  if (query.includes("select 1")) return { rows: state.removed ? [[1]] : [] };
  if (query.includes("strpos(")) return { rows: state.senders };
  if (query.includes('select "id" from "dm_group_messages"')) return { rows: state.messageIds };
  if (query.includes("distinct on")) return { rows: state.lastMessages };
  if (query.includes('select "user_id" from "dm_group_members"')) return { rows: state.memberIds };
  if (query.includes("for update")) return { rows: state.lock ? [[1]] : [] };
  if (query.includes('"users"."username"') && query.includes('from "dm_group_members"') && !query.includes("order by"))
    return { rows: state.peopleNames };
  if (query.includes("join lateral") && query.includes('"report_message"')) return { rows: state.reportBatch };
  if (query.includes('"dm_groups"."title"') && query.includes('from "dm_group_messages"'))
    return { rows: state.reportMessage ?? [] };
  if (query.includes('from "dm_group_members"') && query.includes('inner join "users"')) {
    if (query.includes("order by") && query.includes("limit") && !query.includes('"dm_group_messages"'))
      return { rows: state.longest };
    return { rows: state.members };
  }
  if (query.includes('from "dm_threads"') && query.includes("inner join") && query.includes('"users"'))
    return { rows: state.contacts };
  if (query.includes('select "user_lo", "user_hi" from "dm_threads"')) return { rows: state.peers };
  if (query.includes('from "blocks"')) return { rows: state.pairs };
  if (query.includes('from "dm_threads"')) return { rows: state.activeThread ? [[1]] : [] };
  if (query.includes('from "dm_group_members"') && query.includes('select "user_id"')) return { rows: state.memberIds };
  if (query.includes('from "dm_groups"') && query.includes("inner join") && query.includes("order by"))
    return { rows: state.listGroups };
  if (query.includes('from "dm_groups"') && query.includes("inner join")) return { rows: state.groupFor };
  if (query.includes('from "dm_groups"')) return { rows: state.group ? [state.group] : [] };
  if (query.includes('from "dm_group_messages"') && query.includes("inner join") && query.includes("order by")) {
    if (query.includes("between")) {
      const [, from, to, limit] = params as number[];
      const within = state.near.filter(([id]) => Number(id) >= from! && Number(id) <= to!);
      return { rows: (query.includes(" desc") ? within.reverse() : within).slice(0, limit) };
    }
    return { rows: state.messages };
  }
  if (query.includes('from "dm_group_messages"')) return { rows: state.message ?? [] };
  return { rows: [] };
});

mock.module("../db/client", () => ({ db }));
mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(`${status}:${key}`), { status, key });
  },
}));

const repo = await import("./groups.repo");

beforeEach(() => {
  state.queries = [];
  state.group = null;
  state.groupFor = [];
  state.lock = false;
  state.isMember = false;
  state.members = [];
  state.memberIds = [];
  state.listGroups = [];
  state.contacts = [];
  state.activeThread = false;
  state.peers = [];
  state.pairs = [];
  state.lastMessages = [];
  state.message = null;
  state.messages = [];
  state.messageIds = [];
  state.senders = [];
  state.counts = [];
  state.top = 0;
  state.longest = [];
  state.equipped = [];
  state.updated = [];
  state.updatedGroup = [];
  state.insertedGroup = [];
  state.insertedMessage = [];
  state.executeRows = [];
  state.removed = false;
  state.reportMessage = null;
  state.near = [];
  state.peopleNames = [];
});

test("findGroup reads one group or nothing", async () => {
  state.group = group(3, "Band", 8) as unknown[];

  expect(await repo.findGroup(3)).toEqual({ id: 3, title: "Band", ownerId: 8, createdAt: 100, lastAt: 200 });
  expect(state.queries[0]!.params).toEqual([3, 1]);

  state.group = null;
  expect(await repo.findGroup(4)).toBeNull();
});

test("groupFor only finds the group for a member", async () => {
  state.groupFor = [[...group(3), ...member(3, 7, 100, 5, 0)]] as unknown[][];

  expect(await repo.groupFor(3, 7)).toEqual({
    group: { id: 3, title: "Band", ownerId: 7, createdAt: 100, lastAt: 200 },
    member: { groupId: 3, userId: 7, joinedAt: 100, readId: 5, clearedId: 0, unread: 0, muted: false },
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('inner join "dm_group_members"');
  expect(query!.params).toEqual([3, 7, 1]);
});

test("groupFor reports a non-member as missing", async () => {
  expect(await repo.groupFor(3, 9)).toBeNull();
});

test("lockTx only reports true when the row was locked", async () => {
  expect(await repo.lockTx(db as never, 3)).toBe(false);
  expect(state.queries[0]!.sql).toContain("for update");

  state.lock = true;
  expect(await repo.lockTx(db as never, 3)).toBe(true);
});

test("isMemberTx checks the membership inside the transaction", async () => {
  expect(await repo.isMemberTx(db as never, 3, 7)).toBe(false);

  state.memberIds = [[7]];
  expect(await repo.isMemberTx(db as never, 3, 7)).toBe(true);
  expect(state.queries[1]!.params).toEqual([3, 7, 1]);
});

test("membersOf returns people in joining order with their group", async () => {
  state.members = [
    [true, null, null, null, 7, "member", "Member", null, 3],
    [true, null, null, null, 8, "other", "Other", "img-8", 3],
  ];
  state.equipped = [[7, "accessory", "ears.cat", "{}"]];

  const members = await repo.membersOf([3]);

  expect(members[0]).toMatchObject({ id: 7, username: "member", groupId: 3, cosmetics: [{ id: "ears.cat" }] });
  expect(members[1]).toMatchObject({ id: 8, groupId: 3, cosmetics: [] });
  expect(state.queries[0]!.sql).toContain('order by "dm_group_members"."joined_at" asc');
  expect(state.queries[0]!.params).toEqual([3]);
});

test("memberIds reads the member user ids", async () => {
  state.memberIds = [[7], [8]];

  expect(await repo.memberIds(3)).toEqual([7, 8]);
  expect(state.queries[0]!.params).toEqual([3]);
});

test("listGroups pages a viewer's groups by the last message", async () => {
  state.listGroups = [{ group: group(3), member: member(3, 7) }];

  await repo.listGroups(7, 500, 20);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_groups"."last_at" <');
  expect(query!.sql).toContain('order by "dm_groups"."last_at" desc');
  expect(query!.params).toEqual([7, 500, 20]);
});

test("contacts query only offers eligible people in accepted conversations", async () => {
  state.contacts = [[8, "peer", "Peer", null]];

  const contacts = await repo.contacts(7, [9], false);

  expect(contacts[0]).toMatchObject({ id: 8, username: "peer" });
  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_threads"."status" =');
  expect(query!.sql).toContain('"users"."image_id"');
  expect(query!.sql).toContain("limit");
  expect(query!.sql).toContain('from "blocks"');
  expect(query!.sql).toContain('from "follows"');
  expect(query!.params).toContain("following");
  expect(query!.params).toContain(9);
  expect(state.queries).toHaveLength(1);
});

test("activeThreadPeers returns the accepted counterparts", async () => {
  state.peers = [
    [7, 8],
    [9, 7],
  ];

  expect(await repo.activeThreadPeers(7, [8, 9, 10])).toEqual(new Set([8, 9]));

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_threads"."status" =');
  expect(query!.params).toEqual(["active", 7, 8, 9, 10, 7, 8, 9, 10]);
});

test("blockedPairs keeps only blocks between the selected people", async () => {
  state.pairs = [
    [7, 8],
    [9, 8],
  ];

  expect(await repo.blockedPairs([7, 8, 9])).toEqual(new Set(["7:8", "8:9"]));
  expect(state.queries[0]!.params).toEqual([7, 8, 9, 7, 8, 9]);
});

test("hasActiveThread orders the pair and requires an accepted thread", async () => {
  expect(await repo.hasActiveThread(8, 7)).toBe(false);
  expect(state.queries[0]!.params).toEqual([7, 8, "active", 1]);

  state.activeThread = true;
  expect(await repo.hasActiveThread(7, 8)).toBe(true);
});

test("lastMessages reads the newest line per group after the viewer cleared it", async () => {
  state.lastMessages = [message(9, 3, 8, "Hello")];

  expect(await repo.lastMessages([3], 7)).toHaveLength(1);

  const [query] = state.queries;
  expect(query!.sql).toContain("distinct on");
  expect(query!.sql).toContain('"dm_group_members"."cleared_id"');
  expect(query!.params).toEqual([7, 3]);
});

test("messageById returns the joined author name", async () => {
  state.message = [message(9, 3, 8, "Hello", null, "other")];

  expect(await repo.messageById(9)).toMatchObject({ id: 9, name: "other" });
  expect(state.queries[0]!.params).toEqual([9]);
});

test("unreadGroups counts groups with a line waiting", async () => {
  state.counts = [[3]];

  expect(await repo.unreadGroups(7)).toBe(3);

  const [query] = state.queries;
  expect(query!.sql).toContain('from "dm_group_members"');
  expect(query!.sql).toContain('"dm_group_members"."unread" >');
  expect(query!.sql).toContain('"dm_group_members"."muted" =');
  expect(query!.params).toEqual([7, 0, false]);
});

test("unreadGroupsFor skips the grouped query without viewers", async () => {
  expect((await repo.unreadGroupsFor([])).size).toBe(0);
  expect(state.queries).toEqual([]);
});

test("unreadGroupsFor maps the grouped rows", async () => {
  state.executeRows = [
    { id: 7, c: "2" },
    { id: 8, c: 1 },
  ];

  expect(await repo.unreadGroupsFor([7, 8])).toEqual(
    new Map([
      [7, 2],
      [8, 1],
    ])
  );
  expect(state.queries[0]!.params).toEqual([[7, 8]]);
});

test("topMessageId returns the newest id or zero", async () => {
  state.top = 42;
  expect(await repo.topMessageId(3)).toBe(42);
  expect(state.queries[0]!.sql).toContain("max(");

  state.top = 0;
  expect(await repo.topMessageId(3)).toBe(0);
});

test("messagesBetween pages backwards inside the group bounds", async () => {
  state.messages = [message(9, 3, 8, "Hello")];

  expect(await repo.messagesBetween(3, 5, 10, 51)).toHaveLength(1);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_group_messages"."id" >');
  expect(query!.sql).toContain('"dm_group_messages"."id" <');
  expect(query!.sql).toContain("json_agg(");
  expect(query!.params).toEqual([3, 5, 10, 51]);
});

test("group search applies the history cutoff and excludes deleted messages, events and blocked senders", async () => {
  await repo.searchMessages(
    3,
    { groupId: 3, userId: 7, joinedAt: 100, readId: 0, clearedId: 5, unread: 0, muted: false },
    10,
    "%foo%",
    26
  );
  const query = state.queries[0]!;
  expect(query.sql).toContain('"dm_group_messages"."group_id" =');
  expect(query.sql).toContain('"dm_group_messages"."id" >');
  expect(query.sql).toContain('"dm_group_messages"."deleted_at" is null');
  expect(query.sql).toContain('"dm_group_messages"."event" is null');
  expect(query.sql).toContain('not exists (select 1 from "blocks"');
  expect(query.params).toEqual([3, 5, 9, "%foo%", 7, 7, 26]);
});

test("mentionedBy returns distinct senders of a link, newest first limited", async () => {
  state.senders = [[7], [8]];

  expect(await repo.mentionedBy(3, 5, "https://example.test")).toEqual([7, 8]);

  const [query] = state.queries;
  expect(query!.sql).toContain("strpos(");
  expect(query!.sql).toContain('"dm_group_messages"."event" is null');
  expect(query!.params).toEqual([3, 5, "https://example.test", 50]);
});

test("markRead never lowers a member's read marker", async () => {
  state.updated = [[42]];

  expect(await repo.markRead(3, 7, 42)).toBe(42);

  const [query] = state.queries;
  expect(query!.sql).toContain("GREATEST(");
  expect(query!.params).toEqual([42, 42, 3, 7]);
});

test("markRead reports null for a non-member", async () => {
  expect(await repo.markRead(3, 9, 42)).toBeNull();
});

test("findMessage and ownMessage ignore membership event lines", async () => {
  state.message = [message(9, 3, 8, "Hello")];

  expect(await repo.findMessage(9)).toMatchObject({ id: 9 });
  expect(state.queries[0]!.sql).toContain('"dm_group_messages"."event" is null');

  state.message = [message(9, 3, 8, "Hello")];
  expect(await repo.ownMessage(9, 8)).toMatchObject({ id: 9 });
  expect(state.queries[1]!.params).toEqual([9, 8, 1]);
});

test("createTx inserts the group then its owner as the first member", async () => {
  state.insertedGroup = [group(3, "Band", 7)];

  expect(await repo.createTx(db as never, 7, "Band", 100)).toMatchObject({ id: 3 });

  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.params).toEqual(["Band", 7, 100, 100]);
  expect(state.queries[1]!.sql).toContain('insert into "dm_group_members"');
  expect(state.queries[1]!.params).toEqual([3, 7, 100]);
});

test("addMemberTx locks the group, checks the cap and starts the member at the top", async () => {
  state.counts = [[2]];
  state.top = 9;

  await repo.addMemberTx(db as never, 3, 8, 200, 10);

  expect(state.queries[0]!.sql).toContain("for update");
  expect(state.queries[1]!.sql).toContain("count(*)");
  expect(state.queries[2]!.sql).toContain('max("id")');
  expect(state.queries[3]!.sql).toContain('insert into "dm_group_members"');
  expect(state.queries[3]!.params).toEqual([3, 8, 200, 9, 9]);
});

test("addMembersTx inserts every member in one statement", async () => {
  state.counts = [[2]];
  state.top = 9;

  await repo.addMembersTx(db as never, 3, [8, 9], 200, 10);

  expect(state.queries[3]!.sql).toContain('insert into "dm_group_members"');
  expect(state.queries[3]!.sql.match(/\(/g)!.length).toBeGreaterThan(1);
  expect(state.queries[3]!.params).toEqual([3, 8, 200, 9, 9, 3, 9, 200, 9, 9]);
});

test("addMemberTx refuses a full group before inserting", async () => {
  state.counts = [[10]];

  await expect(repo.addMemberTx(db as never, 3, 8, 200, 10)).rejects.toMatchObject({
    status: 400,
    key: "groupTooBig",
  });
  expect(state.queries).toHaveLength(2);
});

test("removeMemberTx locks and deletes the membership", async () => {
  await repo.removeMemberTx(db as never, 3, 8);

  expect(state.queries[0]!.sql).toContain("for update");
  expect(state.queries[1]!.sql).toContain('delete from "dm_group_members"');
  expect(state.queries[1]!.params).toEqual([3, 8]);
});

test("updateTx returns the updated group", async () => {
  state.updatedGroup = [group(3, "New name", 8)];

  expect(await repo.updateTx(db as never, 3, { title: "New name", ownerId: 8 })).toMatchObject({
    title: "New name",
    ownerId: 8,
  });
  expect(state.queries[0]!.params).toEqual(["New name", 8, 3]);
});

test("dropTx deletes the group", async () => {
  await repo.dropTx(db as never, 3);

  expect(state.queries[0]!.sql).toContain('delete from "dm_groups"');
  expect(state.queries[0]!.params).toEqual([3]);
});

test("longestMemberTx returns the earliest joiner", async () => {
  state.longest = [[8, "other"]];

  expect(await repo.longestMemberTx(db as never, 3)).toEqual({ id: 8, username: "other" });

  const [query] = state.queries;
  expect(query!.sql).toContain('order by "dm_group_members"."joined_at" asc');
  expect(query!.params).toEqual([3, 1]);
});

test("longestMemberTx returns null for an empty group", async () => {
  expect(await repo.longestMemberTx(db as never, 3)).toBeNull();
});

test("handOffGroupsTx moves groups to an heir and deletes ones nobody inherited", async () => {
  await repo.handOffGroupsTx(db as never, 7);

  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.sql).toContain('update "dm_groups"');
  expect(state.queries[0]!.sql).toContain("coalesce(");
  expect(state.queries[0]!.params).toEqual([7, 1, 7]);
  expect(state.queries[1]!.sql).toContain('delete from "dm_groups"');
  expect(state.queries[1]!.params).toEqual([7]);
});

test("group handoff skips all departing members when choosing the longest-standing heir", async () => {
  await repo.handOffGroupsForUsersTx(db as never, [7, 8]);

  const [handoff, remove] = state.queries;
  expect(state.queries).toHaveLength(2);
  expect(handoff!.sql).toContain('"dm_group_members"."group_id" = "dm_groups"."id"');
  expect(handoff!.sql).toContain('"dm_group_members"."user_id" not in');
  expect(handoff!.sql).toContain('order by "dm_group_members"."joined_at" asc, "dm_group_members"."user_id" asc');
  expect(handoff!.params).toEqual([7, 8, 1, 7, 8]);
  expect(remove!.sql).toStartWith('delete from "dm_groups"');
  expect(remove!.params).toEqual([7, 8]);
});

test("addMessageTx inserts the line, moves the group and marks the sender read", async () => {
  state.insertedMessage = [[9]];

  expect(await repo.addMessageTx(db as never, 3, 7, "Hello", null, 200)).toBe(9);

  expect(state.queries).toHaveLength(3);
  expect(state.queries[0]!.sql).toContain('insert into "dm_group_messages"');
  expect(state.queries[0]!.params).toEqual([3, 7, "Hello", null, 200]);
  expect(state.queries[1]!.sql).toContain('update "dm_groups"');
  expect(state.queries[1]!.params).toEqual([200, 3]);
  expect(state.queries[2]!.sql).toContain('update "dm_group_members"');
  expect(state.queries[2]!.sql).toContain("unread");
  expect(state.queries[2]!.params).toEqual([7, 9, 7, 3]);
});

test("sentSinceTx excludes membership event lines", async () => {
  state.counts = [[4]];

  expect(await repo.sentSinceTx(db as never, 7, 100)).toBe(4);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_group_messages"."event" is null');
  expect(query!.params).toEqual([7, 100]);
});

test("createdSinceTx counts only the created event lines", async () => {
  state.counts = [[2]];

  expect(await repo.createdSinceTx(db as never, 7, 100)).toBe(2);

  const [query] = state.queries;
  expect(query!.params).toEqual([7, 100, "created"]);
});

test("softDeleteTx reports the removed message or nothing", async () => {
  state.updated = [[9, 3, 7]];

  expect(await repo.softDeleteTx(db as never, 9, 7, 300)).toMatchObject({ id: 9, groupId: 3 });

  expect(state.queries[0]!.sql).toContain('update "dm_group_messages"');
  expect(state.queries[0]!.params).toEqual([300, 7, 9]);
  expect(state.queries[1]!.sql).toContain("GREATEST(0");
  expect(state.queries[1]!.params).toEqual([3, 7, 9]);

  state.updated = [];
  expect(await repo.softDeleteTx(db as never, 9, 7, 300)).toBeNull();
});

test("removed reports whether a message was deleted", async () => {
  expect(await repo.removed(9)).toBe(false);

  state.removed = true;
  expect(await repo.removed(9)).toBe(true);
  expect(state.queries[1]!.sql).toContain('"dm_group_messages"."deleted_at" is not null');
});

test("reportedMessageTx builds a group report with event lines and members", async () => {
  state.reportMessage = [[9, 3, 8, "reported", null, 109, null, null, "other", "Band"]];
  state.near = [
    [7, 3, 7, "first", null, 107, null, null, "member"],
    [8, 3, 7, "started the group", "created", 108, null, null, "member"],
    [9, 3, 8, "reported", null, 109, null, null, "other"],
    [10, 3, 7, "next", null, 110, null, null, "member"],
  ];
  state.peopleNames = [
    [7, "member"],
    [8, "other"],
  ];

  expect(await repo.reportedMessageTx(db as never, 9)).toEqual({
    authorId: 8,
    author: "other",
    participants: [7, 8],
    threadId: 3,
    text: "reported\n\n--- conversation around it ---\nmember: first\n(started the group)\n>> other: reported\nmember: next",
    where: 'Message in "Band" with member, other',
    link: null,
  });

  const peopleQuery = state.queries.find((q) => q.sql.includes('"dm_group_members"."user_id", "users"."username"'));
  expect(peopleQuery!.params).toEqual([3]);
  const nearby = state.queries.filter(({ sql }) => sql.includes("between"));
  expect(nearby.map(({ params }) => params)).toEqual([
    [3, -191, 8, 5],
    [3, 10, 209, 5],
  ]);
});

test("reportedMessageTx returns null for a missing or event line", async () => {
  expect(await repo.reportedMessageTx(db as never, 9)).toBeNull();
});

test("reportedMessagesTx keeps group transcripts separate and includes isolated targets", async () => {
  state.reportBatch = [
    [9, 3, 8, "Jo", "reported", "Band", 8, "started the group", "created", "Sam"],
    [9, 3, 8, "Jo", "reported", "Band", 10, "next", null, "Sam"],
    [20, 4, 7, "Sam", "alone", "", null, null, null, null],
  ];
  state.peopleNames = [
    [3, 7, "Sam"],
    [3, 8, "Jo"],
    [4, 7, "Sam"],
  ];

  const found = await repo.reportedMessagesTx(db as never, [9, 20]);
  expect(found.get(9)?.text).toContain("(started the group)\n>> Jo: reported\nSam: next");
  expect(found.get(20)?.text).toContain(">> Sam: alone");
  expect(found.get(20)?.participants).toEqual([7]);
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.params).toEqual([5, 5, 9, 20]);
});
