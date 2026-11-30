import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { StaffUserList } from "../../shared/admin";
import type { ApiError } from "../lib";

const state = {
  me: { admin: true, role: "admin", username: "root" } as Me,
  page: null as StaffUserList | null,
  error: null as ApiError | null,
};

mock.module("../lib", () => ({
  useAuth: () => ({ me: state.me, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) =>
    path?.startsWith("/admin/users")
      ? { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "5m ago",
  date: () => "1 Jan 2024",
  dateTime: () => "1 Jan 2024, 00:00",
  num: (n: number) => n.toLocaleString("en"),
  qs: (o: Record<string, string | number | boolean | null | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : "";
  },
  imageUrl: () => "",
  periods: () => [],
  userUrl: (name: string) => `/user/${encodeURIComponent(name)}`,
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { Users } = await import("./users");

const list: StaffUserList = {
  items: [
    {
      id: 1,
      username: "alice",
      realname: "Alice A.",
      image: null,
      email: "alice@example.com",
      registeredAt: 1_700_000_000,
      role: "admin",
      suspended: false,
      banned: false,
      unconfirmed: false,
      probation: false,
      scrobbles: 12345,
      openReports: 2,
      lastLogin: 1_700_100_000,
      links: ["spotify", "discord", "lastfm"],
    },
    {
      id: 2,
      username: "bob",
      realname: "",
      image: null,
      registeredAt: 1_700_000_000,
      role: "user",
      suspended: true,
      banned: false,
      unconfirmed: true,
      probation: true,
      scrobbles: 0,
      openReports: 0,
      lastLogin: null,
      links: [],
    },
  ],
  total: 2,
  limit: 50,
  page: 1,
  offset: 0,
};

function render(path = "/admin/users") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Users />
      </MemoryRouter>
    )
  );
}

test("lists accounts with statuses, counts and linked identities", () => {
  state.page = list;
  state.error = null;
  const $ = render();
  expect($("tbody tr").length).toBe(2);
  expect($("a[href='/admin/users/alice']").text()).toBe("alice");
  expect($.text()).toContain("Alice A.");
  expect($.text()).toContain("alice@example.com");
  expect($.text()).toContain("Admin");
  expect($.text()).toContain("Suspended");
  expect($.text()).toContain("Unconfirmed");
  expect($.text()).toContain("Probation");
  expect($.text()).toContain("12,345");
  expect($("tbody tr").first().text()).toContain("2");
  expect($("[title='Spotify linked']").length).toBe(1);
  expect($("[title='Imported from Last.fm']").length).toBe(1);
  expect($.text()).toContain("5m ago");
  expect($.text()).toContain("–");
  expect($.text()).toContain("2 accounts");
});

test("search, filter and sort state come from the query string", () => {
  state.page = { ...list, total: 1 };
  const $ = render("/admin/users?q=ali&filter=admins&sort=username&dir=asc");
  expect($("input[aria-label='Search users']").val()).toBe("ali");
  expect($("input[aria-label='Search users']").attr("placeholder")).toBe("Username, name or email");
  expect($.text()).toContain("1 account matching “ali”");
  const usernameHead = $("th").filter((_, th) => $(th).text() === "Account");
  expect(usernameHead.attr("aria-sort")).toBe("ascending");
  const joinedHead = $("th").filter((_, th) => $(th).text() === "Joined");
  expect(joinedHead.attr("aria-sort")).toBe("none");

  state.me = { admin: true, role: "moderator", username: "mod" } as Me;
  const moderator = render();
  expect(moderator("input[aria-label='Search users']").attr("placeholder")).toBe("Username or name");
});

test("an empty search shows the friendly empty state", () => {
  state.page = { ...list, items: [], total: 0 };
  state.error = null;
  const $ = render("/admin/users?q=nobody");
  expect($(".state.empty").text()).toBe("No accounts match.");
  expect($.text()).toContain("0 accounts matching “nobody”");
});

test("account list errors render the shared error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("User list unavailable"), { status: 502 });
  const $ = render();
  expect($(".state.error").text()).toContain("User list unavailable");
});
