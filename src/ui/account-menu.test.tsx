import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as router from "react-router-dom";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import AccountMenu from "./account-menu";

type Item = { label: string; href?: string; onClick?: () => void };

const items: Item[] = [];
const nav = mock((_to: string) => {});

mock.module("react-router-dom", () => ({ ...router, useNavigate: () => nav }));

mock.module("@astryxdesign/core/DropdownMenu", () => ({
  DropdownMenu: ({ button, children }: { button: { children: ReactNode }; children: ReactNode }) => (
    <div>
      <button type="button">{button.children}</button>
      <div className="menu-items">{children}</div>
    </div>
  ),
  DropdownMenuItem: (item: Item) => {
    items.push(item);
    return <span>{item.label}</span>;
  },
}));

const viewer = {
  id: 1,
  username: "owner",
  admin: false,
  unread: 0,
  openReports: 0,
  dm: { unread: 0, requests: 0 },
} as unknown as Me;

function render(me: Me, setMe = () => {}) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe, refresh: () => {} }}>
        <MemoryRouter>
          <AccountMenu viewer={me} button={{ label: "Account", children: "owner" }} />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  items.length = 0;
});

test("lists the usual account destinations", () => {
  const $ = render(viewer);
  expect($(".menu-items span").length).toBe(10);
  expect(items.map((item) => item.href)).toEqual([
    "/user/owner",
    "/user/owner/library",
    "/user/owner/listening-report/week",
    "/recommended",
    "/messages",
    "/inbox",
    "/scrobble",
    "/settings",
    "https://discord.gg/sonosphere",
    undefined,
  ]);
  expect(items.some((item) => item.label === "Admin")).toBe(false);
});

test("surfaces unread counts and routes direct messages to requests when needed", () => {
  const $ = render({ ...viewer, dm: { unread: 0, requests: 3 }, unread: 4 } as Me);
  expect($(".menu-items").text()).toContain("Messages (3)");
  expect($(".menu-items").text()).toContain("Inbox (4)");
  expect(items.find((item) => item.label.startsWith("Messages"))?.href).toBe("/messages/requests");
});

test("admins get the report shortcut when reports are open", () => {
  const $ = render({ ...viewer, admin: true, openReports: 2 } as Me);
  expect($(".menu-items").text()).toContain("Admin (2)");
  expect(items.find((item) => item.label.startsWith("Admin"))?.href).toBe("/admin/reports");
});

test("logging out clears the viewer and returns home", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const cleared = mock(() => {});
  try {
    render(viewer, cleared);
    const logout = items.find((item) => item.label === "Log out");
    expect(logout?.onClick).toBeDefined();
    logout?.onClick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["/api/auth/logout"]);
    expect(cleared).toHaveBeenCalledWith(null);
    expect(nav).toHaveBeenCalledWith("/");
  } finally {
    globalThis.fetch = original;
  }
});

test("the trigger is passed through untouched", () => {
  const $ = render(viewer);
  expect($("button").text()).toBe("owner");
  expect($("button").attr("type")).toBe("button");
});
