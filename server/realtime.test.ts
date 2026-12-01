import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";

type FakeData = {
  userId: number;
  actorId: number;
  token: string;
  ip: string;
  listening: Set<number>;
  listenVersion: number;
  resolved: Map<string, unknown>;
  checkedAt: number;
  typedAt: number;
  msgs: number;
  windowAt: number;
  publicUserId?: number;
};

type FakeSocket = {
  data: FakeData;
  sent: string[];
  closed: { code: number; reason: string }[];
  send: (text: string) => void;
  close: (code: number, reason: string) => void;
};

const state = {
  user: null as { id: number; username: string; banned: boolean } | null,
  actor: null as { id: number } | null,
  token: "",
  ip: "192.0.2.1",
  crossSite: false,
  hitsWait: 0,
  hitsCalls: [] as unknown[][],
  byName: new Map<string, unknown>(),
  byId: new Map<number, unknown>(),
  idCalls: [] as number[],
  playingExpiry: (_userId: number): number | null | Promise<number | null> => null,
  watchingCalls: [] as [number[], number[], boolean][],
  watchingViewers: [] as number[],
  canSee: true,
  nameCalls: [] as string[],
  published: [] as { channel: string; message: string }[],
  subscriber: null as ((message: string) => void) | null,
  clientCalls: [] as { userId: number; msg: unknown }[],
  upgraded: null as { data: FakeData } | null,
  upgradeResult: true,
};

mock.module("./auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  sessionActorIds: async (tokens: string[]) => new Map(tokens.map((token) => [token, state.actor?.id ?? 0])),
}));
mock.module("./http", () => ({
  crossSite: () => state.crossSite,
  ipOf: () => state.ip,
  tokenOf: () => state.token,
}));
mock.module("./kv", () => ({
  hits: async (...args: unknown[]) => {
    state.hitsCalls.push(args);
    return state.hitsWait;
  },
  publish: async (channel: string, message: string) => {
    state.published.push({ channel, message });
  },
  subscribe: (_channel: string, fn: (message: string) => void) => {
    state.subscriber = fn;
  },
}));
mock.module("./listening/now-playing", () => ({
  nowPlayingExpiry: async (id: number) => state.playingExpiry(id),
}));
mock.module("./users/repo", () => ({
  findNames: async (names: string[]) => {
    state.nameCalls.push(...names);
    return new Map(
      names.flatMap((name) => {
        const user = state.byName.get(name);
        return user ? [[name, user] as const] : [];
      })
    );
  },
  findById: async (id: number) => {
    state.idCalls.push(id);
    return state.byId.get(id) ?? null;
  },
  followersWatchingListening: async (followeeIds: number[], viewerIds: number[], profileChanged: boolean) => {
    state.watchingCalls.push([followeeIds, viewerIds, profileChanged]);
    return state.watchingViewers.filter((id) => viewerIds.includes(id));
  },
}));
mock.module("./users/service", () => ({
  canSee: () => state.canSee,
}));

const realtime = (await import(`./realtime.ts?test=${crypto.randomUUID()}`)) as typeof import("./realtime");
const {
  disconnect,
  followingListeningChanged,
  listeningChanged,
  listeningProfileChanged,
  onClientMessage,
  onListeningChange,
  push,
  pushMany,
  upgrade,
  websocket,
} = realtime;

const sockets: FakeSocket[] = [];

const socket = (data: Partial<FakeData> = {}): FakeSocket => {
  const sock: FakeSocket = {
    data: {
      userId: 0,
      actorId: 0,
      token: "",
      ip: state.ip,
      listening: new Set(),
      listenVersion: 0,
      resolved: new Map(),
      checkedAt: Date.now(),
      typedAt: 0,
      msgs: 0,
      windowAt: Date.now(),
      ...data,
    },
    sent: [],
    closed: [],
    send: (text) => void sock.sent.push(text),
    close: (code, reason) => void sock.closed.push({ code, reason }),
  };
  sockets.push(sock);
  return sock;
};

