import { afterAll, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:net";
import { asc, eq } from "drizzle-orm";
import { outbox } from "./db/schema";

const enabled = process.env.SONOSPHERE_BACKGROUND_TEST === "1";
const integration = test.skipIf(!enabled);
let closeDb: (() => Promise<void>) | undefined;
let smtp: ReturnType<typeof createServer> | undefined;

function localFixture(name: string) {
  const raw = process.env[name];
  if (!raw || new URL(raw).hostname !== "127.0.0.1")
    throw new Error(`${name} must point to an isolated loopback fixture`);
  return raw;
}

if (enabled) {
  const databaseUrl = localFixture("BACKGROUND_TEST_DATABASE_URL");
  if (new URL(databaseUrl).pathname !== "/sonosphere_background_test") {
    throw new Error("Use a dedicated sonosphere_background_test database");
  }
  process.env.DATABASE_URL = databaseUrl;
  process.env.VALKEY_URL = localFixture("BACKGROUND_TEST_VALKEY_URL");
}

afterAll(async () => {
  smtp?.close();
  await closeDb?.();
});

function replica(source: string, name: string) {
  return Bun.spawn([process.execPath, "--no-env-file", "-e", source], {
    env: { VALKEY_URL: process.env.VALKEY_URL!, JOB_NAME: name },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
}

integration(
  "replicas skip a renewed lease and recover after the owner dies",
  async () => {
    const name = `regression:${crypto.randomUUID()}`;
    const owner = replica(
      `import { exclusive } from './server/kv';
     await exclusive(process.env.JOB_NAME, 1500, async () => {
       console.log('held');
       await Bun.sleep(30000);
     });`,
      name
    );
    const reader = owner.stdout.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("held");
      await Bun.sleep(1700);
      const { exclusive } = await import("./kv");
      expect(await exclusive(name, 1500, async () => "ran")).toBeNull();
      owner.kill("SIGKILL");
      await owner.exited;
      const deadline = Date.now() + 3000;
      let result: string | null = null;
      while (result === null && Date.now() < deadline) {
        result = await exclusive(name, 1500, async () => "ran");
        if (result === null) await Bun.sleep(50);
      }
      expect(result).toBe("ran");
    } finally {
      reader.releaseLock();
      if (owner.exitCode === null) owner.kill();
      await owner.exited;
    }
  },
  10_000
);

integration("shutdown stops new jobs and retains the lease until the writer settles", async () => {
  const name = `regression:${crypto.randomUUID()}`;
  const owner = replica(
    `import { drainLeases, exclusive } from './server/kv';
     let drained;
     await exclusive(process.env.JOB_NAME, 30000, async () => {
       drained = drainLeases();
       console.log(await exclusive('another-job', 30000, async () => 'unexpected') === null ? 'closed' : 'ran');
       await Bun.stdin.text();
     });
     await drained;
     process.exit(0);`,
    name
  );
  const reader = owner.stdout.getReader();
  try {
    expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("closed");
    const { exclusive } = await import("./kv");
    expect(await exclusive(name, 1500, async () => "early")).toBeNull();
    owner.stdin.end();
    expect(await owner.exited).toBe(0);
    expect(await exclusive(name, 1500, async () => "ran")).toBe("ran");
  } finally {
    reader.releaseLock();
    if (owner.exitCode === null) owner.kill();
    await owner.exited;
  }
});

integration(
  "the shared queue deduplicates, caps concurrent batches, and keeps a claimed batch until acknowledged",
  async () => {
    const { setAdd, setClaim, setFinish } = await import("./kv");
    const key = `regression:${crypto.randomUUID()}`;
    await setAdd(key, ["a", "a", "b"], 4);
    await Promise.all([setAdd(key, ["b", "c", "d", "e"], 4), setAdd(key, ["f", "g", "h"], 4)]);
    const claimed = await setClaim(key, 10);
    expect(claimed?.members).toHaveLength(4);
    expect(new Set(claimed?.members).size).toBe(4);
    expect(claimed?.members).toContain("a");
    expect(claimed?.members).toContain("b");
    expect(await setClaim(key, 10)).toEqual(claimed);
    await setFinish(key, claimed!);
    expect(await setClaim(key, 10)).toBeNull();
  }
);

integration("shared JSON expires and concurrent consumers can take a value only once", async () => {
  const { getJson, setJson, takeJson } = await import("./kv");
  const key = `regression:${crypto.randomUUID()}`;
  const value = { version: 1 };
  await setJson(key, value, 5000);
  expect(await getJson(key)).toEqual(value);
  expect((await Promise.all([takeJson(key), takeJson(key)])).filter(Boolean)).toEqual([value]);
  await setJson(key, value, 25);
  await Bun.sleep(75);
  expect(await getJson(key)).toBeNull();
});

integration(
  "mail retries a transient SMTP rejection, skips future rows, and removes delivered mail once",
  async () => {
    const deliveries: string[] = [];
    let attempts = 0;
    smtp = createServer((socket) => {
      socket.write("220 fixture SMTP\r\n");
      socket.setEncoding("utf8");
      let buffer = "";
      let message: string[] | null = null;
      socket.on("data", (chunk) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\r\n"); end !== -1; end = buffer.indexOf("\r\n")) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (message && line !== ".") message.push(line);
          else if (message) {
            attempts++;
            if (attempts === 1) socket.write("451 temporary failure\r\n");
            else {
              deliveries.push(message.join("\r\n"));
              socket.write("250 accepted\r\n");
            }
            message = null;
          } else if (line === "DATA") {
            message = [];
            socket.write("354 send data\r\n");
          } else if (line === "QUIT") socket.end("221 bye\r\n");
          else socket.write("250 fixture\r\n");
        }
      });
    }).listen(0, "127.0.0.1");
    await once(smtp, "listening");
    const address = smtp.address();
    if (!address || typeof address === "string") throw new Error("SMTP fixture has no TCP port");
    process.env.SMTP_URL = `smtp://127.0.0.1:${address.port}`;
    process.env.MAIL_DAILY_LIMIT = "0";
    const client = await import("./db/client");
    const { db } = client;
    closeDb = () => client.pg.end();
    const { deliver } = await import("./mail");
    const now = Math.floor(Date.now() / 1000);
    const message = { to: "listener@example.test", text: "plain", html: "<p>html</p>", createdAt: now };
    const [due, future] = await db
      .insert(outbox)
      .values([
        { ...message, subject: "Due fixture", nextAt: now },
        { ...message, subject: "Future fixture", nextAt: now + 3600 },
      ])
      .returning();
    try {
      await deliver();
      const [retry] = await db.select().from(outbox).where(eq(outbox.id, due!.id));
      expect(retry?.attempts).toBe(1);
      expect(retry?.error).toContain("451 temporary failure");
      expect(retry!.nextAt).toBeGreaterThanOrEqual(now + 60);
      await deliver();
      expect(attempts).toBe(1);
      await db.update(outbox).set({ nextAt: now }).where(eq(outbox.id, due!.id));
      await Promise.all([deliver(), deliver()]);
      await deliver();
      expect(attempts).toBe(2);
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toContain("Subject: Due fixture");
      expect(deliveries[0]).toContain("Content-Type: multipart/alternative");
      expect((await db.select().from(outbox).orderBy(asc(outbox.id))).map(({ id }) => id)).toEqual([future!.id]);
    } finally {
      await db.delete(outbox).where(eq(outbox.id, due!.id));
      await db.delete(outbox).where(eq(outbox.id, future!.id));
    }
  },
  20_000
);
