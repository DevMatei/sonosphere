import "../test-i18n";
import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as lib from "../lib";
import type { Notification } from "../../shared/notifications";

mock.module("../lib", () => ({
  ...lib,
  useApi: () => ({ data: null, error: null, loading: false, reload: () => {}, setData: () => {} }),
}));

const { NoticeText } = await import("./notice");

const actor = {
  username: "alice",
  image: null,
  cosmetics: [],
  usernameFont: "default" as const,
};

const notice = (overrides: Partial<Notification> = {}): Notification => ({
  id: 1,
  type: "comment",
  data: { owner: "bob", journalId: 7, title: "A post", body: "Nice one" },
  read: false,
  createdAt: 1700000000,
  actor,
  ...overrides,
});

function render(n: Notification, me = "viewer") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <NoticeText n={n} me={me} />
      </MemoryRouter>
    )
  );
}

test("renders a journal comment with actor, title and quoted body", () => {
  const $ = render(notice());
  expect($("a").first().attr("href")).toBe("/user/alice");
  expect($("a").first().text()).toBe("alice");
  expect($.text()).toContain("commented on");
  expect($("a[href='/user/bob/journal/7']").text()).toBe("A post");
  expect($(".muted").text()).toBe("“Nice one”");
});

test("marks comment replies and falls back to the journal owner username", () => {
  const $ = render(
    notice({ data: { reply: true, journalUsername: "dana", journalId: 9, title: "Thread", body: "Thanks" } })
  );
  expect($.text()).toContain("replied to your comment on");
  expect($("a[href='/user/dana/journal/9']").text()).toBe("Thread");
  expect($(".muted").text()).toBe("“Thanks”");
});

test("renders follow notices without a quote", () => {
  const $ = render(notice({ type: "follow", data: { body: "ignored" } }));
  expect($.text()).toBe("alice started following you.");
  expect($(".muted").length).toBe(0);
});

test("event notices show the previous and new venue, while cancellations have no dead link", () => {
  const event = { eventId: 3, title: "The gig" };
  const $ = render(
    notice({
      type: "eventChange",
      data: {
        ...event,
        location: [
          { venue: "Old room", city: "Berlin", country: "" },
          { venue: "New room", city: "Berlin", country: "" },
        ],
      },
    })
  );
  expect($("a[href='/event/3']").text()).toBe("The gig");
  expect($.text()).toContain("Location: Old room, Berlin to New room, Berlin.");

  const cancelled = render(notice({ type: "eventChange", data: { ...event, cancelled: true } }));
  expect(cancelled.text()).toBe("The gig was cancelled.");
  expect(cancelled("a").length).toBe(0);
});

test("a catalogue reply links to the page it was posted on", () => {
  const $ = render(
    notice({ type: "shout", data: { link: "/event/3", shoutId: 42, title: "The gig", body: "See you there" } })
  );
  expect($.text()).toContain("replied to your post on");
  expect($("a[href='/event/3#shout-42']").text()).toBe("The gig");
  expect($(".muted").text()).toBe("“See you there”");
});

test("wall replies name a wall and link to it", () => {
  const $ = render(notice({ type: "shout", data: { reply: true, owner: "bob", body: "Hello" } }));
  expect($.text()).toContain("replied to your post on");
  expect($("a[href='/user/bob/wall']").text()).toBe("a wall");
  expect($(".muted").text()).toBe("“Hello”");
});

test("wall notices fall back to the supplied wall username", () => {
  const $ = render(notice({ type: "shout", data: { wallUsername: "carol" } }));
  expect($.text()).toContain("wrote on");
  expect($("a[href='/user/carol/wall']").text()).toBe("your wall");
  expect($(".muted").length).toBe(0);
});

test("non-string payload fields are ignored and missing actors read as someone", () => {
  const $ = render(
    notice({
      type: "shout",
      data: { body: 42, link: null, title: { text: "no" } },
      actor: { ...actor, username: null },
    })
  );
  expect($("a").first().attr("href")).toBe("/user/viewer/wall");
  expect($("span.strong").text()).toBe("Someone");
  expect($("a[href='/user/viewer/wall']").text()).toBe("your wall");
  expect($(".muted").length).toBe(0);
  expect($.text()).not.toContain("42");
});

afterAll(() => mock.restore());
