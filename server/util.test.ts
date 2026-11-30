import { expect, test } from "bun:test";
import {
  asObject,
  clean,
  digest,
  first,
  inParallel,
  isNetworkError,
  isObject,
  like,
  norm,
  now,
  rid,
  UUID,
} from "./util";

test("now returns whole unix seconds", () => {
  const before = Math.floor(Date.now() / 1000);
  const value = now();
  const after = Math.floor(Date.now() / 1000);
  expect(Number.isInteger(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(before);
  expect(value).toBeLessThanOrEqual(after);
});

test("digest is a stable sha256 hex digest", () => {
  expect(digest("secret")).toBe("2bb80d537b1da3e38bd30361aa855686bde0eacd7162fef6a25fe97bf527a25b");
  expect(digest("secret")).toBe(digest("secret"));
  expect(digest("secret")).not.toBe(digest("Secret"));
  expect(digest("")).toMatch(/^[0-9a-f]{64}$/);
});

test("norm normalizes compatibility characters, trims and collapses whitespace", () => {
  expect(norm("  Ｒadiohead   OK\u00a0Computer  ")).toBe("radiohead ok computer");
  expect(norm("\t\nA\r\nB\t")).toBe("a b");
  expect(norm("")).toBe("");
});

test("clean strips control characters, normalizes and truncates", () => {
  expect(clean("  a\u0000b\u001fc\u007fd  ")).toBe("abcd");
  expect(clean("  lots\n\t of   space  ")).toBe("lots of space");
  expect(clean("e\u0301")).toBe("é");
  expect(clean("abcdef", 3)).toBe("abc");
  expect(clean(undefined)).toBe("");
  expect(clean(null)).toBe("");
  expect(clean(42)).toBe("42");
  expect(clean("abcdef", 0)).toBe("");
});

test("rid produces hex ids of the requested size", () => {
  const id = rid();
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  expect(rid(8)).toMatch(/^[0-9a-f]{16}$/);
  expect(rid(0)).toBe("");
  expect(rid()).not.toBe(rid());
});

test("like escapes LIKE metacharacters and wraps the value", () => {
  expect(like("plain")).toBe("%plain%");
  expect(like("100%_done\\")).toBe("%100\\%\\_done\\\\%");
  expect(like("")).toBe("%%");
});

test("object guards accept plain objects only", () => {
  expect(isObject({})).toBe(true);
  expect(isObject({ a: 1 })).toBe(true);
  expect(isObject([])).toBe(false);
  expect(isObject(null)).toBe(false);
  expect(isObject(undefined)).toBe(false);
  expect(isObject("x")).toBe(false);
  expect(isObject(1)).toBe(false);

  const value = { a: 1 };
  expect(asObject(value)).toBe(value);
  expect(asObject([])).toBeNull();
  expect(asObject(null)).toBeNull();
});

test("UUID accepts canonical lowercase ids only", () => {
  expect(UUID.test("01234567-89ab-cdef-0123-456789abcdef")).toBe(true);
  expect(UUID.test("01234567-89AB-CDEF-0123-456789ABCDEF")).toBe(false);
  expect(UUID.test("01234567-89ab-cdef-0123-456789abcde")).toBe(false);
  expect(UUID.test("not-a-uuid")).toBe(false);
});

test("first returns the first row or null", async () => {
  expect(await first(Promise.resolve([{ id: 1 }, { id: 2 }]))).toEqual({ id: 1 });
  expect(await first(Promise.resolve([]))).toBeNull();
  const thenable = {
    then: (resolve: (rows: number[]) => void) => resolve([7]),
  } as unknown as PromiseLike<number[]>;
  expect(await first(thenable)).toBe(7);
});

test("inParallel runs at most n jobs at a time", async () => {
  const gates = Array.from({ length: 6 }, () => Promise.withResolvers<void>());
  let active = 0;
  let peak = 0;
  const started: number[] = [];
  const run = inParallel(
    3,
    gates.map((gate, index) => async () => {
      active++;
      peak = Math.max(peak, active);
      started.push(index);
      await gate.promise;
      active--;
    })
  );

  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(started).toHaveLength(3);
  expect(peak).toBe(3);

  for (const gate of gates) gate.resolve();
  await run;
  expect(started).toHaveLength(6);
  expect(peak).toBe(3);
});

test("inParallel continues after a failure and rethrows it", async () => {
  const events: string[] = [];
  const error = new Error("boom");
  const run = inParallel(2, [
    async () => {
      events.push("first");
      throw error;
    },
    async () => {
      events.push("second");
    },
    async () => {
      events.push("third");
    },
  ]);
  await expect(run).rejects.toBe(error);
  expect(events).toEqual(["first", "second", "third"]);
});

test("inParallel handles empty and zero-width batches", async () => {
  const events: string[] = [];
  await inParallel(4, []);
  await inParallel(0, [async () => void events.push("never")]);
  expect(events).toEqual([]);
});

test("isNetworkError recognizes transport failures", () => {
  expect(isNetworkError(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))).toBe(true);
  expect(isNetworkError(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(true);
  expect(isNetworkError(Object.assign(new Error("closed"), { code: "ConnectionClosed" }))).toBe(true);
  expect(isNetworkError(Object.assign(new Error("timeout"), { name: "TimeoutError" }))).toBe(true);
  expect(isNetworkError(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(true);

  expect(isNetworkError(new Error("boom"))).toBe(false);
  expect(isNetworkError(Object.assign(new Error("other"), { code: "ENOENT" }))).toBe(false);
  expect(isNetworkError(Object.assign(new Error("other"), { code: 1 }))).toBe(false);
  expect(isNetworkError("ECONNREFUSED")).toBe(false);
  expect(isNetworkError(null)).toBe(false);
});
