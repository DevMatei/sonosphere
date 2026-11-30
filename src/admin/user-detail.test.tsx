import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { StaffUserPage } from "../../shared/admin";
import type { LabelDirectory } from "../../shared/user-labels";
import type { ApiError } from "../lib";

const state = {
  me: { admin: true, role: "admin", username: "root" } as Me,
  page: null as StaffUserPage | null,
  error: null as ApiError | null,
  labels: {
    labels: [{ id: 1, text: "Pioneer", icon: "star", color: "#ff0000" }],
    users: { alice: [1] },
  } as LabelDirectory,
};

mock.module("../lib", () => ({
  useAuth: () => ({ me: state.me, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) => {
    if (path === "/admin/users/alice")
      return { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} };
    if (path === "/admin/user-labels")
      return { data: state.labels, error: null, loading: false, reload: () => {}, setData: () => {} };
    return { data: null, error: null, loading: false, reload: () => {}, setData: () => {} };
  },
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

const { UserDetail } = await import("./user-detail");

const base: StaffUserPage = {
  user: {
    id: 5,
    username: "alice",
    realname: "Alice A.",
    email: "alice@example.com",
    country: "FR",
    about: "",
    image: null,
    registeredAt: 1_700_000_000,
    role: "user",
    suspended: false,
    banned: false,
    bannedAt: null,
    banReason: "",
    hideRecent: false,
    configAdmin: false,
    self: false,
    emailVerifiedAt: 1_700_000_100,
    placeholder: false,
    unconfirmed: false,
  },
  counts: {
    scrobbles: 12345,
    loved: 8,
    shouts: 3,
    journals: 2,
    wikiEdits: 1,
    playlists: 4,
    tags: 5,
    followers: 6,
    following: 7,
    blockedBy: 1,
    sessions: 2,
    apiSessions: 3,
  },
  lastLogin: 1_700_100_000,
  seen: { country: "FR", region: "Ile-de-France", at: 1_700_200_000 },
  ips: [{ masked: "192.0.2.1", firstAt: 1_700_000_000, lastAt: 1_700_200_000, banned: true, shared: ["bob"] }],
  lastScrobble: 1_700_300_000,
  reportsAgainst: [
    {
      id: 30,
      type: "shout",
      reason: "spam",
      status: "open",
      outcome: "",
      createdAt: 1_700_000_000,
      reporter: "bob",
      resolver: null,
      where: "alice's wall",
      author: "alice",
    },
    {
      id: 31,
      type: "shout",
      reason: "abuse",
      status: "closed",
      outcome: "author suspended",
      createdAt: 1_700_000_000,
      reporter: "bob",
      resolver: "mod",
      where: "alice's wall",
      author: "alice",
    },
  ],
  reportsBy: [
    {
      id: 32,
      type: "shout",
      reason: "spam",
      status: "closed",
      outcome: "dismissed",
      createdAt: 1_700_000_000,
      reporter: "alice",
      resolver: null,
      where: "bob's wall",
      author: "bob",
    },
  ],
  recentShouts: [
    { id: 40, body: "Hello wall", createdAt: 1_700_000_000, where: { label: "alice's wall", link: "/user/alice" } },
  ],
  history: [
    {
      id: 50,
      actor: "root",
      action: "user.suspend",
      targetType: "user",
      targetId: 5,
      label: "alice",
      subject: "alice",
      note: "",
      data: {},
      createdAt: 1_700_000_000,
    },
  ],
  dm: {
    muted: false,
    policy: "everyone",
    threads: 6,
    startedDay: 1,
    startedWeek: 2,
    sent: 9,
    sentWeek: 4,
    openFlags: 1,
    openReports: 2,
  },
  trust: {
    staff: false,
    probation: false,
    held: false,
    score: 4,
    needed: 10,
    eligibleAt: 1_600_000_000,
    checkedAt: null,
    clearedAt: null,
    clearedBy: null,
    points: [
      { label: "Account age", points: 4 },
      { label: "Spam reports", points: -2 },
    ],
  },
  notes: [
    { id: 60, body: "Watch this account", createdAt: 1_700_000_000, author: "root" },
    { id: 61, body: "Legacy note", createdAt: 1_700_000_000, author: null },
  ],
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/admin/users/alice"]}>
        <Routes>
          <Route path="/admin/users/:name" element={<UserDetail />} />
        </Routes>
      </MemoryRouter>
    )
  );
}

test("renders account facts, counts, moderation history and notes", () => {
  state.page = base;
  state.error = null;
  state.me = { admin: true, role: "admin", username: "root" } as Me;
  const $ = render();
  const text = $.text();
  expect($("h2").text()).toContain("alice");
  expect(text).toContain("Alice A. · FR");
  expect(text).toContain("alice@example.com");
  expect(text).toContain("12,345");
  expect(text).toContain("last 5m ago");
  expect(text).toContain("Reports against");
  expect(text).toContain("2 in total");
  expect(text).toContain("2 web, 3 app");
  expect(text).toContain("6 followers, 7 following, blocked by 1");
  expect(text).toContain("8 loved, 4 playlists, 5 tags");
  expect(text).toContain("Ile-de-France, France · 5m ago");
  expect($("a[href='/admin/users/bob']").length).toBeGreaterThan(0);
  expect(text).toContain("192.0.2.1");
  expect(text).toContain("Watch this account");
  expect(text).toContain("root");
  expect(text).toContain("Legacy note");
  expect(text).toContain("deleted staff");
  expect(text).toContain("Hello wall");
  expect(text).toContain("Pioneer");
  expect(text).toContain("Suspended");
  expect(text).toContain("Account age");
  expect(text).toContain("+4");
  expect(text).toContain("-2");
  expect(text).toContain("4 of 10");
  expect(text).toContain("Joined before probation started.");
});

test("admins get account actions while staff targets stay protected", () => {
  state.page = base;
  state.error = null;
  const $ = render();
  expect($("a[href='/user/alice']").text()).toContain("View profile");
  expect($("button").filter((_, b) => $(b).text() === "Suspend from posting").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Ban account").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Revoke sessions").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Delete account").length).toBe(1);
  expect($("[role='group'][aria-label='Role'] button").length).toBe(3);
  expect($("[role='group'][aria-label='Role'] button[aria-pressed='true']").text()).toBe("User");
  expect($("button").filter((_, b) => $(b).text() === "Put on probation").length).toBe(1);

  state.page = {
    ...base,
    user: { ...base.user, role: "moderator" },
    trust: { ...base.trust, staff: true },
  };
  const staff = render();
  expect(staff.text()).toContain("Staff can't be suspended, banned or deleted.");
  expect(staff.text()).toContain("Staff are never on probation.");
  expect(
    staff("button")
      .filter((_, b) => staff(b).text() === "Suspend from posting")
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    staff("button")
      .filter((_, b) => staff(b).text() === "Ban account")
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    staff("button")
      .filter((_, b) => staff(b).text() === "Delete account")
      .attr("aria-disabled")
  ).toBe("true");
  expect(staff("button").filter((_, b) => staff(b).text() === "Put on probation").length).toBe(0);
});

test("banned and self accounts suppress unsafe actions", () => {
  state.page = {
    ...base,
    user: { ...base.user, banned: true, bannedAt: 1_700_000_000, banReason: "spam" },
    dm: { ...base.dm, muted: true },
  };
  const banned = render();
  expect(banned.text()).toContain("Banned 5m ago: spam.");
  expect(banned("a[href='/user/alice']").filter((_, a) => banned(a).text().includes("View profile")).length).toBe(0);
  expect(banned("button").filter((_, b) => banned(b).text() === "Suspend from posting").length).toBe(0);
  expect(banned("button").filter((_, b) => banned(b).text() === "Ban account").length).toBe(0);
  expect(banned("button").filter((_, b) => banned(b).text() === "Lift ban").length).toBe(1);
  expect(banned("button").filter((_, b) => banned(b).text() === "Allow messaging again").length).toBe(1);
  expect(banned("[role='group'][aria-label='Role']").length).toBe(0);

  state.page = { ...base, user: { ...base.user, self: true } };
  const self = render();
  expect(self.text()).toContain("This is your account.");
  expect(self("[role='group'][aria-label='Role']").length).toBe(0);
  expect(
    self("button")
      .filter((_, b) => self(b).text() === "Delete account")
      .attr("aria-disabled")
  ).toBe("true");
  expect(self("button").filter((_, b) => self(b).text() === "Suspend from posting").length).toBe(0);
});

test("user detail errors render the shared error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("Account unavailable"), { status: 404 });
  const $ = render();
  expect($(".state.error").text()).toContain("Account unavailable");
  expect($(".state.error strong").text()).toBe("Nothing here.");
  expect($.text()).toContain("All users");
});
