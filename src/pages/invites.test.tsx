import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext } from "../lib";
import { oauthStart } from "../ui/oauth";
import type { Me } from "../../shared/auth";
import type { InviteBoard, InviteLeader } from "../../shared/invites";

let data = new Map<string, unknown>();
let errors = new Map<string, Error>();

const actual = await import("../lib");
mock.module("../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path ? data.get(path) : null) as T | null,
    error: (path ? errors.get(path) : null) ?? null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));

const { Invites, InviteLanding } = await import("./invites");

const leader: InviteLeader = {
  id: 2,
  username: "recruiter",
  realname: "Recruiter",
  country: "SE",
  image: null,
  invited: 12,
};

const board = (mine: InviteBoard["mine"], items: InviteLeader[] = []): InviteBoard => ({ mine, items });
const me = { id: 1, username: "viewer" } as Me;

function render(children: ReactNode, meValue: Me | null = null): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: meValue, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/invites"]}>{children}</MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

function renderLanding(name: string, meValue: Me | null): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: meValue, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[`/invites/${name}`]}>
          <Routes>
            <Route path="/invites/:name" element={<InviteLanding />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  data = new Map();
  errors = new Map();
});

test("shows invite details and the top inviters", () => {
  data.set("/invites", board({ link: "https://sonosphere.fm/join/abc", invited: 3 }, [leader]));
  data.set("/discord", { enabled: false });
  const $ = render(<Invites />);
  expect($("h1").text()).toBe(t("user.invitesTitle"));
  expect($(".copy-value").text()).toContain("https://sonosphere.fm/join/abc");
  expect($(".stat").text()).toContain("3");
  expect($(".invite-leaders li").length).toBe(1);
  expect($(".invite-leaders").text()).toContain("recruiter");
  expect($(".invite-leaders").text()).toContain("12");
  expect($(".invite-roles").text()).toContain("Inviter");
});

test("asks guests to sign in and shows an empty leaderboard", () => {
  data.set("/invites", board(null));
  data.set("/discord", { enabled: false });
  const $ = render(<Invites />);
  expect($("a[href='/login?next=/invites']").length).toBe(1);
  expect($(".state.empty").text()).toBe(t("user.noInvitesYet"));
  expect($(".copy-field").length).toBe(0);
});

test("offers the Discord link flow to a signed-in user who has not linked", () => {
  data.set("/invites", board({ link: "https://sonosphere.fm/join/abc", invited: 0 }));
  data.set("/discord", { enabled: true, linked: false, inServer: false, on: true, lastPlayAt: null });
  const $ = render(<Invites />, me);
  expect($(`a[href='${oauthStart("discord", "link", "/invites")}']`).length).toBe(1);
});

test("surfaces a failed invite request", () => {
  errors.set("/invites", new Error("invites unavailable"));
  const $ = render(<Invites />);
  expect($(".state.error").text()).toContain("invites unavailable");
});

test("renders an invite landing page for guests", () => {
  data.set("/invites/alice", { inviter: { id: 3, username: "alice", realname: "Alice", country: "FR", image: null } });
  const $ = renderLanding("alice", null);
  expect($("h1").text()).toBe(t("user.invitedYou", { name: "alice" }));
  expect($("a[href='/join']").length).toBe(1);
  expect($("a[href='/user/alice']").length).toBe(1);
});

test("sends a signed-in visitor away from an invite landing page", () => {
  const $ = renderLanding("alice", me);
  expect($.text()).toBe("");
});
