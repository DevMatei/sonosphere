import { afterAll, beforeEach, expect, test } from "bun:test";
import { watch, type Presence } from "./gateway";

type Frame = { op: number; d: unknown };

class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];

  readyState = FakeSocket.OPEN;
  sent: Frame[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data) as Frame);
  }

  close(code = 1000) {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }

  receive(op: number, d: unknown, rest: { t?: string; s?: number } = {}) {
    this.onmessage?.({ data: JSON.stringify({ op, d, ...rest }) });
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalSleep = Bun.sleep;

beforeEach(() => {
  FakeSocket.instances = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  Bun.sleep = originalSleep;
});

afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
  Bun.sleep = originalSleep;
});

const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 10 && !check(); i++) await Promise.resolve();
};

test("identifies, heartbeats and dispatches only this guild's presences", async () => {
  const seen: Presence[] = [];
  const all: Presence[][] = [];
  const run = watch("bot-token", "guild-1", {
    presence: (p) => seen.push(p),
    everyone: (list) => all.push(list),
  });

  const socket = FakeSocket.instances[0]!;
  expect(socket.url).toBe("wss://gateway.discord.gg/?v=10&encoding=json");

  socket.receive(10, { heartbeat_interval: 3_600_000 });
  expect(socket.sent[0]).toEqual({
    op: 2,
    d: {
      token: "bot-token",
      intents: 257,
      properties: { os: "linux", browser: "sonosphere", device: "sonosphere" },
    },
  });

  socket.receive(
    0,
    { resume_gateway_url: "wss://resume.test", session_id: "session", presences: [] },
    { t: "READY", s: 1 }
  );
  socket.receive(0, { id: "guild-2", presences: [{ user: { id: "other" } }] }, { t: "GUILD_CREATE", s: 2 });
  expect(all).toEqual([]);

  const activity = { type: 2, name: "YouTube Music", details: "Track", state: "Artist" };
  socket.receive(
    0,
    {
      id: "guild-1",
      presences: [{ user: { id: "u1" }, activities: [activity] }, { user: { id: "u2" } }],
    },
    { t: "GUILD_CREATE", s: 3 }
  );
  expect(all).toEqual([
    [
      { userId: "u1", activities: [activity] },
      { userId: "u2", activities: [] },
    ],
  ]);

  socket.receive(0, { guild_id: "guild-2", user: { id: "u3" }, activities: [] }, { t: "PRESENCE_UPDATE", s: 4 });
  expect(seen).toEqual([]);

  socket.receive(
    0,
    { guild_id: "guild-1", user: { id: "u4" }, activities: [activity] },
    { t: "PRESENCE_UPDATE", s: 5 }
  );
  expect(seen).toEqual([{ userId: "u4", activities: [activity] }]);

  socket.receive(1, null);
  expect(socket.sent.at(-1)).toEqual({ op: 1, d: 5 });

  socket.receive(11, null);
  expect(socket.sent).toHaveLength(2);

  socket.close(4004);
  await expect(run).rejects.toThrow("Discord refused the bot connection (4004)");
});

test("resumes on the gateway URL Discord handed out after a non-fatal close", async () => {
  Bun.sleep = async () => {};

  const run = watch("bot-token", "guild-1", { presence: () => {}, everyone: () => {} });
  const first = FakeSocket.instances[0]!;
  first.receive(10, { heartbeat_interval: 3_600_000 });
  first.receive(
    0,
    { resume_gateway_url: "wss://resume.test", session_id: "session", presences: [] },
    { t: "READY", s: 12 }
  );

  first.close(4000);
  await waitFor(() => FakeSocket.instances.length === 2);

  const second = FakeSocket.instances[1]!;
  expect(second.url).toBe("wss://resume.test/?v=10&encoding=json");
  second.receive(10, { heartbeat_interval: 3_600_000 });
  expect(second.sent[0]).toEqual({ op: 6, d: { token: "bot-token", session_id: "session", seq: 12 } });

  second.close(4004);
  await expect(run).rejects.toThrow("Discord refused the bot connection (4004)");
});

test("an invalid session discards the resume details and identifies again", async () => {
  Bun.sleep = async () => {};

  const run = watch("bot-token", "guild-1", { presence: () => {}, everyone: () => {} });
  const first = FakeSocket.instances[0]!;
  first.receive(10, { heartbeat_interval: 3_600_000 });
  first.receive(
    0,
    { resume_gateway_url: "wss://resume.test", session_id: "session", presences: [] },
    { t: "READY", s: 3 }
  );

  first.receive(9, null);
  await waitFor(() => FakeSocket.instances.length === 2);

  const second = FakeSocket.instances[1]!;
  second.receive(10, { heartbeat_interval: 3_600_000 });
  expect(second.sent[0]!.op).toBe(2);
  expect(second.sent[0]!.d).toMatchObject({ token: "bot-token" });

  second.close(4004);
  await expect(run).rejects.toThrow("Discord refused the bot connection (4004)");
});
