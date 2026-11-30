import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../../shared/auth";

const state: { me: Me | null } = { me: null };

mock.module("../lib", () => ({
  useAuth: () => ({ me: state.me, setMe: () => {}, refresh: () => {} }),
  useApi: () => ({ data: null, error: null, loading: false, reload: () => {}, setData: () => {} }),
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => String(n),
  qs: () => "",
  imageUrl: () => "",
  periods: () => [],
  userUrl: (name: string) => `/user/${encodeURIComponent(name)}`,
  artistUrl: (name: string) => `/music/${encodeURIComponent(name)}`,
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { Badge, StatusBadges, adminUrl, outcomeLabel, reasonLabel, roleLabel, typeLabel, useRole, useQuery } =
  await import("./common");

function render(node: React.ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

test("maps known values to translated labels and keeps unknown values verbatim", () => {
  expect(reasonLabel("spam")).toBe("Spam");
  expect(reasonLabel("custom-reason")).toBe("custom-reason");
  expect(typeLabel("shout")).toBe("Wall post");
  expect(typeLabel("unknown-type")).toBe("unknown-type");
  expect(roleLabel("moderator")).toBe("Moderator");
  expect(outcomeLabel("author suspended")).toBe("author suspended");
});

test("admin links encode names that contain spaces or slashes", () => {
  expect(adminUrl("plain")).toBe("/admin/users/plain");
  expect(adminUrl("a b/c")).toBe("/admin/users/a%20b%2Fc");
});

test("status badges surface staff and account states", () => {
  const $ = render(
    <StatusBadges u={{ role: "admin", banned: false, suspended: false, unconfirmed: true, probation: true }} />
  );
  expect($.text()).toContain("Admin");
  expect($.text()).toContain("Unconfirmed");
  expect($.text()).toContain("Probation");
  expect($(".badge, span").length).toBeGreaterThan(0);
});

test("higher-priority account states hide the ones they supersede", () => {
  const banned = render(
    <StatusBadges u={{ role: "user", banned: true, suspended: true, unconfirmed: true, probation: true }} />
  );
  expect(banned.text()).toContain("Banned");
  expect(banned.text()).not.toContain("Suspended");
  expect(banned.text()).not.toContain("Unconfirmed");
  expect(banned.text()).not.toContain("Probation");

  const suspended = render(
    <StatusBadges u={{ role: "user", banned: false, suspended: true, unconfirmed: true, probation: false }} />
  );
  expect(suspended.text()).toContain("Suspended");
  expect(suspended.text()).toContain("Unconfirmed");
});

test("plain users have no role badge", () => {
  const $ = render(<StatusBadges u={{ role: "user", banned: false, suspended: false }} />);
  expect($.text().trim()).toBe("");
});

test("badge tones fall back to the plain style for unknown tones", () => {
  const known = render(<Badge tone="warn">Same</Badge>)("span");
  const unknown = render(<Badge tone="mystery">Same</Badge>)("span");
  expect(known.text()).toBe("Same");
  expect(unknown.text()).toBe("Same");
  expect(known.attr("class")).not.toBe(unknown.attr("class"));
});

test("useRole trusts only staff flags and distinguishes moderators from admins", () => {
  function Probe() {
    return <output>{useRole()}</output>;
  }
  state.me = { admin: true, role: "admin" } as Me;
  expect(render(<Probe />).text()).toBe("admin");
  state.me = { admin: true, role: "moderator" } as Me;
  expect(render(<Probe />).text()).toBe("moderator");
  state.me = { admin: false, role: "moderator" } as Me;
  expect(render(<Probe />).text()).toBe("user");
  state.me = null;
  expect(render(<Probe />).text()).toBe("user");
});

test("useQuery reads the current search params", () => {
  function Probe() {
    const [sp] = useQuery();
    return <output>{`${sp.get("page") ?? ""}|${sp.get("q") ?? ""}`}</output>;
  }
  expect(render(<Probe />).text()).toBe("|");
});
