import "../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext, type ApiError } from "../lib";
import type { Me } from "../../shared/auth";
import type { PlaylistPage as PlaylistData } from "../../shared/playlists";

let payload: PlaylistData | null = null;
let error: ApiError | null = null;

const actual = await import("../lib");
mock.module("../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => ({
    data: (path ? payload : null) as T | null,
    error: path ? error : null,
    loading: false,
    reload: () => {},
    setData: () => {},
  }),
}));
mock.module("../player", () => ({
  PlayButton: ({ label }: { label?: string }) => <span data-play={label} />,
}));

const { PlaylistPage } = await import("./playlist");

const playlist: PlaylistData = {
  id: 42,
  title: "Night drive",
  description: "Songs for the motorway",
  owner: "alice",
  createdAt: 1700000000,
  mine: true,
  canCopy: true,
  total: 2,
  limit: 100,
  tracks: [
    {
      entryId: 1,
      id: 10,
      title: "One",
      duration: 90,
      artist: "Artist A",
      album: "Album A",
      image: null,
      loved: 0,
    },
    {
      entryId: 2,
      id: 11,
      title: "Two",
      duration: 30,
      artist: "Artist B",
      album: null,
      image: null,
      loved: 0,
    },
  ],
};

const me = { id: 1, username: "alice" } as Me;

function render(viewer: Me | null = me): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: viewer, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={["/playlist/42"]}>
          <Routes>
            <Route path="/playlist/:id" element={<PlaylistPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  payload = null;
  error = null;
});

test("renders the owner's playlist with track controls and the add form", () => {
  payload = playlist;
  const $ = render();
  expect($("h1").text()).toBe("Night drive");
  expect($(".hero-sub").text()).toContain("alice");
  expect($(".hero-sub").text()).toContain("2:00");
  expect($(".prose").text()).toBe("Songs for the motorway");
  expect($("table.chartlist tbody tr").length).toBe(2);
  expect($("table.chartlist").text()).toContain("One");
  expect($("table.chartlist").text()).toContain("Two");
  expect($(`[aria-label='${t("music.moveUp", { track: "One" })}']`).attr("aria-disabled")).toBe("true");
  expect($(`[aria-label='${t("music.moveDown", { track: "Two" })}']`).attr("aria-disabled")).toBe("true");
  expect($(`input[aria-label='${t("music.artist")}']`).length).toBe(1);
  expect($(`input[aria-label='${t("music.track")}']`).length).toBe(1);
  const buttons = $("button")
    .map((_, el) => $(el).text())
    .get();
  expect(buttons).toContain(t("music.editDetails"));
  expect(buttons).toContain(t("music.delete"));
  expect($("button").filter((_, el) => $(el).text() === t("messages.report")).length).toBe(0);
});

test("shows report and play actions on someone else's playlist", () => {
  payload = { ...playlist, mine: false, owner: "bob" };
  const $ = render();
  expect($("form.inline-form").length).toBe(0);
  expect($("button").filter((_, el) => $(el).text() === t("music.editDetails")).length).toBe(0);
  expect($("button").filter((_, el) => $(el).text() === t("messages.report")).length).toBe(1);
  expect($("button").text()).toContain(t("playlists.saveCopy"));
  expect($("a[href='/user/bob']").length).toBeGreaterThan(0);
});

test("shows source credit to visitors but requires sign-in to save a copy", () => {
  payload = { ...playlist, copiedFrom: { id: 8, title: "Original mix", owner: "bob" } };
  const $ = render(null);
  expect($("button").text()).not.toContain(t("playlists.saveCopy"));
  expect($(".prose a[href='/playlist/8']").text()).toBe("Original mix");
  expect($(".prose a[href='/user/bob']").text()).toBe("bob");
});

test("explains an empty playlist and still lets the owner add tracks", () => {
  payload = { ...playlist, tracks: [] };
  const $ = render();
  expect($(".state.empty").text()).toBe(t("music.playlistEmptyMine"));
  expect($("table.chartlist").length).toBe(0);
  expect($("form.inline-form").length).toBe(1);
});

test("shows the not-found state for a missing playlist", () => {
  error = Object.assign(new Error("playlist not found"), { status: 404 });
  const $ = render();
  expect($(".state.error").text()).toContain(t("common.nothingHere"));
  expect($(".state.error").text()).toContain("playlist not found");
  expect($("h1").length).toBe(0);
});
