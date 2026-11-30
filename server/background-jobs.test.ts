import { afterEach, expect, test } from "bun:test";
import { drainServer, startBackgroundJobs, stopBackgroundJobs } from "./background-jobs";

const deferred = () => Promise.withResolvers<void>();

afterEach(stopBackgroundJobs);

test("schedules startup corrections and replaces every timer on restart", async () => {
  const timers = new Map<number, { run: () => void; delay: number; repeat: boolean }>();
  let next = 0;
  const schedule = (run: () => void, delay: number, repeat: boolean) => {
    const id = ++next;
    timers.set(id, { run, delay, repeat });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  const originals = { setTimeout, setInterval, clearTimeout, clearInterval };
  globalThis.setTimeout = ((run: () => void, delay?: number) => schedule(run, delay ?? 0, false)) as typeof setTimeout;
  globalThis.setInterval = ((run: () => void, delay?: number) => schedule(run, delay ?? 0, true)) as typeof setInterval;
  globalThis.clearTimeout = (id) => void timers.delete(Number(id));
  globalThis.clearInterval = globalThis.clearTimeout;
  try {
    const events: string[] = [];
    const job = (name: string) => async () => void events.push(name);
    const jobs = {
      tidy: job("tidy"),
      corrections: job("corrections"),
      expirePlaying: job("playing"),
      digests: job("digests"),
      deliver: job("mail"),
      report: (error: unknown) => events.push(String(error)),
    };
    startBackgroundJobs(jobs);
    const originalIds = [...timers.keys()];
    startBackgroundJobs(jobs);
    expect(events).toEqual(["corrections", "corrections"]);
    expect(originalIds.some((id) => timers.has(id))).toBe(false);
    expect([...timers.values()].map(({ delay, repeat }) => [delay, repeat])).toEqual([
      [60_000, false],
      [600_000, true],
      [30_000, true],
      [60_000, true],
      [30_000, true],
    ]);
    for (const { run } of timers.values()) run();
    expect(events.slice(2)).toEqual(["corrections", "tidy", "corrections", "tidy", "playing", "digests", "mail"]);
    stopBackgroundJobs();
    expect(timers.size).toBe(0);
  } finally {
    stopBackgroundJobs();
    Object.assign(globalThis, originals);
  }
});

test("shutdown starts draining immediately and waits for locks before exiting", async () => {
  const locks = deferred();
  const requests = deferred();
  const events: string[] = [];
  const shutdown = drainServer(
    (force) => {
      events.push(`stop:${Boolean(force)}`);
      return requests.promise;
    },
    () => {
      events.push("release");
      return locks.promise;
    },
    () => events.push("exit")
  );
  expect(events).toEqual(["release", "stop:false"]);
  requests.resolve();
  await Promise.resolve();
  expect(events).toEqual(["release", "stop:false"]);
  locks.resolve();
  await shutdown;
  expect(events).toEqual(["release", "stop:false", "exit"]);
});
