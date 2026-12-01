import { beforeEach, expect, mock, test } from "bun:test";
import { drizzle } from "drizzle-orm/pg-proxy";

type Query = { sql: string; params: unknown[] };

type ThreadRow = [
  number,
  number,
  number,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
type MessageRow = [number, number, number, string, number, number | null, number | null, string[]];

const thread = (
  id: number,
  lo: number,
  hi: number,
  status = "active",
  requester = lo,
  overrides: Partial<{
    lastAt: number;
    lastMessageId: number;
    loRead: number;
    hiRead: number;
    loCleared: number;
    hiCleared: number;
    loUnread: number;
    hiUnread: number;
  }> = {}
): ThreadRow => [
  id,
  lo,
  hi,
  status,
  requester,
  1_700_000_000,
  overrides.lastAt ?? 1_700_000_100,
  overrides.lastMessageId ?? 1_700_000_200,
  overrides.loRead ?? 0,
  overrides.hiRead ?? 0,
  overrides.loCleared ?? 0,
  overrides.hiCleared ?? 0,
  overrides.loUnread ?? 0,
  overrides.hiUnread ?? 0,
];

const message = (
  id: number,
  threadId: number,
  senderId: number,
  body: string,
  deletedAt: number | null = null,
  links: string[] = []
): MessageRow => [id, threadId, senderId, body, 1_700_000_000 + id, deletedAt, null, links];

const asThread = (row: ThreadRow) => ({
  id: row[0]!,
  userLo: row[1]!,
  userHi: row[2]!,
  status: row[3]!,
  requesterId: row[4]!,
  createdAt: row[5]!,
  lastAt: row[6]!,
  lastMessageId: row[7]!,
  loRead: row[8]!,
  hiRead: row[9]!,
  loCleared: row[10]!,
  hiCleared: row[11]!,
  loUnread: row[12]!,
  hiUnread: row[13]!,
  loMuted: false,
  hiMuted: false,
});

const state = {
  queries: [] as Query[],
  thread: null as ThreadRow | null,
  threads: [] as ThreadRow[],
  message: null as MessageRow | null,
  softRow: [] as unknown[][],
  reportRow: [] as unknown[][],
  reportBatch: [] as unknown[][],
  messages: [] as MessageRow[],
  near: [] as MessageRow[],
  names: new Map<number, string>(),
  counts: [] as unknown[][],
  people: [] as unknown[][],
  equipped: [] as unknown[][],
  followerIds: [] as unknown[][],
  updated: [] as unknown[][],
  inserted: [] as unknown[][],
  executeRows: [] as unknown[],
  flagOpen: false,
};

const db = drizzle(async (sql, params) => {
  state.queries.push({ sql, params });
  const query = sql.toLowerCase();
  if (query.includes("pg_advisory_xact_lock")) return { rows: [] };
  if (query.startsWith("insert into")) return { rows: state.inserted };
  if (query.startsWith("update")) return { rows: state.updated };
  if (query.includes("unnest(")) return { rows: state.executeRows };
  if (query.includes("count(*)")) return { rows: state.counts };
  if (query.includes("count(distinct") && query.includes('"dm_threads"."id"')) return { rows: state.counts };
  if (query.includes('max("id")')) return { rows: state.counts };
  if (query.includes('select "follower_id" from "follows"')) return { rows: state.followerIds };
  if (query.includes('select "username" from "users"')) {
    const id = Number(params[0]);
    const name = state.names.get(id);
    return { rows: name === undefined ? [] : [[name]] };
  }
  if (query.includes('from "user_equipped"')) return { rows: state.equipped };
  if (query.includes('from "users"')) return { rows: state.people };
  if (query.includes("join lateral") && query.includes('"report_message"')) return { rows: state.reportBatch };
  if (query.includes('from "dm_threads" "t"')) return { rows: state.threads };
  if (query.includes("distinct on")) return { rows: state.messages };
  if (query.includes('select "dm_messages"."id", "dm_messages"."thread_id", "dm_messages"."deleted_at"'))
    return { rows: state.softRow };
  if (query.includes('select "dm_messages"."id", "dm_messages"."thread_id", "dm_messages"."sender_id"'))
    return { rows: state.reportRow };
  if (query.includes('from "dm_messages"') && query.includes("between")) return { rows: state.near };
  if (query.includes('from "dm_messages"')) {
    if (query.includes("order by") && query.includes("limit")) return { rows: state.messages };
    return { rows: state.message ? [state.message] : [] };
  }
  if (query.includes('from "dm_threads"')) {
    if (query.includes("order by")) return { rows: state.threads };
    return { rows: state.thread ? [state.thread] : [] };
  }
  if (query.includes("select 1")) return { rows: state.flagOpen ? [[1]] : [] };
  return { rows: [] };
});

mock.module("../db/client", () => ({
  db,
  transact: async <T>(fn: (connection: unknown) => Promise<T>): Promise<T> => fn(db),
}));

const repo = await import("./repo");

beforeEach(() => {
  state.queries = [];
  state.thread = null;
  state.threads = [];
  state.message = null;
  state.softRow = [];
  state.reportRow = [];
  state.messages = [];
  state.near = [];
  state.names.clear();
  state.counts = [];
  state.people = [];
  state.equipped = [];
  state.followerIds = [];
  state.updated = [];
  state.inserted = [];
  state.executeRows = [];
  state.flagOpen = false;
});

test("person reads the public profile and appearance of one account", async () => {
  state.people = [[true, null, null, null, [], 7, "member", "Real Name", "img-7"]];

  expect(await repo.person(7)).toEqual({
    showCosmetics: true,
    usernameFont: null,
    profileAccent: null,
    profileAccentEnd: null,
    cosmetics: [],
    id: 7,
    username: "member",
    realname: "Real Name",
    image: "img-7",
  } as never);
  expect(state.queries[0]!.params).toEqual([7, 1]);
});

test("person returns null for a missing account", async () => {
  expect(await repo.person(99)).toBeNull();
});

test("people loads cosmetics for the whole set in one extra query", async () => {
  state.people = [
    [true, null, null, null, 7, "member", "Member", null],
    [false, null, null, null, 8, "other", "Other", "img-8"],
  ];
  state.equipped = [[7, "accessory", "ears.cat", "{}"]];

  const people = await repo.people([7, 8]);

  expect(people[0]).toMatchObject({
    id: 7,
    username: "member",
    cosmetics: [{ slot: "accessory", id: "ears.cat", options: {} }],
  });
  expect(people[1]).toMatchObject({ id: 8, cosmetics: [] });
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.params).toEqual([7, 8]);
  expect(state.queries[1]!.params).toEqual([true, 7, 8]);
});

