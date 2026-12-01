import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Leaderboard as LeaderboardData, LeaderPage } from "../../../shared/home";
import type { PublicUser } from "../../../shared/users";

const lib = await import("../../lib");

let reply: (path: string | null) => unknown = () => null;
const paths: (string | null)[] = [];

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    paths.push(path);
    return { data: reply(path), error: null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { Leaderboard, LeaderboardsPage } = await import("./leaderboard");

const user = (id: number, username: string): PublicUser => ({
  id,
  username,
  realname: username,
  country: "FR",
  image: null,
});

const board: LeaderboardData = {
  period: "7day",
  totals: { seconds: 5400, plays: 320, listeners: 12 },
  seconds: [{ ...user(1, "edi"), value: 7200 }],
  plays: [{ ...user(1, "edi"), value: 80 }],
  artists: [{ ...user(2, "ada"), value: 9 }],
  loves: [{ ...user(3, "lou"), value: 14 }],
  devoted: [{ ...user(4, "max"), artist: "Slowdive", value: 25 }],
};

function render(url: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/leaderboards" element={<LeaderboardsPage />} />
          <Route path="/leaderboards/:board" element={<LeaderboardsPage />} />
          <Route path="/" element={<Leaderboard />} />
        </Routes>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  paths.length = 0;
  reply = (path) => (path?.startsWith("/leaderboard") ? board : null);
});

test("the home leaderboard lists all five boards and the site totals", () => {
  const $ = render("/");
  expect(paths).toContain("/leaderboard?period=7day");
  expect($("h2").text()).toBe("Leaderboard");
  expect(
    $(".leaderboards section h3")
      .map((_, h) => $(h).text())
      .get()
  ).toEqual(["Hours listened", "Most scrobbles", "Most artists", "Biggest fans", "Most loves"]);
  expect($(".stats").text()).toContain("2");
  expect($(".stats").text()).toContain("320");
  expect($(".stats").text()).toContain("12");
  expect($("a[href='/user/edi']").length).toBeGreaterThan(0);
  expect($(".leaders li").first().text()).toContain("2 h");
});

test("an empty board says nobody listened yet", () => {
  reply = (path) =>
    path?.startsWith("/leaderboard") ? { ...board, seconds: [], plays: [], artists: [], loves: [], devoted: [] } : null;
  const $ = render("/");
  expect($(".leaderboards .state.empty").length).toBe(5);
  expect($(".leaderboards .state.empty").first().text()).toBe("No listening in this period yet");
});

test("the index page links every board and period", () => {
  const $ = render("/leaderboards");
  expect(paths).toContain("/leaderboard?period=7day");
  expect($("h1").text()).toBe("Leaderboards");
  expect($("a[href='/leaderboards/hours']").length).toBeGreaterThan(0);
  expect(
    $(".leader-periods button")
      .map((_, b) => $(b).text())
      .get()
  ).toEqual(["This week", "This month", "This year", "All time"]);
});

test("a board page renders the ranked table with the viewer's period", () => {
  reply = (path) =>
    path?.startsWith("/leaderboard/hours")
      ? ({
          period: "1month",
          board: "hours",
          total: 1,
          page: 1,
          limit: 50,
          offset: 0,
          items: [{ ...user(1, "edi"), value: 7200, seconds: 7200, plays: 80, artists: 9 }],
        } satisfies LeaderPage)
      : null;
  const $ = render("/leaderboards/hours?period=1month");
  expect(paths).toContain("/leaderboard/hours?period=1month&page=1&limit=50");
  expect($("h1").text()).toBe("Hours listened");
  expect($(".leader-table thead").text()).toContain("Listener");
  expect($(".leader-table tbody tr").length).toBe(1);
  expect($(".leader-table tbody tr").text()).toContain("2 h");
  expect($(".leader-table tbody tr").text()).toContain("80");
  expect($("a[href='/user/edi']").length).toBeGreaterThan(0);
});

test("fan boards show the artist and share of plays", () => {
  reply = (path) =>
    path?.startsWith("/leaderboard/fans")
      ? ({
          period: "7day",
          board: "fans",
          total: 1,
          page: 1,
          limit: 50,
          offset: 0,
          items: [{ ...user(4, "max"), artist: "Slowdive", value: 25, share: 0.5 }],
        } satisfies LeaderPage)
      : null;
  const $ = render("/leaderboards/fans");
  expect($(".leader-table thead").text()).toContain("Top artist");
  expect($(".leader-table thead").text()).toContain("Share of their plays");
  expect($("a[href='/music/Slowdive']").text()).toBe("Slowdive");
  expect($(".leader-table tbody tr .c-num").last().text()).toBe("50%");
});

test("an unknown board renders the not-found page", () => {
  const $ = render("/leaderboards/nope");
  expect($(".not-found").length).toBe(1);
  expect($("h1").text()).toBe("Page not found");
  expect(paths).toHaveLength(0);
});
