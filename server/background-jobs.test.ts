import { afterEach, expect, test } from "bun:test";
import { drainServer, startBackgroundJobs, stopBackgroundJobs, type HousekeepingJob } from "./background-jobs";

const deferred = () => Promise.withResolvers<void>();

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function fakeTimers() {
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
  globalThis.clearInterval = (id) => void timers.delete(Number(id));
  return {
    timers,
    fire: (delay: number) => {
      for (const [id, timer] of [...timers.entries()]) {
        if (timer.repeat || timer.delay !== delay) continue;
        timers.delete(id);
        timer.run();
      }
    },
    restore: () => Object.assign(globalThis, originals),
  };
}

afterEach(stopBackgroundJobs);

test("schedules startup corrections and replaces every timer on restart", async () => {
  const clock = fakeTimers();
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    const events: string[] = [];
    const job = (name: string) => async () => void events.push(name);
    const jobs = {
      housekeeping: [
        { name: "tokens", every: 600_000, budget: 60_000, run: job("tokens") },
        { name: "images", every: 86_400_000, budget: 60_000, lane: "media", run: job("images") },
        { name: "digests", every: 86_400_000, budget: 60_000, lane: "media", run: job("digests") },
      ] satisfies HousekeepingJob[],
      corrections: job("corrections"),
      expirePlaying: job("playing"),
      deliver: job("mail"),
      report: (error: unknown) => events.push(String(error)),
    };
    startBackgroundJobs(jobs);
    const originalIds = [...clock.timers.keys()];
    startBackgroundJobs(jobs);
    expect(events).toEqual(["corrections", "corrections"]);
    expect(originalIds.some((id) => clock.timers.has(id))).toBe(false);
    expect([...clock.timers.values()].map(({ delay, repeat }) => [delay, repeat])).toEqual([
      [60_000, false],
      [60_000, false],
      [60_000, false],
      [600_000, true],
      [30_000, true],
      [60_000, true],
      [30_000, true],
    ]);
    clock.fire(60_000);
    await flush();
    expect(events.slice(2)).toEqual(["tokens", "images", "digests"]);
    expect([...clock.timers.values()].filter(({ repeat }) => !repeat).map(({ delay }) => delay)).toEqual([
      600_000, 86_400_000, 86_400_000,
    ]);
    stopBackgroundJobs();
    expect(clock.timers.size).toBe(0);
  } finally {
    stopBackgroundJobs();
    clock.restore();
    Math.random = random;
  }
});

test("bounds concurrency and lets only one job in a lane run at a time", async () => {
  const clock = fakeTimers();
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const events: string[] = [];
    const housekeeping = gates.map(
      (gate, i): HousekeepingJob => ({
        name: `job-${i}`,
        every: 60_000,
        budget: 60_000,
        ...(i >= 2 && { lane: "shared" }),
        run: async () => {
          events.push(`start:${i}`);
          await gate.promise;
        },
      })
    );
    startBackgroundJobs({
      housekeeping,
      corrections: async () => {},
      expirePlaying: async () => {},
      deliver: async () => {},
      report: () => {},
    });
    clock.fire(60_000);
    await flush();
    expect(events).toEqual(["start:0", "start:1"]);
    gates[0]!.resolve();
    await flush();
    expect(events).toEqual(["start:0", "start:1", "start:2"]);
    gates[1]!.resolve();
    await flush();
    expect(events).toEqual(["start:0", "start:1", "start:2"]);
    gates[2]!.resolve();
    await flush();
    expect(events).toEqual(["start:0", "start:1", "start:2", "start:3"]);
    gates[3]!.resolve();
    await flush();
  } finally {
    stopBackgroundJobs();
    clock.restore();
    Math.random = random;
  }
});

test("keeps a slot when a job overruns its budget and starts the next job after it settles", async () => {
  const clock = fakeTimers();
  try {
    const stuck = deferred();
    const blocker = deferred();
    const events: string[] = [];
    const errors: unknown[] = [];
    startBackgroundJobs({
      housekeeping: [
        {
          name: "stuck",
          every: 60_000,
          budget: 5_000,
          lane: "shared",
          run: async () => {
            events.push("stuck");
            await stuck.promise;
          },
        },
        {
          name: "blocker",
          every: 60_000,
          budget: 30_000,
          run: async () => {
            events.push("blocker");
            await blocker.promise;
          },
        },
        { name: "queued", every: 60_000, budget: 60_000, lane: "shared", run: async () => void events.push("queued") },
        { name: "freed", every: 60_000, budget: 60_000, run: async () => void events.push("freed") },
      ],
      corrections: async () => {},
      expirePlaying: async () => {},
      deliver: async () => {},
      report: (error) => errors.push(error),
    });
    clock.fire(60_000);
    await flush();
    expect(events).toEqual(["stuck", "blocker"]);
    clock.fire(5_000);
    await flush();
    expect(events).toEqual(["stuck", "blocker"]);
    expect(String(errors[0])).toBe("Error: stuck exceeded its 5000 ms budget");
    stuck.resolve();
    await flush();
    expect(events).toEqual(["stuck", "blocker", "freed", "queued"]);
    blocker.resolve();
    await flush();
  } finally {
    stopBackgroundJobs();
    clock.restore();
  }
});

test("isolates a failing job and schedules its next run", async () => {
  const clock = fakeTimers();
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    const events: string[] = [];
    const errors: unknown[] = [];
    startBackgroundJobs({
      housekeeping: [
        {
          name: "failing",
          every: 600_000,
          budget: 60_000,
          run: async () => {
            throw new Error("boom");
          },
        },
        { name: "healthy", every: 600_000, budget: 60_000, run: async () => void events.push("healthy") },
      ],
      corrections: async () => {},
      expirePlaying: async () => {},
      deliver: async () => {},
      report: (error) => errors.push(error),
    });
    clock.fire(60_000);
    await flush();
    expect(events).toEqual(["healthy"]);
    expect(String(errors[0])).toBe("Error: boom");
    expect([...clock.timers.values()].filter(({ repeat }) => !repeat).map(({ delay }) => delay)).toEqual([
      600_000, 600_000,
    ]);
  } finally {
    stopBackgroundJobs();
    clock.restore();
    Math.random = random;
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