test("pagePeer reports the block and follow state between both people", async () => {
  state.people = [[true, null, null, null, [], 8, "peer", "Peer", null, false, "requests", false, true, true]];

  expect(await repo.pagePeer(7, 8)).toEqual({
    user: expect.objectContaining({ id: 8, username: "peer", realname: "Peer", image: null, cosmetics: [] }),
    banned: false,
    dmPolicy: "requests",
    blocked: false,
    blockedByPeer: true,
    known: true,
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('from "blocks"');
  expect(query!.sql).toContain('from "follows"');
  expect(query!.params).toEqual([7, 8, 8, 7, 8, 7, 8, 1]);
});

test("followersAmong keeps only the ids that follow the person", async () => {
  state.followerIds = [[8], [9]];

  expect(await repo.followersAmong([7, 8, 9], 7)).toEqual(new Set([8, 9]));
  expect(state.queries[0]!.params).toEqual([7, 8, 9, 7]);
});

test("isFollowing reports whether the follow row exists", async () => {
  state.flagOpen = true;
  expect(await repo.isFollowing(7, 8)).toBe(true);
  expect(state.queries[0]!.params).toEqual([7, 8, 1]);

  state.flagOpen = false;
  expect(await repo.isFollowing(7, 8)).toBe(false);
});

test("threadOf looks up the pair regardless of the argument order", async () => {
  state.thread = thread(3, 7, 8);

  expect(await repo.threadOf(8, 7)).toMatchObject({ id: 3, userLo: 7, userHi: 8 });

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_threads"."user_lo" =');
  expect(query!.params).toEqual([7, 8, 1]);
});

test("threadFor only accepts a participant", async () => {
  state.thread = thread(3, 7, 8);

  expect(await repo.threadFor(3, 8)).toMatchObject({ id: 3 });

  expect(state.queries[0]!.params).toEqual([3, 8, 8, 1]);
  expect(state.queries[0]!.sql).toContain('"dm_threads"."id" =');
});

test("activeThreadFor adds the active status to the participant check", async () => {
  expect(await repo.activeThreadFor(3, 7)).toBeNull();

  expect(state.queries[0]!.params).toEqual([3, 7, 7, "active", 1]);
});

test("listThreads filters by box, clearing and cursor", async () => {
  state.threads = [thread(3, 7, 9), thread(4, 7, 8, "request", 8)];

  expect(await repo.listThreads(7, "requests", 500, 20)).toHaveLength(2);

  const [query] = state.queries;
  expect(query!.sql).toContain(`"dm_threads"."status" = 'request'`);
  expect(query!.sql).toContain('"requester_id" <>');
  expect(query!.sql).toContain('"dm_threads"."last_message_id" > case');
  expect(query!.sql).not.toContain("dm_messages");
  expect(query!.sql).toContain('"dm_threads"."last_at" <');
  expect(query!.sql).toContain('order by "dm_threads"."last_at" desc');
  expect(query!.params).toEqual([7, 7, 7, 7, 500, 20]);
});

test("listThreads shows the inbox an accepted thread or one you started", async () => {
  await repo.listThreads(7, "inbox", 500, 20);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_threads"."status" =');
  expect(query!.sql).not.toContain('"dm_threads"."requester_id" <>');
  expect(query!.params).toEqual([7, 7, "active", 7, 7, 500, 20]);
});

test("unreadCounts separates accepted unread threads from incoming requests", async () => {
  state.counts = [[3, 2]];

  expect(await repo.unreadCounts(7)).toEqual({ unread: 3, requests: 2 });

  const [query] = state.queries;
  expect(query!.sql).toContain("count(*) filter");
  expect(query!.sql).toContain('"dm_threads"."lo_unread"');
  expect(query!.sql).not.toContain("dm_messages");
  expect(query!.sql).toContain('"requester_id" <>');
  expect(query!.params).toEqual([7, 7, 7, 7, false, 7, false]);
});

test("unreadCounts reads zeros when no thread is waiting", async () => {
  expect(await repo.unreadCounts(7)).toEqual({ unread: 0, requests: 0 });
});

test("unreadCountsFor skips the grouped query for an empty set", async () => {
  expect((await repo.unreadCountsFor([])).size).toBe(0);
  expect(state.queries).toEqual([]);
});

test("unreadCountsFor maps grouped rows back to every requested viewer", async () => {
  state.executeRows = [
    { id: 7, unread: "2", requests: "1" },
    { id: 8, unread: 0, requests: 3 },
  ];

  const counts = await repo.unreadCountsFor([7, 8]);

  expect(counts.get(7)).toEqual({ unread: 2, requests: 1 });
  expect(counts.get(8)).toEqual({ unread: 0, requests: 3 });
  expect(state.queries[0]!.sql).toContain("UNION ALL");
  expect(state.queries[0]!.sql).toContain("ON t.user_lo = v.id AND NOT t.lo_muted");
  expect(state.queries[0]!.sql).toContain("ON t.user_hi = v.id AND NOT t.hi_muted");
  expect(state.queries[0]!.sql).toContain("t.lo_unread");
  expect(state.queries[0]!.sql).not.toContain("dm_messages");
  expect(state.queries[0]!.params).toEqual([[7, 8]]);
});

test("unreadSinceFor batches digest cutoffs and counts direct and group messages separately", async () => {
  state.executeRows = [{ id: 8, messages: "5", people: "2" }];

  const counts = await repo.unreadSinceFor([
    { id: 7, since: 100 },
    { id: 8, since: 200 },
  ]);

  expect(counts).toEqual(new Map([[8, { messages: 5, people: 2 }]]));
  expect(state.queries).toHaveLength(1);
  const [query] = state.queries;
  expect(query!.params).toEqual([
    [7, 8],
    [100, 200],
  ]);
  expect(query!.sql).toContain("(t.user_lo = v.id AND NOT t.lo_muted) OR (t.user_hi = v.id AND NOT t.hi_muted)");
  expect(query!.sql).toContain("t.status <> 'declined'");
  expect(query!.sql).toContain("greatest(t.lo_read, t.lo_cleared)");
  expect(query!.sql).toContain("greatest(t.hi_read, t.hi_cleared)");
  expect(query!.sql).toContain("g.user_id = v.id AND NOT g.muted");
  expect(query!.sql).toContain("m.event IS NULL");
  expect(query!.sql).toContain("greatest(g.read_id, g.cleared_id)");
  expect(query!.sql.match(/m.sender_id <> v.id AND m.deleted_at IS NULL AND m.created_at > v.since/g)).toHaveLength(2);
  expect(query!.sql.match(/count\(DISTINCT m.sender_id\)/g)).toHaveLength(2);
  expect(query!.sql).toContain("UNION ALL");
  expect(query!.sql).toContain("sum(people)");
});

test("unreadSinceFor skips the query without digest recipients", async () => {
  expect(await repo.unreadSinceFor([])).toEqual(new Map());
  expect(state.queries).toEqual([]);
});

test("setStatus updates only the thread status", async () => {
  await repo.setStatus(3, "declined");

  expect(state.queries[0]!.sql).toContain('update "dm_threads"');
  expect(state.queries[0]!.params).toEqual(["declined", 3]);
});

test("markRead never lowers the stored read marker", async () => {
  state.updated = [[42]];

  expect(await repo.markRead(3, "lo", 42)).toBe(42);

  const [query] = state.queries;
  expect(query!.sql).toContain("GREATEST(");
  expect(query!.params).toEqual([42, 42, 3]);
});

test("markRead reports null when the thread is missing", async () => {
  expect(await repo.markRead(3, "hi", 42)).toBeNull();

  expect(state.queries[0]!.params).toEqual([42, 42, 3]);
});

test("clearFor sets both the clear and read marker on the right side", async () => {
  await repo.clearFor(3, "hi", 50);

  expect(state.queries[0]!.sql).toContain('update "dm_threads"');
  expect(state.queries[0]!.params).toEqual([50, 50, 0, 3]);
});

test("lastMessages picks the newest message per thread after the viewer cleared it", async () => {
  state.messages = [message(10, 3, 8, "Hello")];

  expect(await repo.lastMessages([3], 7)).toHaveLength(1);

  const [query] = state.queries;
  expect(query!.sql).toContain("distinct on");
  expect(query!.sql).toContain('"dm_threads"."user_lo"');
  expect(query!.sql).toContain('"dm_messages"."id" desc');
  expect(query!.params).toEqual([3, 7]);
});

test("sentByThread skips the query and returns an empty map without threads", async () => {
  expect((await repo.sentByThread([], 7)).size).toBe(0);
  expect(state.queries).toEqual([]);
});

test("sentByThread maps the outgoing request counts", async () => {
  state.counts = [[3, 2]];

  expect(await repo.sentByThread([3], 7)).toEqual(new Map([[3, 2]]));
  expect(state.queries[0]!.params).toEqual([3, 7]);
});

test("pageCounts reads unread from the thread and counts sent for a pending request", async () => {
  state.counts = [[1]];

  expect(await repo.pageCounts(asThread(thread(3, 7, 8, "request", 7, { loUnread: 2 })), 7)).toEqual({
    unread: 2,
    sent: 1,
  });

  const [query] = state.queries;
  expect(query!.sql).toContain("count(*)");
  expect(query!.params).toEqual([3, 7]);
});

test("pageCounts skips the query for an accepted or incoming thread", async () => {
  expect(await repo.pageCounts(asThread(thread(3, 7, 8, "active", 7, { loUnread: 2 })), 7)).toEqual({
    unread: 2,
    sent: 0,
  });
  expect(await repo.pageCounts(asThread(thread(3, 7, 8, "request", 8, { loUnread: 4 })), 7)).toEqual({
    unread: 4,
    sent: 0,
  });
  expect(state.queries).toEqual([]);
});

test("seenUpTo accepts only positive safe integers", () => {
  expect(repo.seenUpTo(42)).toBe(42);
  expect(repo.seenUpTo("42")).toBe(42);
  expect(repo.seenUpTo(0)).toBe(0);
  expect(repo.seenUpTo(-1)).toBe(0);
  expect(repo.seenUpTo(1.5)).toBe(0);
  expect(repo.seenUpTo("nope")).toBe(0);
  expect(repo.seenUpTo(null)).toBe(0);
});

test("topMessageId returns the newest id or zero", async () => {
  state.counts = [[42]];
  expect(await repo.topMessageId(3)).toBe(42);
  expect(state.queries[0]!.sql).toContain('max("id")');

  state.counts = [];
  expect(await repo.topMessageId(3)).toBe(0);
});

test("messagesBetween pages backwards inside the thread bounds", async () => {
  state.messages = [message(9, 3, 8, "Hi")];

  expect(await repo.messagesBetween(3, 5, 10, 51)).toHaveLength(1);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_messages"."id" >');
  expect(query!.sql).toContain('"dm_messages"."id" <');
  expect(query!.sql).toContain("json_agg(");
  expect(query!.sql).toContain('order by "dm_messages"."id" desc');
  expect(query!.params).toEqual([3, 5, 10, 51]);
});

test("search matches only live messages inside the cleared and cursor bounds", async () => {
  await repo.searchMessages(3, 5, 10, "%foo\\%%", 26);
  const query = state.queries[0]!;
  expect(query.sql).toContain('"dm_messages"."thread_id" =');
  expect(query.sql).toContain('"dm_messages"."id" >');
  expect(query.sql).toContain('"dm_messages"."id" <=');
  expect(query.sql).toContain('"dm_messages"."deleted_at" is null');
  expect(query.sql).toContain('"dm_messages"."body" ilike');
  expect(query.params).toEqual([3, 5, 9, "%foo\\%%", 26]);
});

test("latestOutsidePage looks from the cursor upward", async () => {
  state.messages = [message(12, 3, 8, "New")];

  expect(await repo.latestOutsidePage(3, 5, 10)).toMatchObject({ id: 12 });

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_messages"."id" >=');
  expect(query!.params).toEqual([3, 5, 10, 1]);
});

test("mentions finds a link still present since the viewer cleared the thread", async () => {
  state.message = message(9, 3, 8, "look at https://example.test");

  expect(await repo.mentions(3, 5, "https://example.test")).toBe(true);

  const [query] = state.queries;
  expect(query!.sql).toContain('"dm_messages"."links" @>');
  expect(query!.params).toEqual([3, 5, '{"https://example.test"}', 1]);
});

test("mentions is false once the message is gone", async () => {
  expect(await repo.mentions(3, 5, "https://example.test")).toBe(false);
});

test("findMessage and ownMessage scope by id and by sender", async () => {
  state.message = message(9, 3, 8, "Hi");

  expect(await repo.findMessage(9)).toMatchObject({ id: 9 });
  expect(state.queries[0]!.params).toEqual([9, 1]);

  expect(await repo.ownMessage(9, 8)).toMatchObject({ id: 9 });
  expect(state.queries[1]!.params).toEqual([9, 8, 1]);
});

test("softDeleteTx marks a live message and reports both participants", async () => {
  state.softRow = [[9, 3, null, 8, 7, 8, 0, 0, 0, 0]];

  expect(await repo.softDeleteTx(db as never, 9, 8, 500)).toEqual({ id: 9, threadId: 3, userLo: 7, userHi: 8 });

  expect(state.queries).toHaveLength(3);
  expect(state.queries[1]!.sql).toContain('update "dm_messages"');
  expect(state.queries[1]!.params).toEqual([500, 8, 9]);
  expect(state.queries[2]!.sql).toContain("GREATEST(0");
  expect(state.queries[2]!.params).toEqual([3]);
});

test("softDeleteTx leaves an already deleted or missing message alone", async () => {
  state.softRow = [[9, 3, 400, 8, 7, 8, 0, 0, 0, 0]];

  expect(await repo.softDeleteTx(db as never, 9, 8, 500)).toBeNull();
  expect(state.queries).toHaveLength(1);

  state.softRow = [];
  expect(await repo.softDeleteTx(db as never, 9, 8, 500)).toBeNull();
});

test("reportedMessageTx builds the report with context and marks the reported line", async () => {
  state.reportRow = [[105, 3, 8, "the reported line", 1_700_000_105, null, null, [], 7, 8]];
  state.near = [message(106, 3, 7, "after"), message(105, 3, 8, "the reported line"), message(100, 3, 7, "before")];
  state.names.set(7, "lo-name");
  state.names.set(8, "hi-name");

  expect(await repo.reportedMessageTx(db as never, 105)).toEqual({
    authorId: 8,
    author: "hi-name",
    participants: [7, 8],
    threadId: 3,
    text: "the reported line\n\n--- conversation around it ---\nlo-name: before\n>> hi-name: the reported line\nlo-name: after",
    where: "Direct message between lo-name and hi-name",
    link: "/admin/messages/3",
  });

  const nameQueries = state.queries.filter((q) => q.sql.includes('select "username"'));
  expect(nameQueries.map((q) => q.params[0]).sort()).toEqual([7, 8]);
});

test("reportedMessageTx returns null when the message does not exist", async () => {
  state.reportRow = [];

  expect(await repo.reportedMessageTx(db as never, 9)).toBeNull();
});

test("reportedMessagesTx reads several reports and their authors in two queries", async () => {
  state.reportBatch = [
    [105, 3, 8, "reported", 7, 8, 100, 7, "before"],
    [105, 3, 8, "reported", 7, 8, 105, 8, "reported"],
    [106, 4, 8, "another", 7, 8, 106, 8, "another"],
  ];
  state.people = [
    [7, "Sam"],
    [8, "Jo"],
  ];

  const found = await repo.reportedMessagesTx(db as never, [105, 106]);
  expect([...found.keys()]).toEqual([105, 106]);
  expect(found.get(105)?.text).toContain("Sam: before\n>> Jo: reported");
  expect(found.get(106)?.text).toContain(">> Jo: another");
  expect(state.queries).toHaveLength(2);
  expect(state.queries[0]!.params).toEqual([11, 105, 106]);
});

test("threadOfTx reads a thread inside the transaction", async () => {
  state.thread = thread(3, 7, 8);

  expect(await repo.threadOfTx(db as never, 8, 7)).toMatchObject({ id: 3 });
  expect(state.queries[0]!.params).toEqual([7, 8]);
});

test("sent, started and copy counts read zero without a row", async () => {
  expect(await repo.sentInTx(db as never, 3, 7)).toBe(0);
  expect(await repo.sentSinceTx(db as never, 7, 100)).toBe(0);
  expect(await repo.startedSinceTx(db as never, 7, 100)).toBe(0);
  expect(await repo.copiesSinceTx(db as never, 7, 100, "hello")).toBe(0);

  expect(state.queries[0]!.sql).toContain('"dm_messages"."thread_id"');
  expect(state.queries[1]!.sql).toContain('"dm_messages"."created_at" >');
  expect(state.queries[2]!.sql).toContain('"dm_threads"."requester_id"');
  expect(state.queries[3]!.sql).toContain("count(distinct");
});

test("sentInTx returns the stored count", async () => {
  state.counts = [[4]];

  expect(await repo.sentInTx(db as never, 3, 7)).toBe(4);
  expect(state.queries[0]!.params).toEqual([3, 7]);
});

test("createThreadTx orders the pair and marks the requester", async () => {
  state.inserted = [thread(3, 7, 8, "request", 8)];

  expect(await repo.createThreadTx(db as never, 8, 7, "request", 100)).toMatchObject({
    id: 3,
    userLo: 7,
    userHi: 8,
    requesterId: 8,
  });

  const [query] = state.queries;
  expect(query!.sql).toContain('insert into "dm_threads"');
  expect(query!.sql).toContain("returning");
  expect(query!.params).toEqual([7, 8, "request", 8, 100, 100]);
});

test("addMessageTx marks the thread read for the sending side and moves it up", async () => {
  state.inserted = [message(9, 3, 7, "Hi")];
  state.updated = [thread(3, 7, 8, "active", 7, { loRead: 9, lastAt: 100 })];

  expect(await repo.addMessageTx(db as never, asThread(thread(3, 7, 8)), 7, "Hi", 100)).toMatchObject({
    message: { id: 9 },
    thread: { loRead: 9 },
  });

  expect(state.queries[1]!.sql).toContain('update "dm_threads"');
  expect(state.queries[1]!.params).toEqual([100, 9, 9, 3]);
});

test("addMessageTx stores the links found in the body", async () => {
  state.inserted = [message(9, 3, 7, "see https://example.test/a, and https://example.test/a")];

  await repo.addMessageTx(
    db as never,
    asThread(thread(3, 7, 8)),
    7,
    "see https://example.test/a, and https://example.test/a",
    100
  );

  expect(state.queries[0]!.params).toEqual([
    3,
    7,
    "see https://example.test/a, and https://example.test/a",
    100,
    '{"https://example.test/a"}',
  ]);
});

test("addMessageTx marks the high side read when the high user sends", async () => {
  state.inserted = [message(9, 3, 8, "Hi")];
  state.updated = [thread(3, 7, 8, "active", 7, { hiRead: 9 })];

  await repo.addMessageTx(db as never, asThread(thread(3, 7, 8)), 8, "Hi", 100);

  expect(state.queries[1]!.params).toEqual([100, 9, 9, 3]);
});

test("raiseFlag inserts once and ignores an open flag that is already there", async () => {
  await repo.raiseFlag({ userId: 7, kind: "copy-paste", detail: "same text", sample: "x".repeat(600) }, 100);

  expect(state.queries).toHaveLength(1);
  const insert = state.queries[0]!;
  expect(insert.sql).toContain('insert into "dm_flags"');
  expect(insert.sql).toContain("on conflict do nothing");
  expect(insert.params.slice(0, 4)).toEqual([7, "copy-paste", "same text", "x".repeat(500)]);
  expect(insert.params[4]).toBe(100);
});
