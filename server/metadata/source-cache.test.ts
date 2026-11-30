import { beforeEach, expect, mock, test } from "bun:test";

type Store = { key: string; value: unknown; ttl: number };

const state = {
  values: new Map<string, unknown>(),
  gets: [] as string[],
  sets: [] as Store[],
  getFailure: null as unknown,
};

mock.module("../kv", () => ({
  getJson: async (key: string) => {
    state.gets.push(key);
    if (state.getFailure) throw state.getFailure;
    return state.values.get(key) ?? null;
  },
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.sets.push({ key, value, ttl });
    state.values.set(key, value);
  },
}));

const { cachedLookup } = await import("./source-cache");

const defer = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  state.values.clear();
  state.gets = [];
  state.sets = [];
  state.getFailure = null;
});

test("a miss loads the value once and caches it for a day", async () => {
  let loads = 0;
  const load = async () => {
    loads++;
    return { id: 7 };
  };

  expect(await cachedLookup("musicbrainz", "/artist/x", ["a=1"], load)).toEqual({ id: 7 });

  expect(loads).toBe(1);
  expect(state.gets).toHaveLength(1);
  expect(state.gets[0]!).toStartWith("meta-result:v1:musicbrainz:");
  expect(state.sets).toHaveLength(1);
  expect(state.sets[0]!.key).toBe(state.gets[0]!);
  expect(state.sets[0]!.value).toEqual({ result: { id: 7 } });
  expect(state.sets[0]!.ttl).toBe(24 * 60 * 60 * 1000);
});

test("a hit is returned without loading and is not written again", async () => {
  let loads = 0;
  const load = async () => {
    loads++;
    return "fresh";
  };

  expect(await cachedLookup("lastfm", "seed", [], load)).toBe("fresh");
  state.gets = [];
  state.sets = [];

  expect(await cachedLookup("lastfm", "seed", [], load)).toBe("fresh");
  expect(loads).toBe(1);
  expect(state.sets).toHaveLength(0);
});

test("a null answer is cached for five minutes", async () => {
  let loads = 0;
  const result = await cachedLookup("musicbrainz", "/artist/none", [], async () => {
    loads++;
    return null;
  });

  expect(result).toBeNull();
  expect(loads).toBe(1);
  expect(state.sets).toHaveLength(1);
  expect(state.sets[0]!.value).toEqual({ result: null });
  expect(state.sets[0]!.ttl).toBe(5 * 60 * 1000);
});

test("concurrent callers share one lookup", async () => {
  const gate = defer<string>();
  let loads = 0;
  const load = () => {
    loads++;
    return gate.promise;
  };

  const first = cachedLookup("spotify", "GET", ["/me"], load);
  const second = cachedLookup("spotify", "GET", ["/me"], load);
  await Bun.sleep(0);
  expect(loads).toBe(1);

  gate.resolve("same");
  expect(await first).toBe("same");
  expect(await second).toBe("same");
  expect(state.sets).toHaveLength(1);
});

test("an interactive lookup and a spare-time lookup are not shared", async () => {
  const gate = defer<string>();
  let loads = 0;
  const load = () => {
    loads++;
    return gate.promise;
  };

  const interactive = cachedLookup("spotify", "GET", ["/search"], load, "interactive");
  const spare = cachedLookup("spotify", "GET", ["/search"], load, "spare");
  await Bun.sleep(0);
  expect(loads).toBe(2);

  gate.resolve("done");
  await Promise.all([interactive, spare]);
});

test("a failed load is not cached and can be retried", async () => {
  const failure = new Error("source down");
  let loads = 0;
  const load = async () => {
    loads++;
    if (loads === 1) throw failure;
    return "recovered";
  };

  await expect(cachedLookup("musicbrainz", "/artist/x", [], load)).rejects.toBe(failure);
  expect(state.sets).toHaveLength(0);

  expect(await cachedLookup("musicbrainz", "/artist/x", [], load)).toBe("recovered");
  expect(loads).toBe(2);
  expect(state.sets).toHaveLength(1);
});

test("a failed cache read is not treated as a miss", async () => {
  state.getFailure = new Error("kv down");
  let loads = 0;

  await expect(
    cachedLookup("musicbrainz", "/artist/x", [], async () => {
      loads++;
      return "value";
    })
  ).rejects.toThrow("kv down");
  expect(loads).toBe(0);
  expect(state.sets).toHaveLength(0);
});

test("the key follows the method and every parameter", async () => {
  await cachedLookup("lastfm", "album.getinfo", ["artist=a", "album=b"], async () => null);
  await cachedLookup("lastfm", "album.getinfo", ["artist=a", "album=c"], async () => null);

  expect(state.gets).toHaveLength(2);
  expect(state.gets[0]).not.toBe(state.gets[1]);
});