const server = {
  upgrade: (_req: Request, options: { data: FakeData }) => {
    state.upgraded = options;
    return state.upgradeResult;
  },
};

const request = (headers: Record<string, string> = {}) =>
  new Request("https://sonosphere.test/api/ws", { headers: { origin: "https://sonosphere.test", ...headers } });

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const user = (id: number, username: string, extra: Record<string, unknown> = {}) => ({
  id,
  username,
  banned: false,
  hideRecent: false,
  privateListening: false,
  ...extra,
});

const published = () => state.published.map(({ message }) => JSON.parse(message));

beforeEach(() => {
  state.user = null;
  state.actor = null;
  state.token = "";
  state.ip = "192.0.2.1";
  state.crossSite = false;
  state.hitsWait = 0;
  state.hitsCalls = [];
  state.byName = new Map();
  state.byId = new Map();
  state.idCalls = [];
  state.playingExpiry = () => null;
  state.watchingCalls = [];
  state.watchingViewers = [];
  state.canSee = true;
  state.nameCalls = [];
  state.published = [];
  state.clientCalls = [];
  state.upgraded = null;
  state.upgradeResult = true;
  onClientMessage(() => {});
});

afterEach(() => {
  for (const sock of sockets) websocket.close(sock as never);
  sockets.length = 0;
});

afterAll(() => {
  clearInterval((globalThis as { __spinSocketSweep?: ReturnType<typeof setInterval> }).__spinSocketSweep);
  clearTimeout((globalThis as { __spinListeningTimer?: ReturnType<typeof setTimeout> }).__spinListeningTimer);
});

test("rejects WebSocket upgrades without a same-site origin", async () => {
  const noOrigin = await upgrade(new Request("https://sonosphere.test/api/ws"), server as never);
  expect(noOrigin?.status).toBe(403);
  expect(await noOrigin!.text()).toBe("Forbidden");

  state.crossSite = true;
  const cross = await upgrade(request(), server as never);
  expect(cross?.status).toBe(403);
  expect(state.hitsCalls).toEqual([]);
});

