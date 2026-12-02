import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { StaffReport, StaffReportList } from "../../shared/admin";
import type { ApiError } from "../lib";

const state = {
  me: { admin: true, role: "admin", username: "root" } as Me,
  page: null as StaffReportList | null,
  error: null as ApiError | null,
  refreshed: 0,
};

mock.module("../lib", () => ({
  useAuth: () => ({
    me: state.me,
    setMe: () => {},
    refresh: () => {
      state.refreshed++;
    },
  }),
  useApi: (path: string | null) =>
    path?.startsWith("/admin/reports")
      ? { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "3h ago",
  date: () => "1 Jan 2024",
  dateTime: () => "1 Jan 2024, 00:00",
  num: (n: number) => String(n),
  dur: (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`,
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
  invalidateMatching: () => {},
}));

const { Reports } = await import("./reports");

const report = (overrides: Partial<StaffReport>): StaffReport => ({
  id: 1,
  type: "shout",
  targetId: 42,
  reason: "spam",
  detail: "",
  status: "open",
  outcome: "",
  note: "",
  reporter: "bob",
  resolver: null,
  createdAt: 1_700_000_000,
  resolvedAt: null,
  exists: true,
  editedSince: false,
  author: "alice",
  authorSuspended: false,
  authorBanned: false,
  authorStaff: false,
  text: "Buy followers",
  where: "alice's wall",
  link: "/user/alice",
  others: 0,
  ...overrides,
});

const page = (items: StaffReport[], overrides: Partial<StaffReportList> = {}): StaffReportList => ({
  items,
  total: items.length,
  limit: 50,
  page: 1,
  offset: 0,
  open: items.filter((r) => r.status === "open").length,
  byType: { shout: 1 },
  byReason: { spam: 1 },
  ...overrides,
});

function render(path = "/admin/reports") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Reports />
      </MemoryRouter>
    )
  );
}

test("renders open reports with their content, author and actions", () => {
  state.error = null;
  state.page = page([
    report({ id: 1, others: 2, where: "alice's wall", link: "/user/alice" }),
    report({
      id: 2,
      type: "dm",
      reason: "abuse",
      author: "carol",
      text: "private message",
      where: "Conversation",
      link: "/messages/9",
      detail: "reported twice",
    }),
  ]);
  const $ = render();
  const text = $.text();
  expect(text).toContain("Spam");
  expect(text).toContain("Wall post");
  expect(text).toContain("alice's wall");
  expect(text).toContain("Buy followers");
  expect(text).toContain("+2 more reports");
  expect(text).toContain("Written by alice");
  expect(text).toContain("Sent by carol");
  expect(text).toContain("reported by bob");
  expect(text).toContain("Reporter's note:");
  expect($("a[href='/messages/9?report=2']").text()).toContain("Open transcript");
  expect($("a[href='/user/alice']").length).toBeGreaterThan(0);
  expect($("button").filter((_, b) => $(b).text() === "Dismiss").length).toBe(2);
  expect($("button").filter((_, b) => $(b).text() === "Remove content").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Remove message").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Remove and turn off messaging").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Remove and suspend author").length).toBe(2);
  expect($("input[aria-label='Select all on this page']").length).toBe(1);
});

test("status filters expose a named group and the selected state", () => {
  state.error = null;
  state.page = page([]);
  for (const status of ["open", "closed", "all"]) {
    const $ = render(status === "open" ? "/admin/reports" : `/admin/reports?status=${status}`);
    const group = $("[role='group'][aria-label='Status']");
    const buttons = group.find("button");
    expect(group.length).toBe(1);
    expect(buttons.length).toBe(3);
    expect(buttons.filter("[aria-pressed='true']").length).toBe(1);
    expect(buttons.filter("[aria-pressed='false']").length).toBe(2);
    expect(buttons.filter("[aria-pressed='true']").text()).toBe(
      status === "open" ? "Open (0)" : status === "closed" ? "Resolved" : "All"
    );
    expect(buttons.filter(".active").attr("aria-pressed")).toBe("true");
  }
});

test("hides impossible decisions and marks stale content", () => {
  state.error = null;
  state.page = page([
    report({
      id: 3,
      exists: false,
      removed: true,
      editedSince: true,
      authorBanned: true,
      others: 3,
    }),
  ]);
  const $ = render();
  expect($.text()).toContain("no longer exists");
  expect($.text()).toContain("edited since it was reported");
  expect($.text()).toContain("removed from the conversation");
  expect($.text()).toContain("(banned)");
  expect($.text()).toContain("+3 more reports");
  expect($("button").filter((_, b) => $(b).text() === "Remove content").length).toBe(0);
  expect($("button").filter((_, b) => $(b).text() === "Remove and suspend author").length).toBe(0);
  expect($("button").filter((_, b) => $(b).text() === "Remove and turn off messaging").length).toBe(0);
});

test("automatic listening reports show evidence instead of a reporter", () => {
  state.error = null;
  state.page = page([
    report({
      id: 4,
      type: "shout",
      reason: "listening",
      reporter: null,
      detail: "2 impossible plays",
    }),
  ]);
  const $ = render();
  expect($.text()).toContain("Impossible listening");
  expect($.text()).toContain("flagged automatically");
  expect($.text()).toContain("2 impossible plays");
  expect($("button").filter((_, b) => $(b).text() === "Inspect listening evidence").length).toBe(1);
  expect($.text()).not.toContain("reported by");
});

test("resolved reports show the resolver, outcome and note", () => {
  state.error = null;
  state.page = page([
    report({
      id: 5,
      status: "closed",
      outcome: "content removed",
      resolver: "mod",
      resolvedAt: 1_700_000_500,
      note: "handled",
      reporter: "bob",
    }),
  ]);
  const $ = render("/admin/reports?status=closed");
  expect($.text()).toContain("Resolved 3h ago by mod: content removed");
  expect($.text()).toContain("handled");
  expect($("button").filter((_, b) => $(b).text() === "Dismiss").length).toBe(0);
  expect($("input[type='checkbox']").length).toBe(0);
});

test("empty reports explain the current tab", () => {
  state.page = page([]);
  const open = render();
  expect(open(".state.empty").text()).toContain("Nothing waiting");
  const closed = render("/admin/reports?status=closed");
  expect(closed(".state.empty").text()).toBe("No reports match.");
});

test("report errors reach the error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("Reports unavailable"), { status: 500 });
  const $ = render();
  expect($(".state.error").text()).toContain("Reports unavailable");
});
