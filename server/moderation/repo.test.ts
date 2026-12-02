import { beforeEach, expect, mock, test } from "bun:test";
import { getTableName } from "drizzle-orm";
import type { Conn, Tx } from "../db/client";

type Row = Record<string, unknown>;
type Query = { kind: "select" | "update" | "delete"; table: string };

const state = {
  rows: {} as Record<string, Row[][]>,
  queries: [] as Query[],
  deleted: [] as string[],
  count: 0,
  lastSet: null as Record<string, unknown> | null,
  messages: {} as Record<string, unknown>,
  calls: [] as string[],
};

function selectBuilder() {
  let table = "";
  const builder = {
    from(value: unknown) {
      table = getTableName(value as never);
      state.queries.push({ kind: "select", table });
      return builder;
    },
    innerJoin() {
      return builder;
    },
    leftJoin() {
      return builder;
    },
    where() {
      return builder;
    },
    orderBy() {
      return builder;
    },
    limit() {
      return builder;
    },
    then(resolve: (rows: Row[]) => unknown, reject?: (error: unknown) => unknown) {
      const rows = state.rows[table]?.shift() ?? [];
      return Promise.resolve(rows).then(resolve, reject);
    },
  };
  return builder;
}

function updateBuilder(table: unknown) {
  state.queries.push({ kind: "update", table: getTableName(table as never) });
  const builder = {
    set(values: Record<string, unknown>) {
      state.lastSet = values;
      return builder;
    },
    where() {
      return builder;
    },
    then(resolve: (result: { count: number }) => unknown, reject?: (error: unknown) => unknown) {
      return Promise.resolve({ count: state.count }).then(resolve, reject);
    },
  };
  return builder;
}

function deleteBuilder(table: unknown) {
  const name = getTableName(table as never);
  state.queries.push({ kind: "delete", table: name });
  const builder = {
    where() {
      return builder;
    },
    then(resolve: (rows: Row[]) => unknown, reject?: (error: unknown) => unknown) {
      state.deleted.push(name);
      return Promise.resolve([]).then(resolve, reject);
    },
  };
  return builder;
}

const db = {
  select: () => selectBuilder(),
  update: (table: unknown) => updateBuilder(table),
  delete: (table: unknown) => deleteBuilder(table),
} as unknown as Conn;

mock.module("../db/client", () => ({ db, transact: async <T>(fn: (tx: Tx) => Promise<T>) => fn(db as Tx) }));
mock.module("../dm/repo", () => ({
  reportedMessageTx: async () => state.messages.dm ?? null,
  reportedMessagesTx: async () => new Map(),
  softDeleteTx: async () => {
    state.calls.push("softDeleteDm");
    return { id: 1, threadId: 2, userLo: 3, userHi: 4 };
  },
}));
mock.module("../dm/groups.repo", () => ({
  reportedMessageTx: async () => state.messages.group ?? null,
  reportedMessagesTx: async () => new Map(),
  softDeleteTx: async () => {
    state.calls.push("softDeleteGroup");
    return { id: 5, groupId: 6 };
  },
}));
mock.module("../journals/repo", () => ({
  dropJournalTx: async () => {
    state.calls.push("dropJournal");
  },
}));
mock.module("../events/repo", () => ({
  deleteEventTx: async () => {
    state.calls.push("deleteEvent");
    return true;
  },
}));
mock.module("../images/gallery", () => ({
  dropEntryTx: async (_tx: Tx, kind: string, itemId: number, entryId: number) => {
    state.calls.push(`dropImage:${kind}:${itemId}:${entryId}`);
    return { name: "", main: null };
  },
}));
mock.module("../shouts/delete", () => ({
  deleteShoutTx: async () => {
    state.calls.push("deleteShout");
  },
}));

const repo = await import("./repo");

beforeEach(() => {
  state.rows = {};
  state.queries = [];
  state.deleted = [];
  state.count = 0;
  state.lastSet = null;
  state.messages = {};
  state.calls = [];
});