test("rate limits upgrade attempts by address and remembers blocked addresses", async () => {
  state.ip = "203.0.113.10";
  state.hitsWait = 5;
  const first = await upgrade(request(), server as never);
  expect(first?.status).toBe(429);
  expect(first?.headers.get("retry-after")).toBe("5");
  expect(await first!.text()).toBe("Too many connections");
  expect(state.hitsCalls).toEqual([["ws:203.0.113.10", 30, 60]]);

  state.hitsWait = 0;
  const blocked = await upgrade(request(), server as never);
  expect(blocked?.status).toBe(429);
  expect(Number(blocked?.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(state.hitsCalls).toHaveLength(1);
});

test("rejects an unknown session token", async () => {
  state.token = "stale-token";
  const response = await upgrade(request(), server as never);
  expect(response?.status).toBe(401);
  expect(await response!.text()).toBe("Unauthorized");
});

test("caps authenticated and anonymous connections per user or address", async () => {
  state.user = user(100, "four") as never;
  state.actor = { id: 100 };
  for (let i = 0; i < 4; i++) websocket.open(socket({ userId: 100 }) as never);
  const full = await upgrade(request(), server as never);
  expect(full?.status).toBe(429);
  expect(full?.headers.get("retry-after")).toBeNull();

  for (const sock of sockets) websocket.close(sock as never);
  sockets.length = 0;
  state.user = null;
  state.actor = null;

  state.ip = "198.51.100.20";
  for (let i = 0; i < 3; i++) websocket.open(socket({ userId: 0, ip: "198.51.100.20" }) as never);
  expect((await upgrade(request(), server as never))?.status).toBeUndefined();
  websocket.open(socket({ userId: 0, ip: "198.51.100.20" }) as never);

  state.ip = "198.51.100.20";
  state.upgraded = null;
  const anonymousFull = await upgrade(request(), server as never);
  expect(anonymousFull?.status).toBe(429);

  websocket.close(sockets[0] as never);
  expect((await upgrade(request(), server as never))?.status).toBeUndefined();

  state.ip = "198.51.100.21";
  expect((await upgrade(request(), server as never))?.status).toBeUndefined();
});

test("hands connection metadata to Bun on a successful upgrade", async () => {
  state.user = user(200, "listener") as never;
  state.actor = { id: 200 };
  state.token = "session-token";
  state.ip = "198.51.100.30";

  const response = await upgrade(request(), server as never);
  expect(response).toBeUndefined();
  expect(state.upgraded?.data).toMatchObject({
    userId: 200,
    actorId: 200,
    token: "session-token",
    ip: "198.51.100.30",
    listening: new Set(),
    listenVersion: 0,
    msgs: 0,
  });
  expect(state.upgraded?.data.checkedAt).toBeLessThanOrEqual(Date.now());

  state.upgradeResult = false;
  const refused = await upgrade(request(), server as never);
  expect(refused?.status).toBe(426);
  expect(await refused!.text()).toBe("Expected a WebSocket");
});

test("answers ping frames and ignores malformed client messages", () => {
  const sock = socket({ userId: 1 });
  websocket.message(sock as never, '{"t":"ping"}');
  websocket.message(sock as never, '{"t":"ping"}');
  expect(sock.sent).toEqual(['{"t":"pong"}', '{"t":"pong"}']);

  const calls = state.clientCalls.length;
  for (const raw of ["nope", "{}", "[]", "null", '{"t":1}', Buffer.from('{"t":"ping"}')]) {
    websocket.message(sock as never, raw as never);
  }
  expect(sock.sent).toHaveLength(2);
  expect(sock.closed).toEqual([]);
  expect(state.clientCalls).toHaveLength(calls);
});

test("closes sockets that send too many messages in a window", () => {
  const sock = socket({ userId: 1, msgs: 40, windowAt: Date.now() });
  websocket.message(sock as never, '{"t":"ping"}');
  expect(sock.sent).toEqual([]);
  expect(sock.closed).toEqual([{ code: 1008, reason: "Too many messages" }]);
});

test("resets the message window after ten seconds", () => {
  const sock = socket({ userId: 1, msgs: 100, windowAt: Date.now() - 10_001 });
  websocket.message(sock as never, '{"t":"ping"}');
  expect(sock.sent).toEqual(['{"t":"pong"}']);
  expect(sock.closed).toEqual([]);
  expect(sock.data.msgs).toBe(1);
});

test("subscribes listeners and sends their current state", async () => {
  const alice = user(201, "alice");
  state.byName.set("alice", alice);
  const sock = socket({ userId: 500 });

  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice", "alice"] }));
  await flush();

  expect(state.nameCalls).toEqual(["alice"]);
  expect(sock.data.listening).toEqual(new Set([201]));
  expect(sock.sent.map((text) => JSON.parse(text))).toEqual([
    { t: "listening", userId: 201, name: "alice", change: "scrobbles" },
  ]);

  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice"] }));
  await flush();
  expect(sock.sent).toHaveLength(2);
  expect(state.nameCalls).toEqual(["alice"]);
});

test("caches unresolved listener names per socket", async () => {
  state.byName.set("alice", user(205, "alice"));
  const sock = socket({ userId: 501 });

  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice", "ghost"] }));
  await flush();
  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice", "ghost"] }));
  await flush();

  expect(state.nameCalls).toEqual(["alice", "ghost"]);
  expect(sock.data.resolved.get("alice")).toMatchObject({ id: 205 });
  expect(sock.data.resolved.get("ghost")).toBeNull();
});

test("skips banned listeners and ignores invalid subscription lists", async () => {
  state.byName.set("banned", user(202, "banned", { banned: true }));
  const sock = socket({ userId: 500 });

  for (const names of ["alice", Array.from({ length: 9 }, (_, i) => `user${i}`), [1], ["x".repeat(61)]]) {
    websocket.message(sock as never, JSON.stringify({ t: "listen", names }));
  }
  await flush();
  expect(state.nameCalls).toEqual([]);
  expect(sock.sent).toEqual([]);

  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["banned"] }));
  await flush();
  expect(sock.data.listening).toEqual(new Set());
  expect(sock.sent).toEqual([]);
});

