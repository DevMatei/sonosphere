import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { DmGroup, DmThread } from "../../shared/dm";
import type { ListReply } from "../dm";

let data = new Map<string, unknown>();
let errors = new Map<string, Error>();
const requested: string[] = [];
const titles: string[] = [];

const actual = await import("../lib");
mock.module("../lib", () => ({
  ...actual,
  useTitle: (title: string | null | undefined) => {
    if (title) titles.push(title);
  },
  useApi: <T,>(path: string | null) => {
    if (path) requested.push(path);
    return {
      data: (path ? data.get(path) : null) as T | null,
      error: (path ? errors.get(path) : null) ?? null,
      loading: false,
      reload: () => {},
      setData: () => {},
    };
  },
}));

const { MessagesPage } = await import("./messages");

const now = Math.floor(Date.now() / 1000);

const bob = { id: 2, username: "bob", realname: "Bob", image: null };

const thread: DmThread = {
  id: 1,
  user: bob,
  status: "active",
  incoming: false,
  last: { id: 9, from: 1, body: "see you there", at: now - 60, deleted: false, reactions: [] },
  at: now - 60,
  unread: 2,
  muted: false,
  seen: 0,
  left: null,
};

const group: DmGroup = {
  id: 3,
  title: "Listening club",
  owner: 1,
  members: [bob],
  last: { id: 12, from: 2, body: "new pick", at: now - 120, deleted: false, reactions: [], name: "bob", event: null },
  at: now - 120,
  unread: 0,
  muted: false,
};

const inbox: ListReply = {
  items: [thread],
  groups: [group],
  counts: { unread: 2, requests: 1 },
  policy: "everyone",
  more: false,
};

const me = { id: 1, username: "alice", dm: { unread: 2, requests: 1 } } as Me;

function render(view: "inbox" | "requests" = "inbox"): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/messages"]}>
          <MessagesPage view={view} />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  data = new Map();
  errors = new Map();
  requested.length = 0;
  titles.length = 0;
});

test("lists direct threads and groups with previews and unread counts", () => {
  data.set("/dm", inbox);
  const $ = render();
  expect($("h1").text()).toBe(t("messages.title"));
  expect($(`[aria-label='${t("messages.unread", { count: 2 })}']`).text()).toBe("2");
  const rows = $(".dm-threads .dm-thread");
  expect(rows.length).toBe(2);
  expect(rows.first().text()).toContain("bob");
  expect(rows.first().text()).toContain(t("messages.previewMine", { body: "see you there" }));
  expect(rows.last().text()).toContain("Listening club");
  expect(rows.last().text()).toContain(t("messages.preview", { name: "bob", body: "new pick" }));
  expect($("a[href='/messages/1']").length).toBe(1);
  expect($("a[href='/messages/g/3']").length).toBe(1);
});

test("shows the unread total in the page title", () => {
  data.set("/dm", inbox);
  render();
  expect(titles).toContain(t("messages.titleUnread", { count: 2 }));
});

test("loads the requests box and explains when it is empty", () => {
  data.set("/dm?box=requests", { ...inbox, items: [], groups: [], more: false });
  const $ = render("requests");
  expect(requested).toContain("/dm?box=requests");
  expect($(".dm-hint").text()).toBe(t("messages.requestsHint"));
  expect($(".dm-none").text()).toBe(t("messages.noRequests"));
  expect($("nav.tabs a.active").text()).toContain(t("messages.requests"));
});

test("offers older conversations when the list is paged", () => {
  data.set("/dm", { ...inbox, more: true });
  const $ = render();
  expect($(".dm-older").text()).toBe(t("messages.showOlderConversations"));
});

test("shows a list error instead of the conversation rows", () => {
  errors.set("/dm", new Error("messages unavailable"));
  const $ = render();
  expect($(".form-error").text()).toBe("messages unavailable");
  expect($(".dm-threads").length).toBe(0);
});

test("shows the blank pane for a new visitor with no conversation open", () => {
  data.set("/dm", { ...inbox, items: [], groups: [] });
  const $ = render();
  expect($(".dm-none").text()).toBe(t("messages.noConversations"));
  expect($(".dm-blank").text()).toBe(t("messages.chooseConversation"));
});