test("snapshotOf keeps readable fields and drops anything else", () => {
  expect(repo.snapshotOf(JSON.stringify({ text: "Words", whole: true, where: "Post", author: "Alice" }))).toEqual({
    text: "Words",
    whole: true,
    where: "Post",
    author: "Alice",
  });
  expect(repo.snapshotOf(JSON.stringify({ text: 1, whole: "yes", where: null }))).toEqual({
    text: undefined,
    whole: false,
    where: undefined,
    author: undefined,
  });
  expect(repo.snapshotOf("not json")).toEqual({
    text: undefined,
    whole: false,
    where: undefined,
    author: undefined,
  });
});

test("pageOf describes each catalogue page", async () => {
  state.rows.users = [[{ username: "Alice Smith" }]];
  expect(await repo.pageOf("user", 1)).toEqual({
    label: "Alice Smith's profile",
    link: "/user/Alice%20Smith",
  });

  state.rows.artists = [[{ name: "Glass Harbor" }]];
  expect(await repo.pageOf("artist", 2)).toEqual({ label: "Glass Harbor", link: "/music/Glass+Harbor" });

  state.rows.albums = [[{ title: "Tides", name: "Glass Harbor" }]];
  expect(await repo.pageOf("album", 3)).toEqual({
    label: "Tides by Glass Harbor",
    link: "/music/Glass+Harbor/Tides",
  });

  state.rows.tracks = [[{ title: "Echoes", name: "Glass Harbor" }]];
  expect(await repo.pageOf("track", 4)).toEqual({
    label: "Echoes by Glass Harbor",
    link: "/music/Glass+Harbor/_/Echoes",
  });

  state.rows.tags = [[{ name: "dream pop" }]];
  expect(await repo.pageOf("tag", 5)).toEqual({ label: "the dream pop tag", link: "/tag/dream+pop" });

  state.rows.events = [[{ title: "Harbor Night" }]];
  expect(await repo.pageOf("event", 6)).toEqual({ label: "Harbor Night", link: "/event/6" });

  state.rows.playlists = [[{ title: "Rainy Days" }]];
  expect(await repo.pageOf("playlist", 7)).toEqual({ label: "“Rainy Days”", link: "/playlist/7" });

  state.rows.journals = [[{ title: "A Post", username: "Alice" }]];
  expect(await repo.pageOf("journal", 8)).toEqual({
    label: "“A Post”",
    link: "/user/Alice/journal/8",
  });
});

test("pageOf points a catalogue picture at its item", async () => {
  state.rows.catalogue_images = [[{ itemType: "artist", itemId: 2, imageId: "pic" }]];
  state.rows.artists = [[{ name: "Glass Harbor" }]];

  expect(await repo.pageOf("image", 9)).toEqual({
    label: "a picture of Glass Harbor",
    link: "/music/Glass+Harbor/+images/pic",
  });
});

test("pageOf returns null for missing rows and unknown types", async () => {
  expect(await repo.pageOf("artist", 1)).toBeNull();
  expect(await repo.pageOf("mystery", 1)).toBeNull();
  expect(state.queries).toEqual([{ kind: "select", table: "artists" }]);
});

test("shout reports include the page they were posted on", async () => {
  state.rows.shouts = [[{ id: 1, authorId: 7, targetType: "artist", targetId: 2, body: "Nice", deleted: false }]];
  state.rows.users = [[{ username: "Alice" }]];
  state.rows.artists = [[{ name: "Glass Harbor" }]];

  expect(await repo.reportTarget("shout", 1)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "Nice",
    where: "Shout on Glass Harbor",
    link: "/music/Glass+Harbor/+shoutbox",
  });
});

test("a shout on a profile links to the profile's shoutbox", async () => {
  state.rows.shouts = [[{ id: 1, authorId: 7, targetType: "user", targetId: 9, body: "Hi", deleted: false }]];
  state.rows.users = [[{ username: "Bob" }], [{ username: "Alice" }]];

  expect(await repo.reportTarget("shout", 1)).toMatchObject({
    author: "Alice",
    where: "Shout on Bob's profile",
    link: "/user/Bob/shoutbox",
  });
});

test("deleted or missing shouts cannot be reported", async () => {
  state.rows.shouts = [[{ id: 1, authorId: 7, targetType: "artist", targetId: 2, body: "", deleted: true }]];
  expect(await repo.reportTarget("shout", 1)).toBeNull();

  state.rows.shouts = [];
  expect(await repo.reportTarget("shout", 1)).toBeNull();
});

