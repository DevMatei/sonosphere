import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import { AuthContext } from "../../lib";
import { setupDom, teardownDom } from "../../ui/test-dom";
import type { Me } from "../../../shared/auth";
import type { DmThreadPage } from "../../../shared/dm";

let payload: DmThreadPage | null = null;
let error: Error | null = null;
const api = mock(async (_path: string) => ({}));

const actual = await import("../../lib");
mock.module("../../lib", () => ({
  ...actual,
  api,
  useApi: <T,>(path: string | null) => ({
    data: (path?.startsWith("/dm/thread/") ? payload : null) as T | null,
    error: path?.startsWith("/dm/thread/") ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));

const { Conversation } = await import("./conversation");

const now = Math.floor(Date.now() / 1000);
const bob = { id: 2, username: "bob", realname: "Bob", image: null };

const page = (overrides: Partial<DmThreadPage> = {}, thread: Partial<DmThreadPage["thread"]> = {}): DmThreadPage => ({
  thread: {
    id: 1,
    user: bob,
    status: "active",
    incoming: false,
    last: null,
    at: now,
    unread: 0,
    muted: false,
    seen: 0,
    left: null,
    ...thread,
  },
  messages: [
    { id: 1, from: 2, body: "hello there", at: now - 1800, deleted: false, reactions: [] },
    { id: 2, from: 1, body: "hi bob", at: now - 900, deleted: false, reactions: [] },
  ],
  more: false,
  can: true,
  why: "",
  blocked: false,
  max: 2000,
  unsendFor: 300,
  ...overrides,
});

const me = { id: 1, username: "alice", dm: { unread: 0, requests: 0 } } as Me;

function render(): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/messages/1"]}>
          <Conversation id={1} back="/messages" />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  payload = null;
  error = null;
  api.mockReset();
});

test("renders both sides of an active conversation and the composer", () => {
  payload = page({}, { seen: 2 });
  const $ = render();
  expect($("header.dm-head").text()).toContain("bob");
  expect($(".dm-msgs .mine").length).toBe(1);
  expect($(".dm-msgs .theirs").length).toBe(1);
  expect($(".dm-msgs").text()).toContain("hello there");
  expect($(".dm-msgs").text()).toContain("hi bob");
  expect($(".dm-meta").text()).toContain(t("messages.seen"));
  expect($(".dm-composer textarea").attr("placeholder")).toBe(t("messages.messageTo", { name: "bob" }));
  expect($(".dm-start").text()).toContain(t("messages.startWith", { name: "bob" }));
});

test("offers accept and decline actions for an incoming request", () => {
  payload = page({}, { incoming: true, status: "request" });
  const $ = render();
  const labels = $(".dm-request button")
    .map((_, el) => $(el).text())
    .get();
  expect(labels).toEqual([t("messages.accept"), t("messages.decline"), t("messages.block")]);
  expect($(".dm-composer").length).toBe(0);
});

test("keeps an incoming request visible so the user can retry failed block and decline steps", async () => {
  payload = page({}, { incoming: true, status: "request" });
  api.mockRejectedValueOnce(new Error("block failed"));
  api.mockResolvedValueOnce({ blocked: true });
  api.mockRejectedValueOnce(new Error("decline failed"));
  api.mockResolvedValueOnce({ ok: true, counts: { unread: 0, requests: 0 } });
  const { document } = setupDom();
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () =>
      root.render(
        <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
          <MemoryRouter initialEntries={["/messages/1"]}>
            <Conversation id={1} back="/messages" />
          </MemoryRouter>
        </AuthContext.Provider>
      )
    );
    const block = [...document.querySelectorAll(".dm-request button")].find(
      (button) => button.textContent === t("messages.block")
    )!;
    await act(async () => block.dispatchEvent(new Event("click", { bubbles: true })));
    expect(api.mock.calls.map(([path]) => path)).toEqual(["/block"]);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(t("messages.blockFailed", { name: "bob" }));
    await act(async () => block.dispatchEvent(new Event("click", { bubbles: true })));
    expect(api.mock.calls.map(([path]) => path)).toEqual(["/block", "/block", "/dm/thread/1/decline"]);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      t("messages.blockedDeclineFailed", { name: "bob" })
    );
    const decline = [...document.querySelectorAll(".dm-request button")].find(
      (button) => button.textContent === t("messages.decline")
    )!;
    await act(async () => decline.dispatchEvent(new Event("click", { bubbles: true })));
    expect(api.mock.calls.map(([path]) => path)).toEqual([
      "/block",
      "/block",
      "/dm/thread/1/decline",
      "/dm/thread/1/decline",
    ]);
  } finally {
    await act(async () => root.unmount());
    teardownDom();
  }
});

test("shows the unblock footer and hides the composer while blocked", () => {
  payload = page({ blocked: true }, { status: "request" });
  const $ = render();
  expect($(".dm-closed").text()).toContain(t("messages.blockedLine", { name: "bob" }));
  expect($("button").filter((_, el) => $(el).text() === t("messages.unblock")).length).toBe(1);
  expect($(".dm-composer").length).toBe(0);
});

test("explains why messaging is closed", () => {
  payload = page({ can: false, why: "This user does not accept messages." });
  const $ = render();
  expect($(".dm-closed").text()).toBe("This user does not accept messages.");
  expect($(".dm-composer").length).toBe(0);
});

test("shows the request allowance and an exhausted request", () => {
  payload = page({}, { status: "request", left: 2 });
  const allowed = render();
  expect(allowed(".dm-closed.small").text()).toContain(t("messages.requestLeft", { name: "bob", count: 2 }));
  expect(allowed(".dm-composer").length).toBe(1);

  payload = page({}, { status: "request", left: 0 });
  const exhausted = render();
  expect(exhausted(".dm-closed").text()).toContain(t("messages.requestSent", { name: "bob" }));
  expect(exhausted(".dm-composer").length).toBe(0);
});

test("renders deleted messages as tombstones", () => {
  payload = page({
    messages: [{ id: 3, from: 2, body: "", at: now, deleted: true, reactions: [] }],
  });
  const $ = render();
  expect($(".dm-bubble.gone").text()).toBe(t("messages.messageDeleted"));
});

test("surfaces a failed thread request with a way back", () => {
  error = Object.assign(new Error("thread unavailable"), { status: 404 });
  const $ = render();
  expect($(".dm-blank").text()).toContain("thread unavailable");
  expect($(".dm-blank a[href='/messages']").text()).toBe(t("messages.backToMessages"));
});
