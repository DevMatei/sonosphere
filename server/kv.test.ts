import { expect, test } from "bun:test";
import { attempt, exclusive, hits, LeaseLost, rateWindows, setJson } from "./kv";

test("a job's lease aborts once another owner replaces its lock", async () => {
  const name = crypto.randomUUID();
  const result = await exclusive(name, 60, async (lease) => {
    lease.check();
    await setJson(`lock:${name}`, "another-owner", 60_000);
    await new Promise((resolve) => lease.signal.addEventListener("abort", resolve, { once: true }));
    expect(() => lease.check()).toThrow(LeaseLost);
    return "stopped";
  });
  expect(result).toBe("stopped");
});

test("batched checks share counters with single checks and stop at the first rejection", async () => {
  const prefix = crypto.randomUUID();
  const sliding = { key: `${prefix}:sliding`, kind: "sliding", max: 1, seconds: 60 } as const;
  const fixed = { key: `${prefix}:fixed`, kind: "fixed", max: 2, seconds: 3600 } as const;

  expect(await rateWindows([sliding, fixed])).toEqual([0, 0]);
  expect(await attempt(sliding.key, sliding.max, sliding.seconds * 1000)).toBe(false);
  expect(await rateWindows([sliding, fixed])).toEqual([-1]);
  expect(await hits(fixed.key, fixed.max, fixed.seconds)).toBe(0);
  const waits = await rateWindows([fixed, sliding]);
  expect(waits).toHaveLength(1);
  expect(waits[0]).toBeGreaterThan(0);
});