test("wiki reports keep the whole version and who wrote it", async () => {
  state.rows.wikis = [[{ itemType: "artist", itemId: 2, authorId: 7, content: "Long words", version: 3 }]];
  state.rows.users = [[{ username: "Alice" }]];
  state.rows.artists = [[{ name: "Glass Harbor" }]];

  expect(await repo.reportTarget("wiki", 1)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "Long words",
    where: "Wiki for Glass Harbor, version 3",
    link: "/music/Glass+Harbor/+wiki",
  });
});

test("journal, event and playlist reports describe their content", async () => {
  state.rows.journals = [
    [{ id: 8, userId: 7, title: "A Post", body: "Words" }],
    [{ title: "A Post", username: "Alice" }],
  ];
  state.rows.users = [[{ username: "Alice" }]];
  expect(await repo.reportTarget("journal", 8)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "A Post\n\nWords",
    where: "Journal post",
    link: "/user/Alice/journal/8",
  });

  state.rows.events = [[{ id: 6, creatorId: 7, title: "Harbor Night", description: "Music" }]];
  state.rows.users = [[{ username: "Alice" }]];
  expect(await repo.reportTarget("event", 6)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "Harbor Night\n\nMusic",
    where: "Event",
    link: "/event/6",
  });

  state.rows.playlists = [[{ id: 7, userId: 7, title: "Rainy Days", description: "Songs" }]];
  state.rows.users = [[{ username: "Alice" }]];
  expect(await repo.reportTarget("playlist", 7)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "Rainy Days\n\nSongs",
    where: "Playlist",
    link: "/playlist/7",
  });
});

test("earworm reports link to the author's earworms page", async () => {
  state.rows.obsessions = [[{ userId: 7, comment: "On repeat", title: "Echoes", artist: "Glass Harbor" }]];
  state.rows.users = [[{ username: "Alice" }]];

  expect(await repo.reportTarget("obsession", 1)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "Echoes by Glass Harbor\n\nOn repeat",
    where: "Earworm",
    link: "/user/Alice/earworms",
  });
});

test("direct and group messages are delegated to the DM repositories", async () => {
  const message = {
    authorId: 7,
    author: "Alice",
    text: "Hello",
    where: "Message",
    link: "/messages/1",
    participants: [3, 4],
    threadId: 2,
  };
  state.messages.dm = message;
  expect(await repo.reportTarget("dm", 1)).toEqual(message);

  state.messages.group = { ...message, where: "Group message", link: null };
  expect(await repo.reportTarget("group", 1)).toEqual({ ...message, where: "Group message", link: null });

  state.messages = {};
  expect(await repo.reportTarget("dm", 1)).toBeNull();
});

test("profile reports include the about text and stored links", async () => {
  state.rows.users = [
    [
      {
        id: 9,
        username: "Alice",
        realname: "Alice Real",
        about: "Likes slow music",
        profileLinks: JSON.stringify([{ label: "Bandcamp", url: "https://alice.bandcamp.com" }]),
      },
    ],
    [{ username: "Alice" }],
  ];

  expect(await repo.reportTarget("user", 9)).toEqual({
    authorId: 9,
    author: "Alice",
    text: "Alice Real\nLikes slow music\nBandcamp: https://alice.bandcamp.com",
    where: "Profile",
    link: "/user/Alice",
  });
});

test("an empty profile is still reportable", async () => {
  state.rows.users = [
    [{ id: 9, username: "Alice", realname: "", about: "", profileLinks: "[]" }],
    [{ username: "Alice" }],
  ];

  expect((await repo.reportTarget("user", 9))!.text).toBe("(empty profile)");
});

test("image reports name the uploader and keep the picture's id", async () => {
  state.rows.catalogue_images = [[{ id: 9, uploaderId: 7, imageId: "pic", itemType: "artist", itemId: 2 }]];
  state.rows.artists = [[{ name: "Glass Harbor" }]];
  state.rows.users = [[{ username: "Alice" }]];

  expect(await repo.reportTarget("image", 9)).toEqual({
    authorId: 7,
    author: "Alice",
    text: "pic",
    where: "Image for Glass Harbor",
    link: "/music/Glass+Harbor/+images/pic",
  });
});

