import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { DmFlagList, DmThreadList, DmSummary } from "../../shared/admin";
import type { Role } from "../../shared/site";
import * as real from "../lib";

type Reply = { data?: unknown; error?: Error };
const replies = new Map<string, Reply>();
const paths: string[] = [];
const titles: (string | null | undefined)[] = [];
const auth: { me: { admin?: boolean; role: Role; username: string } | null } = { me: null };

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    const reply = replies.get(path);
    return {
      data: reply?.data ?? null,
      error: reply?.error ?? null,
      loading: false,
      reload: () => {},
    };
  },
  useAuth: () => ({ me: auth.me, setMe: () => {}, refresh: () => {} }),
  useTitle: (title: string | null | undefined) => {
    titles.push(title);
  },
  api: async () => ({}),
}));

const { FlagCount, Messages, Transcript } = await import("./messages");

function render(node: React.ReactNode, path = "/admin/messages") {
  return load(renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>));
}

const person = {
  id: 1,
  username: "listener",
  image: null,
  role: "user" as Role,
  suspended: false,
  banned: false,
  dmMuted: false,
};

const thread: DmThreadList["items"][number] = {
  id: 9,
  status: "active",
  requester: "listener",
  createdAt: 1_700_000_000,
  lastAt: 1_700_000_500,
  users: [person, { ...person, id: 2, username: "other" }],
  messages: 5,
  deleted: 1,
  reports: 2,
};

const threadList: DmThreadList = {
  items: [thread],
  total: 1,
  user: null,
  limit: 20,
  page: 1,
  offset: 0,
};

const flag: DmFlagList["items"][number] = {
  id: 3,
  kind: "new-conversations",
  detail: "Started 12 conversations",
  sample: "hello there",
  createdAt: 1_700_000_000,
  resolvedAt: null,
  resolver: null,
  user: { username: "listener", role: "user", suspended: false, banned: false, dmMuted: false },
  threadsDay: 12,
};

const flagList: DmFlagList = {
  items: [flag],
  total: 1,
  open: 1,
  canRead: true,
  limit: 20,
  page: 1,
  offset: 0,
};

test("the flag count appears only when flags are open", () => {
  paths.length = 0;
  replies.set("/admin/dm/summary", { data: { openFlags: 3 } satisfies DmSummary });
  const $ = render(<FlagCount />);
  expect(paths).toContain("/admin/dm/summary");
  expect($("span").text()).toBe("3");
  expect($("span").attr("title")).toBe("Open spam flags");

  replies.set("/admin/dm/summary", { data: { openFlags: 0 } satisfies DmSummary });
  expect(render(<FlagCount />).text()).toBe("");
});

test("admins see both tabs and the conversation table", () => {
  auth.me = { username: "root", role: "admin", admin: true };
  paths.length = 0;
  titles.length = 0;
  replies.set("/admin/dm/threads", { data: threadList });
  const $ = render(<Messages />);
  expect(paths.filter((path) => path.startsWith("/admin/"))).toEqual(["/admin/dm/threads"]);
  expect(titles).toEqual(["Messages"]);
  expect(
    $(".tabs")
      .first()
      .find("button")
      .map((_, b) => $(b).text())
      .get()
  ).toEqual(["Conversations", "Spam flags"]);
  expect($(".tabs").first().find("button").first().hasClass("active")).toBe(true);
  expect($("body").text()).toContain("1 conversation");
  expect($("th").length).toBe(7);
  expect($('a[href="/admin/users/listener"]').text()).toBe("listener");
  expect($("tbody tr").text()).toContain("Active");
  expect($("tbody tr").text()).toContain("from listener");
  expect($("tbody tr").text()).toContain("5");
  expect($("tbody tr").text()).toContain("(1 deleted)");
  expect($("tbody tr .text-site-accent-dark").text()).toBe("2");
  expect($('a[href="/admin/messages/9"]').length).toBe(1);
});

test("the flags tab shows the sample, counters and moderation actions", () => {
  auth.me = { username: "root", role: "admin", admin: true };
  paths.length = 0;
  replies.set("/admin/dm/flags", { data: flagList });
  const $ = render(<Messages />, "/admin/messages?tab=flags");
  expect($(".tabs").first().find("button").last().hasClass("active")).toBe(true);
  const item = $("ul").children("li").first();
  expect(item.text()).toContain("New conversations");
  expect(item.text()).toContain("Started 12 conversations");
  expect(item.text()).toContain("12 new conversations");
  expect(item.find("blockquote").text()).toBe("hello there");
  expect(item.find("button").filter((_, b) => $(b).text() === "Resolve").length).toBe(1);
  expect(item.find('a[href^="/admin/messages?user=listener"]').text()).toBe("Their conversations");
  expect(item.find("button").filter((_, b) => $(b).text() === "Turn off messaging").length).toBe(1);
  expect(item.find("button").filter((_, b) => $(b).text() === "Suspend").length).toBe(1);
  expect($("body").text()).not.toContain("Only admins can read conversations.");
});

test("moderators are pinned to flags and told the transcript limits", () => {
  auth.me = { username: "mod", role: "moderator", admin: true };
  paths.length = 0;
  replies.set("/admin/dm/flags", { data: { ...flagList, canRead: false } });
  const $ = render(<Messages />, "/admin/messages?tab=threads");
  expect(
    $(".tabs")
      .first()
      .find("button")
      .map((_, b) => $(b).text())
      .get()
  ).toEqual(["Spam flags"]);
  expect(paths.filter((path) => path.startsWith("/admin/"))).toEqual(["/admin/dm/flags"]);
  expect($("body").text()).toContain("Only admins can read conversations.");
  expect($("ul").children("li").first().text()).toContain("listener");
  expect($("body").text()).not.toContain("Their conversations");
});

test("an empty flags list explains there is nothing open", () => {
  auth.me = { username: "mod", role: "moderator", admin: true };
  replies.set("/admin/dm/flags", { data: { ...flagList, items: [], total: 0, open: 0 } });
  const $ = render(<Messages />, "/admin/messages?tab=flags");
  expect($(".state.empty").text()).toBe("No open spam flags.");
  expect($("ul li").length).toBe(0);
});

test("a failed flags request shows the shared error state", () => {
  auth.me = { username: "mod", role: "moderator", admin: true };
  replies.set("/admin/dm/flags", { error: Object.assign(new Error("Flags down"), { status: 500 }) });
  const $ = render(<Messages />, "/admin/messages?tab=flags");
  expect($(".state.error").text()).toContain("Flags down");
  expect($("body").text()).toContain("Only admins can read conversations.");
});

test("a transcript starts with a way back while its evidence loads", () => {
  auth.me = { username: "root", role: "admin", admin: true };
  const $ = load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/admin/messages/9"]}>
        <Routes>
          <Route path="/admin/messages/:id" element={<Transcript />} />
        </Routes>
      </MemoryRouter>
    )
  );
  expect($('a[href="/admin/messages"]').text()).toContain("All conversations");
  expect($(".muted").text()).toBe("Loading…");
  expect($(".adm-dm").length).toBe(0);
});
