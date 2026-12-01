import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "../../shared/auth";

const state: { me: Me } = {
  me: { admin: true, role: "admin", username: "root", openReports: 3 } as Me,
};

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
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const Stub = ({ label }: { label: string }) => <div data-stub={label}>{label}</div>;
const stub = (name: string) => () => ({ default: () => <Stub label={name} /> });

mock.module("./dashboard", stub("dashboard"));
mock.module("./debug-tools", stub("debug"));
mock.module("./reports", stub("reports"));
mock.module("./messages", () => ({
  FlagCount: () => <span data-stub="flags">0</span>,
  Messages: () => <Stub label="messages" />,
  Transcript: () => <Stub label="transcript" />,
}));
mock.module("./users", stub("users"));
mock.module("./user-detail", stub("user-detail"));
mock.module("./content", stub("content"));
mock.module("./catalogue", stub("catalogue"));
mock.module("./audit", stub("audit"));
mock.module("./settings", stub("settings"));
mock.module("./changelog", () => ({
  ChangelogEditor: () => <Stub label="changelog-editor" />,
  ChangelogPosts: () => <Stub label="changelog-posts" />,
}));

const { AdminPage } = await import("./shell");

test("custom staff navigation follows permissions instead of legacy role names", () => {
  state.me = {
    admin: true,
    role: "moderator",
    username: "reviewer",
    access: {
      owner: false,
      roles: [9],
      permissions: ["staff.access", "users.read", "access.manage"],
    },
  } as Me;
  const $ = render();
  expect(
    $("nav[aria-label='Admin sections'] a")
      .map((_, a) => $(a).text())
      .get()
  ).toEqual(["Users", "Roles and permissions"]);
});

function render(path = "/admin") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/*" element={<AdminPage />} />
        </Routes>
      </MemoryRouter>
    )
  );
}

test("admins see every section and their pending report count", () => {
  state.me = { admin: true, role: "admin", username: "root", openReports: 3 } as Me;
  const $ = render();
  expect($("h1").text()).toBe("Admin");
  expect(
    $("nav[aria-label='Admin sections'] a")
      .map((_, a) =>
        $(a)
          .text()
          .replace(/^Messages0$/, "Messages")
      )
      .get()
  ).toEqual([
    "Dashboard",
    "Reports3",
    "Messages",
    "Users",
    "Content",
    "Catalogue",
    "Changelog",
    "Audit log",
    "Site settings",
    "Debug tools",
    "ListenBrainz mirrors",
    "Roles and permissions",
  ]);
  expect($("body").text()).toContain("Signed in as admin");
});

test("moderators lose admin-only navigation and routes", () => {
  state.me = { admin: true, role: "moderator", username: "mod", openReports: 0 } as Me;
  const $ = render("/admin/settings");
  const sections = $("nav[aria-label='Admin sections'] a")
    .map((_, a) =>
      $(a)
        .text()
        .replace(/^Messages0$/, "Messages")
    )
    .get();
  expect(sections).toEqual(["Dashboard", "Reports", "Messages", "Users", "Content", "Audit log"]);
  expect($(".state.empty").text()).toBe("Only admins can use this section.");
  expect($("body").text()).toContain("Signed in as moderator");
});

test("only admins can open a conversation transcript", () => {
  state.me = { admin: true, role: "moderator", username: "mod", openReports: 0 } as Me;
  const denied = render("/admin/messages/7");
  expect(denied(".state.empty").text()).toContain("Only admins can read conversations");

  state.me = { admin: true, role: "admin", username: "root", openReports: 0 } as Me;
  const allowed = render("/admin/messages/7");
  expect(allowed(".state.empty").length).toBe(0);
});

test("unknown admin routes redirect to the dashboard", () => {
  state.me = { admin: true, role: "admin", username: "root", openReports: 0 } as Me;
  const $ = render("/admin/nope");
  expect($("h1").text()).toBe("Admin");
  expect($("nav[aria-label='Admin sections']").length).toBe(1);
});
