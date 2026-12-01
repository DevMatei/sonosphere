import { expect, mock, test } from "bun:test";

type Factor = { kind: string; id: number; vec: Buffer };

test("the ALS worker replaces excluded factors and scopes dismissals to the training cohort", async () => {
  const writes: string[] = [];
  const factors: Factor[] = [{ kind: "user", id: 99, vec: Buffer.alloc(0) }];
  const tx = (first: TemplateStringsArray | Factor[], rows?: Factor[]) => {
    if (!("raw" in first)) return first;
    const query = first[0]!.trim();
    if (query.startsWith("DELETE FROM taste_factors")) {
      writes.push("delete");
      factors.length = 0;
    } else if (query.startsWith("INSERT INTO taste_factors")) {
      writes.push("insert");
      factors.push(...rows!);
    } else if (query.startsWith("INSERT INTO meta")) {
      writes.push("model");
    }
  };
  const db = Object.assign(
    (parts: TemplateStringsArray, ...params: unknown[]) => {
      const query = parts.join("?");
      if (query.includes("WITH listeners AS MATERIALIZED")) {
        expect(params).toEqual([2000, 500, 50_000]);
        expect(query).toContain("ORDER BY SUM(plays) DESC, user_id LIMIT ?");
        expect(query).toContain("ORDER BY plays DESC, artist_id LIMIT ?");
        expect(query).toContain("GROUP BY u HAVING COUNT(*) >= 2");
        return [
          { u: 1, artists: [10, 11], plays: [7, 3] },
          { u: 2, artists: [11, 12], plays: [8, 2] },
          { u: 3, artists: [12, 10], plays: [9, 1] },
        ];
      }
      expect(query).toContain("FROM rec_dislikes");
      expect(query).toContain("ORDER BY created_at DESC, kind, item_id LIMIT ?");
      expect(params).toEqual([[1, 2, 3], 100]);
      return {
        async *cursor() {
          yield [{ u: 1, a: 12, kind: "artist", at: Math.floor(Date.now() / 1000) }];
        },
      };
    },
    {
      async begin(publish: (transaction: typeof tx) => Promise<void>) {
        writes.push("begin");
        await publish(tx);
        writes.push("commit");
      },
      async end() {},
    }
  );
  mock.module("postgres", () => ({ default: () => db }));
  const { onmessage, postMessage } = globalThis;
  const reply = mock();
  globalThis.postMessage = reply;
  try {
    await import("./als-worker");
    await (globalThis.onmessage as ((event: MessageEvent) => unknown) | null)?.(
      new MessageEvent("message", { data: { url: "postgres://test" } })
    );
    expect(reply).toHaveBeenCalledWith({ ok: true, result: expect.objectContaining({ users: 3, artists: 3, k: 16 }) });
    expect(writes).toEqual(["begin", "delete", "insert", "insert", "model", "commit"]);
    expect(factors.map(({ kind, id, vec }) => [kind, id, vec.length])).toEqual([
      ["user", 1, 64],
      ["user", 2, 64],
      ["user", 3, 64],
      ["artist", 10, 64],
      ["artist", 11, 64],
      ["artist", 12, 64],
    ]);
  } finally {
    globalThis.onmessage = onmessage;
    globalThis.postMessage = postMessage;
  }
});
