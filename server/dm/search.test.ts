import { expect, mock, test } from "bun:test";

mock.module("../http", () => ({
  fail: (status: number, key: string) => {
    throw Object.assign(new Error(key), { status });
  },
}));
const { messageContext, searchPage } = await import("./search");

const row = (id: number, deletedAt: number | null = null) => ({ id, deletedAt });

test("search escapes SQL wildcards and reports another page without returning the sentinel", async () => {
  const find = mock(async () => Array.from({ length: 26 }, (_, id) => ({ id, from: 1, body: "match", at: 100 })));
  const result = await searchPage("  a_%\\  ", find);
  expect(find).toHaveBeenCalledWith("%a\\_\\%\\\\%", 26);
  expect(result.hits).toHaveLength(25);
  expect(result.more).toBe(true);
});

test("context returns chronological neighbors and refuses a cleared, deleted or hidden anchor", async () => {
  const find = mock(async (_after: number, _before: number | undefined, _limit: number, ascending?: boolean) =>
    ascending ? [row(10), row(14)] : [row(8), row(6)]
  );
  const page = await messageContext(10, find, 5);
  expect(page.messages.map((m) => m.id)).toEqual([6, 8, 10, 14]);
  expect(find.mock.calls).toEqual([
    [5, 10, 26],
    [9, undefined, 26, true],
  ]);
  await expect(messageContext(5, find, 5)).rejects.toMatchObject({ status: 404 });
  await expect(messageContext(10, async () => [row(10, 100)], 5)).rejects.toMatchObject({ status: 404 });
  await expect(messageContext(10, find, 5, async () => [row(8), row(14)])).rejects.toMatchObject({ status: 404 });
});
