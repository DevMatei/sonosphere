import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { setupDom, teardownDom } from "../../ui/test-dom";

const { document } = setupDom();
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const paths = new Set<string>();

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string) => {
    paths.add(path);
    return { data: { items: [] }, error: null, loading: false };
  },
  useParam: () => ["", () => {}],
  useTitle: () => {},
  qs: (params: Record<string, string>) => `?${new URLSearchParams(params)}`,
  api: async () => ({ ok: true }),
  artistUrl: (name: string) => `/music/${encodeURIComponent(name)}`,
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  userUrl: () => "",
  imageUrl: () => "",
  periods: () => [],
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => n.toLocaleString("en"),
  invalidateAll: () => {},
  invalidate: () => {},
}));

const { Duplicates } = await import("./duplicates");
const root = createRoot(document.getElementById("root")!);

afterAll(async () => {
  await act(async () => root.unmount());
  teardownDom();
});

test("the duplicate picker starts with a bounded artist search instead of loading every name", async () => {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Duplicates />
      </MemoryRouter>
    )
  );
  expect(document.querySelector('input[aria-label="Search artists"]')).not.toBeNull();
  expect(document.querySelector("form")).not.toBeNull();
  expect(paths.size).toBe(0);
});
