import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { RecentTrack } from "../../shared/listening";
import type { UserRecent } from "../../shared/users";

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
mock.module("../player", () => ({
  PlayButton: ({ label }: { label?: string }) => <span data-play={label} />,
}));

const { ScrobblePage } = await import("./scrobble");

const track: RecentTrack = {
  id: 5,
  playedAt: 1700000000,
  trackId: 6,
  title: "Teardrop",
  duration: 330,
  artist: "Massive Attack",
  album: "Mezzanine",
  image: null,
  user: "viewer",
  userImage: null,
  loved: 0,
};

const recent: UserRecent = {
  items: [track],
  nowPlaying: null,
  limit: 5,
  page: 1,
  offset: 0,
};

const me = { id: 1, username: "viewer" } as Me;

function render(): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/scrobble"]}>
          <ScrobblePage />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  data = new Map();
  errors = new Map();
});

test("renders the manual scrobble form with disabled submit until filled", () => {
  data.set("/user/recent?name=viewer&limit=5", recent);
  const $ = render();
  expect($("h1").text()).toBe(t("player.scrobble"));
  expect($("input[role=combobox]").length).toBe(3);
  const labels = $("label")
    .map((_, el) => $(el).text())
    .get();
  expect(labels).toContain(t("player.track"));
  expect(labels).toContain(t("player.artist"));
  expect(labels).toContain(t("player.album"));
  expect(
    $("form.form button")
      .filter((_, el) => $(el).text().includes(t("player.scrobble")))
      .first()
      .attr("aria-disabled")
  ).toBe("true");
});

test("shows recent scrobbles and the link to the full library", () => {
  data.set("/user/recent?name=viewer&limit=5", recent);
  const $ = render();
  const section = $("section").filter((_, el) => $(el).text().includes(t("player.latestScrobbles")));
  expect(section.text()).toContain("Teardrop");
  expect(section.find("a[href='/user/viewer/library']").length).toBeGreaterThan(0);
});

test("surfaces a failed recent-scrobbles request", () => {
  errors.set("/user/recent?name=viewer&limit=5", new Error("history unavailable"));
  const $ = render();
  expect($(".state.error").text()).toContain("history unavailable");
  expect($("input[role=combobox]").length).toBe(3);
});