test("does not send current state when the viewer cannot see the listener", async () => {
  const alice = user(203, "private-alice");
  state.byName.set("private-alice", alice);
  const sock = socket({ userId: 500 });

  state.canSee = false;
  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["private-alice"] }));
  await flush();
  expect(sock.data.listening).toEqual(new Set([203]));
  expect(sock.sent).toEqual([]);
});

test("fans out listening changes to subscribers with visibility rules", async () => {
  const alice = user(204, "alice");
  const own = socket({ userId: 204 });
  const other = socket({ userId: 600 });
  websocket.open(own as never);
  websocket.open(other as never);
  state.byName.set("alice", alice);
  state.byId.set(204, alice);

  websocket.message(own as never, JSON.stringify({ t: "listen", names: ["alice"] }));
  websocket.message(other as never, JSON.stringify({ t: "listen", names: ["alice"] }));
  await flush();
  own.sent = [];
  other.sent = [];

  state.subscriber!(JSON.stringify({ listening: 204, change: "start" }));
  await flush();
  const text = JSON.stringify({ t: "listening", userId: 204, name: "alice", change: "start" });
  expect(own.sent).toEqual([text]);
  expect(other.sent).toEqual([text]);
  expect(state.idCalls).toEqual([204]);

  own.sent = [];
  other.sent = [];
  state.subscriber!(JSON.stringify({ listening: 204, change: "nowplaying" }));
  await flush();
  expect(state.idCalls).toEqual([204]);

  own.sent = [];
  other.sent = [];
  state.byId.set(204, { ...alice, hideRecent: true });
  listeningProfileChanged(204);
  state.subscriber!(JSON.stringify({ listening: 204, change: "stop" }));
  await flush();
  expect(state.idCalls).toEqual([204, 204]);
  expect(own.sent).toEqual([JSON.stringify({ t: "listening", userId: 204, name: "alice", change: "stop" })]);
  expect(other.sent).toEqual([]);

  own.sent = [];
  other.sent = [];
  state.byId.set(204, { ...alice, banned: true });
  state.subscriber!(JSON.stringify({ profile: 204 }));
  state.subscriber!(JSON.stringify({ listening: 204, change: "stop" }));
  await flush();
  expect(state.idCalls).toEqual([204, 204, 204]);
  expect(own.sent).toEqual([]);
});

test("fans out batched listening events", async () => {
  const alice = user(206, "alice");
  state.byName.set("alice", alice);
  state.byId.set(206, alice);
  const sock = socket({ userId: 601 });
  websocket.open(sock as never);
  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice"] }));
  await flush();
  sock.sent = [];

  state.subscriber!(JSON.stringify({ ls: [{ u: 206, change: "nowplaying" }] }));
  await flush();
  expect(sock.sent).toEqual([JSON.stringify({ t: "listening", userId: 206, name: "alice", change: "nowplaying" })]);
});

test("sends own now-playing state on open, change and reconnect without a listening subscription", async () => {
  const activeUntil = Math.floor(Date.now() / 1000) + 60;
  const readExpiry = mock((_id: number): number | null => activeUntil);
  state.playingExpiry = readExpiry;
  const own = socket({ userId: 207, actorId: 208 });
  const anonymous = socket();
  websocket.open(own as never);
  websocket.open(anonymous as never);
  await flush();
  const playing = JSON.stringify({ t: "self-now-playing", userId: 207, expiresAt: activeUntil });
  const stopped = JSON.stringify({ t: "self-now-playing", userId: 207, expiresAt: null });
  expect(readExpiry.mock.calls).toEqual([[207]]);
  expect(own.sent).toEqual([playing]);
  expect(anonymous.sent).toEqual([]);

  state.subscriber!(JSON.stringify({ ls: [{ u: 207, change: "scrobbles" }] }));
  await flush();
  expect(readExpiry).toHaveBeenCalledTimes(1);

  readExpiry.mockReturnValue(null);
  state.subscriber!(JSON.stringify({ ls: [{ u: 207, change: "scrobbles", nowPlayingChanged: true }] }));
  await flush();
  expect(own.sent).toEqual([playing, stopped]);

  websocket.close(own as never);
  const reconnected = socket({ userId: 207 });
  readExpiry.mockReturnValue(activeUntil);
  websocket.open(reconnected as never);
  await flush();
  expect(reconnected.sent).toEqual([playing]);
  expect(own.sent).toEqual([playing, stopped]);
});