test("an artist report points at the artist page and has no author", async () => {
  state.rows.artists = [[{ id: 2, name: "Glass Harbor" }]];

  expect(await repo.reportTarget("artist", 2)).toEqual({
    authorId: null,
    author: null,
    text: "Glass Harbor",
    where: "Glass Harbor",
    link: "/music/Glass+Harbor",
  });
});

test("a snapshot keeps the other artist of a duplicate report", () => {
  expect(repo.snapshotOf('{"duplicateId":13,"duplicateName":"Glass Harbor"}')).toMatchObject({
    duplicateId: 13,
    duplicateName: "Glass Harbor",
  });
  expect(repo.snapshotOf('{"duplicateId":"13"}').duplicateId).toBeUndefined();
});

test("unknown or missing report targets are null", async () => {
  expect(await repo.reportTarget("mystery", 1)).toBeNull();

  state.rows.wikis = [];
  expect(await repo.reportTarget("wiki", 1)).toBeNull();
});

test("reportTargets groups targets and reuses the page and author lookups", async () => {
  state.rows.shouts = [[{ id: 1, authorId: 7, targetType: "artist", targetId: 2, body: "Hi", deleted: false }]];
  state.rows.artists = [[{ id: 2, name: "Glass Harbor" }]];
  state.rows.events = [[{ id: 6, creatorId: 7, title: "Harbor Night", description: "Music" }]];
  state.rows.users = [[{ id: 7, username: "Alice" }]];
  const { live, authors } = await repo.reportTargets([
    { targetType: "shout", targetId: 1 },
    { targetType: "shout", targetId: 1 },
    { targetType: "event", targetId: 6 },
    { targetType: "event", targetId: 8 },
  ]);

  expect(live.size).toBe(2);
  expect(live.get("shout:1")).toMatchObject({ author: "Alice", link: "/music/Glass+Harbor/+shoutbox" });
  expect(live.get("event:6")).toMatchObject({ author: "Alice", link: "/event/6" });
  expect(authors.get(7)?.username).toBe("Alice");
  expect(state.queries.map(({ table }) => table).sort()).toEqual(["artists", "events", "shouts", "users"]);
});

test("removing content dispatches to the right delete helper", async () => {
  const tx = db as Tx;
  await repo.removeContentTx(tx, "shout", 1, 7);
  await repo.removeContentTx(tx, "journal", 1, 7);
  await repo.removeContentTx(tx, "event", 1, 7);
  expect(state.calls).toEqual(["deleteShout", "dropJournal", "deleteEvent"]);

  await repo.removeContentTx(tx, "wiki", 1, 7);
  await repo.removeContentTx(tx, "playlist", 1, 7);
  await repo.removeContentTx(tx, "obsession", 1, 7);
  expect(state.deleted).toEqual(["wikis", "playlists", "obsessions"]);

  state.rows.catalogue_images = [[{ itemType: "album", itemId: 4 }]];
  await repo.removeContentTx(tx, "image", 9, 7);
  expect(state.calls).toContain("dropImage:album:4:9");

  expect(await repo.removeContentTx(tx, "mystery", 1, 7)).toBeNull();
});

test("removing a message returns who to tell", async () => {
  expect(await repo.removeContentTx(db as Tx, "dm", 1, 7)).toEqual({ id: 1, threadId: 2, userLo: 3, userHi: 4 });
  expect(await repo.removeContentTx(db as Tx, "group", 1, 7)).toEqual({ id: 5, groupId: 6 });
  expect(state.calls).toEqual(["softDeleteDm", "softDeleteGroup"]);
});

test("closing reports records the outcome and moderator", async () => {
  state.count = 3;

  expect(await repo.closeReportsTx(db, "shout", 1, "removed", 7, "spam")).toBe(3);

  expect(state.queries).toEqual([{ kind: "update", table: "reports" }]);
  expect(state.lastSet).toMatchObject({
    status: "closed",
    outcome: "removed",
    resolvedBy: 7,
    resolutionNote: "spam",
  });
  expect(typeof state.lastSet!.resolvedAt).toBe("number");
});
