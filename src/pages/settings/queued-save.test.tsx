import { afterAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { setupDom, teardownDom } from "../../ui/test-dom";

const setMe = mock(() => {});
const calls: unknown[] = [];

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe }),
  mergeProfile: () => () => null,
  api: async (_path: string, options: { body: unknown }) => {
    calls.push(options.body);
    return { user: { id: 1 } };
  },
  useParam: () => ["", () => {}],
  useApi: () => ({ data: null, error: null, loading: false }),
  useDeferredValue: (value: unknown) => value,
  useTitle: () => {},
  qs: () => "",
  imageUrl: () => "",
  periods: () => [],
  userUrl: () => "",
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => n,
  invalidateAll: () => {},
  invalidate: () => {},
}));

const { document } = setupDom();
const { createRoot } = await import("react-dom/client");
const { useQueuedProfileSave } = await import("./shared");

let state: ReturnType<typeof useQueuedProfileSave> | undefined;
function Probe() {
  state = useQueuedProfileSave();
  return null;
}

const root = createRoot(document.getElementById("root")!);

afterAll(async () => {
  await act(async () => root.unmount());
  teardownDom();
});

test("rapid setting changes become one PATCH with the latest values", async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => {
    state!.queue({ notifyPopups: false });
    state!.queue({ emailNotify: "off" });
    state!.queue({ emailMuted: ["shout"] });
  });
  expect(calls).toEqual([]);
  for (let i = 0; i < 40 && !calls.length; i++) {
    await act(async () => {
      await Bun.sleep(50);
    });
  }
  expect(calls).toEqual([{ notifyPopups: false, emailNotify: "off", emailMuted: ["shout"] }]);
  expect(setMe).toHaveBeenCalledTimes(1);
});
