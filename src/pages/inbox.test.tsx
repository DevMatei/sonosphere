import { expect, test } from "bun:test";
import type { Notification, Notifications } from "../../shared/notifications";
import { installBrowserStubs, renderPage, resetTitles, setApi, setApiError, setAuth, titles } from "./test-utils";

installBrowserStubs();
const { Inbox } = await import("./inbox");

const actor = { username: "alice", image: "alice.jpg" };
const notification = (id: number, read: boolean, type: string): Notification => ({
  id,
  type,
  data: {},
  read,
  createdAt: 1_700_000_000,
  actor,
});
const page = (items: Notification[]): Notifications => ({ items, total: items.length, limit: 50, page: 1, offset: 0 });

test("renders notifications with unread state and actor links", () => {
  resetTitles();
  setAuth({ username: "owner" });
  setApi(() => page([notification(1, false, "follow"), notification(2, true, "follow")]));
  const $ = renderPage(<Inbox />);
  expect(titles).toEqual(["messages.inbox"]);
  expect($("h1.page-title").text()).toBe("messages.inbox");
  expect($("ul.feed > li").length).toBe(2);
  expect($("ul.feed > li").first().hasClass("unread")).toBe(true);
  expect($("ul.feed > li").last().hasClass("unread")).toBe(false);
  expect($("ul.feed a.avatar").first().attr("href")).toBe("/user/alice");
  expect($("ul.feed [data-tx='messages.notifyFollow']").length).toBe(2);
  expect($("ul.feed .grow").length).toBe(2);
});

test("uses a plain avatar when a notification has no actor username", () => {
  setAuth({ username: "owner" });
  setApi(() => page([{ ...notification(1, true, "follow"), actor: { username: null, image: null } }]));
  const $ = renderPage(<Inbox />);
  expect($("ul.feed a.avatar").length).toBe(0);
  expect($("ul.feed span.avatar").length).toBe(1);
  expect($("ul.feed").text()).toContain("messages.notifyFollow");
});

test("shows the empty inbox message when there are no notifications", () => {
  setAuth({ username: "owner" });
  setApi(() => page([]));
  const $ = renderPage(<Inbox />);
  expect($(".state.empty").text()).toBe("messages.inboxEmpty");
  expect($("ul.feed").length).toBe(0);
});

test("shows the API error instead of an inbox", () => {
  setAuth({ username: "owner" });
  setApiError({ status: 500, message: "offline" });
  const $ = renderPage(<Inbox />);
  expect($(".state.error").text()).toContain("common.somethingWrong");
  expect($(".state.error").text()).toContain("offline");
});

test("requests the selected filter and links to the first page of other filters", () => {
  setAuth({ username: "owner" });
  setApi((path) => {
    expect(path).toBe("/notifications?page=2&filter=messages");
    return page([]);
  });
  const $ = renderPage(<Inbox />, { route: "/inbox?filter=messages&page=2", path: "/inbox" });
  expect($("nav [aria-current='page']").text()).toBe("messages.title");
  expect($("nav a[href='/inbox?filter=activity']").text()).toBe("messages.inboxActivity");
  expect($(".state.empty").text()).toBe("messages.inboxEmptyMessages");
});
