import { getJson, setJson } from "../kv";
import { digest } from "../util";

const HIT_TTL = 24 * 60 * 60 * 1000;
const MISS_TTL = 5 * 60 * 1000;
const pending = new Map<string, Promise<unknown>>();

export async function cachedLookup<T>(
  source: string,
  method: string,
  params: readonly string[],
  load: () => Promise<T | null>,
  lane = ""
): Promise<T | null> {
  const key = `meta-result:v1:${source}:${digest(JSON.stringify([method, ...params]))}`;
  const pendingKey = `${key}:${lane}`;
  const existing = pending.get(pendingKey);
  if (existing) return existing as Promise<T | null>;

  const lookup = (async () => {
    const cached = await getJson<{ result: T | null }>(key);
    if (cached) return cached.result;

    const result = await load();
    await setJson(key, { result }, result === null ? MISS_TTL : HIT_TTL);
    return result;
  })();
  pending.set(pendingKey, lookup);
  try {
    return await lookup;
  } finally {
    pending.delete(pendingKey);
  }
}