test("discards a now-playing snapshot when a more recent read finishes first", async () => {
  const pending = Promise.withResolvers<number | null>();
  state.playingExpiry = () => pending.promise;
  const own = socket({ userId: 209 });
  websocket.open(own as never);

  state.playingExpiry = () => null;
  state.subscriber!(JSON.stringify({ ls: [{ u: 209, change: "nowplaying" }] }));
  await flush();
  pending.resolve(Math.floor(Date.now() / 1000) + 60);
  await flush();
  expect(own.sent).toEqual([JSON.stringify({ t: "self-now-playing", userId: 209, expiresAt: null })]);
});

test("notifies listening change hooks and supports unsubscribing", () => {
  const seen: number[] = [];
  const stop = onListeningChange((id) => seen.push(id));
  state.subscriber!(JSON.stringify({ listening: 299, change: "start" }));
  expect(seen).toEqual([299]);
  stop();
  state.subscriber!(JSON.stringify({ listening: 299, change: "stop" }));
  expect(seen).toEqual([299]);
});

test("only subscribed authenticated followers get batched listening updates and a catch-up on subscription", async () => {
  const anonymous = socket();
  const viewer = socket({ userId: 7 });
  const secondTab = socket({ userId: 7 });
  const unrelated = socket({ userId: 8 });
  for (const sock of [anonymous, viewer, secondTab, unrelated]) websocket.open(sock as never);
  await flush();
  for (const sock of [viewer, secondTab, unrelated]) sock.sent.splice(0);

  const subscribe = '{"t":"listen-following","on":true}';
  const refresh = '{"t":"following-listening"}';
  for (const sock of [anonymous, viewer, unrelated]) websocket.message(sock as never, subscribe);
  websocket.message(secondTab as never, '{"t":"listen-following","on":"true"}');
  expect(viewer.sent.splice(0)).toEqual([refresh]);
  expect(unrelated.sent.splice(0)).toEqual([refresh]);
  expect(anonymous.sent).toEqual([]);
  expect(secondTab.sent).toEqual([]);

  state.watchingViewers = [7];
  state.subscriber!(
    JSON.stringify({
      ls: [
        { u: 2, change: "nowplaying" },
        { u: 3, change: "scrobbles" },
      ],
    })
  );
  await flush();
  expect(state.watchingCalls).toEqual([[[2, 3], [7, 8], false]]);
  expect(viewer.sent.splice(0)).toEqual([refresh]);
  expect(unrelated.sent).toEqual([]);
  expect(secondTab.sent).toEqual([]);

  state.subscriber!('{"profile":2}');
  await flush();
  expect(state.watchingCalls.at(-1)).toEqual([[2], [7, 8], true]);
  expect(viewer.sent.splice(0)).toEqual([refresh]);

  followingListeningChanged(7);
  state.subscriber!(JSON.stringify(published()[0]));
  expect(viewer.sent.splice(0)).toEqual([refresh]);
  expect(secondTab.sent).toEqual([]);

  websocket.message(viewer as never, '{"t":"listen-following","on":false}');
  websocket.close(unrelated as never);
  state.subscriber!('{"listening":2,"change":"nowplaying"}');
  await flush();
  expect(state.watchingCalls).toHaveLength(2);
  expect(viewer.sent).toEqual([]);

  websocket.message(secondTab as never, subscribe);
  expect(secondTab.sent).toEqual([refresh]);
});

