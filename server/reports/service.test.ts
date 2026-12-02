import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";

const state = {
  pages: new Map<number, { label: string; link: string }>(),
  filed: [] as unknown[][],
};

mock.module("../db/client", () => ({
  db: {},
  transact: async <T>(fn: (tx: object) => Promise<T>): Promise<T> => fn({}),
}));
mock.module("../moderation/repo", () => ({
  reportTarget: async (type: string, id: number) =>
    type === "artist" && id === 12
      ? { authorId: null, author: null, text: "Glass Harbour", where: "Glass Harbour", link: "/music/Glass+Harbour" }
      : null,
  pageOf: async (_type: string, id: number) => state.pages.get(id) ?? null,
}));
mock.module("../site/audit", () => ({ audit: async () => {}, auditTx: async () => {}, auditManyTx: async () => {} }));
mock.module("./repo", () => ({
  filedSince: async () => 0,
  fileReport: async (...args: unknown[]) => {
    state.filed.push(args);
  },
  setSuspended: async () => {},
}));

const { fileReport } = await import("./service");
const me = { id: 7 } as Viewer;
const duplicate = { type: "artist", id: 12, reason: "duplicate", detail: "", duplicateOf: 13 };
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: Error) => e.message
  );

beforeEach(() => {
  state.pages = new Map([[13, { label: "Glass Harbor", link: "/music/Glass+Harbor" }]]);
  state.filed = [];
});

test("a duplicate report keeps the other artist in its snapshot", async () => {
  await fileReport(me, duplicate);

  const [[reporter, type, id, filing]] = state.filed as [[number, string, number, { snapshot: string }]];
  expect([reporter, type, id]).toEqual([7, "artist", 12]);
  expect(JSON.parse(filing.snapshot)).toMatchObject({ duplicateId: 13, duplicateName: "Glass Harbor" });
});

test("artists are only reported as duplicates, and duplicates only of other artists", async () => {
  expect(await refusal(fileReport(me, { ...duplicate, reason: "spam" }))).toBe("Pick a reason");
  expect(await refusal(fileReport(me, { ...duplicate, type: "shout" }))).toBe("Pick a reason");
  expect(await refusal(fileReport(me, { ...duplicate, duplicateOf: 0 }))).toBe("Pick the other artist");
  expect(await refusal(fileReport(me, { ...duplicate, duplicateOf: 12 }))).toBe("Pick two different items");
  expect(await refusal(fileReport(me, { ...duplicate, duplicateOf: 99 }))).toBe("Artist not found");
  expect(state.filed).toEqual([]);
});
