import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Dashboard as DashboardData } from "../../shared/admin";
import * as real from "../lib";

const result: {
  data: DashboardData | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
} = {
  data: null,
  error: null,
  loading: false,
  reload: () => {},
};

const useApi = () => result;

mock.module("../lib", () => ({ ...real, useApi }));

const { Dashboard } = await import("./dashboard");

const data: DashboardData = {
  totals: {
    users: 1200,
    newUsers7: 12,
    newUsers30: 44,
    active7: 300,
    scrobbles: 98765,
    scrobbles7: 4321,
    importedScrobbles: 5,
    importedScrobbles7: 2,
    openReports: 7,
    openFlags: 2,
    reports7: 9,
    suspended: 3,
    banned: 4,
    admins: 1,
    moderators: 2,
    shouts7: 10,
    journals7: 11,
    wikis7: 12,
    artists: 800,
    albums: 900,
    tracks: 1000,
    lockedWikis: 5,
  },
  series: {
    scrobbles: [{ day: 1700000000, count: 10 }],
    signups: [{ day: 1700000000, count: 2 }],
    reports: [{ day: 1700000000, count: 1 }],
    posts: [{ day: 1700000000, count: 4 }],
  },
  recentUsers: [
    {
      id: 1,
      username: "listener",
      realname: "Listener",
      country: "US",
      image: null,
      registeredAt: 1700000000,
    },
  ],
  recentActions: [],
  mail30: { sent: 100, opened: 50, clicked: 20 },
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>
    )
  );
}

test("renders dashboard totals and recent members", () => {
  result.data = data;
  result.error = null;
  const $ = render();
  expect($(".stat").length).toBe(6);
  expect($(".stat-value").first().text()).toContain("1,200");
  expect($('a[href="/admin/reports"]').text()).toBe("7");
  expect($('a[href="/admin/messages?tab=flags"]').text()).toBe("2");
  expect($('a[href="/admin/users?filter=suspended"]').text()).toBe("3");
  expect($('a[href="/admin/users?filter=banned"]').text()).toContain("4");
  expect($(".section h2").filter((_, h) => $(h).text() === "Scrobbles per day").length).toBe(1);
  expect($('a[href="/admin/users/listener"]').length).toBe(1);
  expect($(".state.empty").text()).toContain("No staff actions");
});

test("failure shows the shared error state and no dashboard tiles", () => {
  result.data = null;
  result.error = Object.assign(new Error("Server exploded"), { status: 500 });
  const $ = render();
  expect($(".state.error").text()).toContain("Server exploded");
  expect($(".stat").length).toBe(0);
});