test("delivers direct and multi-user fanout messages", async () => {
  state.subscriber!("not json");
  state.subscriber!(JSON.stringify({ listening: 999, change: "start" }));

  const one = socket({ userId: 300 });
  const two = socket({ userId: 301 });
  websocket.open(one as never);
  websocket.open(two as never);
  state.published = [];

  state.subscriber!(JSON.stringify({ u: 300, e: { hello: 1 } }));
  state.subscriber!(JSON.stringify({ us: [300, 301], e: { hello: 2 } }));
  expect(one.sent).toEqual(['{"hello":1}', '{"hello":2}']);
  expect(two.sent).toEqual(['{"hello":2}']);

  state.subscriber!(JSON.stringify({ u: 300, bye: true }));
  expect(one.closed).toEqual([{ code: 1008, reason: "Signed out" }]);

  state.subscriber!(JSON.stringify({ u: 999, e: { ignored: true } }));
  state.subscriber!(JSON.stringify({ us: [999], e: { ignored: true } }));
  expect(two.sent).toEqual(['{"hello":2}']);
});

test("publishes push, multi-push, listening and disconnect events", async () => {
  push(400, { t: "one" });
  pushMany([401, 401], { t: "two" });
  pushMany([401, 402], { t: "three" });
  pushMany([], { t: "never" });
  listeningChanged(403, "nowplaying");
  listeningProfileChanged(405);
  disconnect(404);
  await flush();
  await settle();

  expect(published()).toEqual([
    { u: 400, e: { t: "one" } },
    { u: 401, e: { t: "two" } },
    { us: [401, 402], e: { t: "three" } },
    { profile: 405 },
    { u: 404, bye: true },
    { ls: [{ u: 403, change: "nowplaying" }] },
  ]);
});

test("coalesces listening changes per user into one publish", async () => {
  listeningChanged(410, "nowplaying");
  listeningChanged(411, "nowplaying");
  listeningChanged(410, "scrobbles");
  listeningChanged(411, "nowplaying");
  listeningChanged(412, "scrobbles");
  expect(state.published).toEqual([]);

  await settle();
  expect(published()).toEqual([
    {
      ls: [
        { u: 410, change: "scrobbles", nowPlayingChanged: true },
        { u: 411, change: "nowplaying" },
        { u: 412, change: "scrobbles" },
      ],
    },
  ]);
});

test("runs client messages only for authenticated sockets", () => {
  onClientMessage((userId, msg) => state.clientCalls.push({ userId, msg }));
  const anonymous = socket({ userId: 0 });
  const member = socket({ userId: 405 });

  websocket.message(anonymous as never, '{"t":"chat","text":"hi"}');
  websocket.message(member as never, '{"t":"chat","text":"hi"}');
  expect(state.clientCalls).toEqual([{ userId: 405, msg: { t: "chat", text: "hi" } }]);
});

test("throttles typing events per socket", () => {
  onClientMessage((userId, msg) => state.clientCalls.push({ userId, msg }));
  const sock = socket({ userId: 406 });

  websocket.message(sock as never, '{"t":"typing"}');
  websocket.message(sock as never, '{"t":"typing"}');
  expect(state.clientCalls).toHaveLength(1);

  sock.data.typedAt -= 2_000;
  websocket.message(sock as never, '{"t":"typing"}');
  expect(state.clientCalls).toHaveLength(2);

  websocket.message(sock as never, '{"t":"chat"}');
  expect(state.clientCalls).toHaveLength(3);
});

test("closing a socket removes it and its listening subscriptions", async () => {
  const alice = user(407, "alice");
  state.byName.set("alice", alice);
  state.byId.set(407, alice);
  const sock = socket({ userId: 408 });
  websocket.open(sock as never);
  websocket.message(sock as never, JSON.stringify({ t: "listen", names: ["alice"] }));
  await flush();

  websocket.close(sock as never);
  sock.sent = [];
  state.subscriber!(JSON.stringify({ listening: 407, change: "stop" }));
  await flush();
  expect(sock.sent).toEqual([]);
});
