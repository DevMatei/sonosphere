import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { AuditRow } from "../../shared/admin";
import type { AuditList as AuditPage } from "../../shared/admin-content";
import type { ApiError } from "../lib";

const state = {
  me: { admin: true, role: "admin", username: "root" } as Me,
  page: null as AuditPage | null,
  error: null as ApiError | null,
};

mock.module("../lib", () => ({
  useAuth: () => ({ me: state.me, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) =>
    path?.startsWith("/admin/audit")
      ? { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "2h ago",
  date: () => "1 Jan 2024",
  dateTime: () => "1 Jan 2024, 00:00",
  num: (n: number) => String(n),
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

const { Audit, AuditList } = await import("./audit");

const row = (overrides: Partial<AuditRow>): AuditRow => ({
  id: 1,
  actor: "root",
  action: "catalogue.rename",
  targetType: "album",
  targetId: 10,
  label: "Album X",
  subject: null,
  note: "",
  data: {},
  createdAt: 1_700_000_000,
  ...overrides,
});

function render(node: ReactNode, path = "/admin/audit") {
  return load(renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>));
}

test("renders each audit detail variant", () => {
  const items = [
    row({ id: 1, action: "user.role", targetType: "user", label: "alice", data: { from: "user", to: "moderator" } }),
    row({ id: 2, action: "report.dismiss", targetType: "shout", data: { report: 7, reason: "spam", closed: 2 } }),
    row({ id: 3, action: "catalogue.merge", data: { merged: 2, moved: 5 } }),
    row({ id: 4, action: "user.sessions", data: { revoked: 3 } }),
    row({ id: 5, action: "user.delete", data: { scrobbles: 1, shouts: 2 } }),
    row({ id: 6, action: "dm.resolve", data: { kind: "copy-paste", detail: "too fast" } }),
    row({ id: 7, action: "cosmetics.grant", data: { cosmeticId: "ears.cat" } }),
    row({ id: 8, action: "note.add", data: { text: "x".repeat(130) } }),
    row({ id: 9, action: "settings.update", data: { maxShoutLength: { from: 280, to: 500 } } }),
    row({ id: 10, action: "catalogue.edit", data: { fields: { releaseDate: { from: null, to: "2024-01-01" } } } }),
    row({ id: 11, action: "catalogue.edit", data: { fields: {}, reverts: 3 }, createdAt: 1_700_100_000 }),
  ];
  const $ = render(<AuditList items={items} empty="Nothing" />);
  const text = $.text();
  expect(text).toContain("User");
  expect(text).toContain("Moderator");
  expect(text).toContain("report #7 (Spam), closed 2");
  expect(text).toContain("2 merged, 5 moved");
  expect(text).toContain("3 sessions");
  expect(text).toContain("1 scrobble, 2 shouts");
  expect(text).toContain("Copy-paste: too fast");
  expect(text).toContain("Cat Ears");
  expect(text).toContain("“");
  expect(text).toContain("…");
  expect(text).toContain("maxShoutLength");
  expect(text).toContain("release date");
  expect(text).toContain("Undo: ");
  expect($("li").first().text()).toContain("root · 2h ago");
  expect($("li").first().find("[title='1 Jan 2024, 00:00']").length).toBe(1);
});

test("groups adjacent identical entries and hides children until opened", () => {
  const items = [
    row({ id: 1, action: "cosmetics.grant", targetType: "user", label: "alice", note: "same" }),
    row({
      id: 2,
      action: "cosmetics.grant",
      targetType: "user",
      label: "alice",
      note: "same",
      createdAt: 1_700_000_060,
    }),
    row({ id: 3, action: "user.ban", targetType: "user", label: "bob" }),
  ];
  const $ = render(<AuditList items={items} empty="Nothing" />);
  expect($("ul > li").length).toBe(2);
  expect($.text()).toContain("2 entries");
  expect($("button[aria-expanded='false']").length).toBe(1);
  expect($("ul ul").length).toBe(0);
});

test("audit list shows the empty state", () => {
  const $ = render(<AuditList items={[]} empty="No entries match." />);
  expect($(".state.empty").text()).toBe("No entries match.");
});

test("audit page lists rows with filters and an undo action for admins", () => {
  state.page = {
    items: [
      row({
        id: 1,
        action: "catalogue.rename",
        label: "Album X",
        note: "cleanup",
        targetType: "album",
        targetId: 10,
      }),
    ],
    actors: ["root", "mod"],
    actions: ["catalogue.rename", "user.role"],
    total: 1,
    limit: 50,
    page: 1,
    offset: 0,
  };
  state.error = null;
  const $ = render(<Audit />);
  expect($.text()).toContain("1 entry");
  expect($.text()).toContain("1 Jan 2024, 00:00");
  expect($.text()).toContain("Renamed");
  expect($.text()).toContain("Album X");
  expect($.text()).toContain("cleanup");
  expect($("button").filter((_, b) => $(b).text() === "Undo").length).toBe(1);
  expect($("form input[aria-label='Search']").length).toBe(1);
});

test("automatic entries toggle only appears when no actor is filtered", () => {
  state.page = {
    items: [],
    actors: ["root"],
    actions: ["catalogue.rename"],
    total: 0,
    limit: 50,
    page: 1,
    offset: 0,
  };
  const unfiltered = render(<Audit />);
  expect(unfiltered.text()).toContain("Show automatic entries");
  const filtered = render(<Audit />, "/admin/audit?actor=root");
  expect(filtered.text()).not.toContain("Show automatic entries");
  expect(filtered.text()).toContain("No entries match.");
});

test("audit page surfaces request errors", () => {
  state.page = null;
  state.error = Object.assign(new Error("Audit unavailable"), { status: 503 });
  const $ = render(<Audit />);
  expect($(".state.error").text()).toContain("Audit unavailable");
  expect($(".state.error strong").text()).toBe("Something went wrong.");
});
