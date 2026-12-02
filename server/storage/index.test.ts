import { expect, test } from "bun:test";
import { mirrored, type Store } from "./index";

function memory(fail = false) {
  const files = new Map<string, { data: Uint8Array; type: string }>();
  const store: Store = {
    async put(key, data, type) {
      if (fail) throw new Error("down");
      files.set(key, { data, type });
    },
    async get(key) {
      if (fail) throw new Error("down");
      return (files.get(key)?.data as Uint8Array<ArrayBuffer>) ?? null;
    },
    async delete(key) {
      if (fail) throw new Error("down");
      files.delete(key);
    },
  };
  return { files, store };
}

const bytes = new Uint8Array([1, 2, 3]);

test("pictures are written to both stores and deleted from both", async () => {
  const nas = memory();
  const r2 = memory();
  const store = mirrored(nas.store, r2.store);
  await store.put("a/b.webp", bytes, "image/webp");
  expect([nas.files.has("a/b.webp"), r2.files.has("a/b.webp")]).toEqual([true, true]);
  await store.delete("a/b.webp");
  expect([nas.files.size, r2.files.size]).toEqual([0, 0]);
});

test("a picture only in the backup is served and copied back", async () => {
  const nas = memory();
  const r2 = memory();
  await r2.store.put("old.webp", bytes, "image/webp");
  const store = mirrored(nas.store, r2.store);
  expect(await store.get("old.webp")).toEqual(bytes);
  expect(nas.files.get("old.webp")?.type).toBe("image/webp");
  expect(await store.get("missing.webp")).toBeNull();
});

test("one store being down doesn't stop pictures", async () => {
  const r2 = memory();
  const store = mirrored(memory(true).store, r2.store);
  await store.put("new.webp", bytes, "image/webp");
  expect(await store.get("new.webp")).toEqual(bytes);
  await expect(mirrored(memory(true).store, memory(true).store).put("x.webp", bytes, "image/webp")).rejects.toThrow(
    "down"
  );
});
