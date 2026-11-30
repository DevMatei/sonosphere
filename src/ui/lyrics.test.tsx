import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import { PlayerProvider } from "../player";
import type { PTrack } from "../player";
import { Lyrics } from "./lyrics";

(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function render(track: PTrack) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: null, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <PlayerProvider>
            <Lyrics track={track} />
          </PlayerProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

const track: PTrack = {
  title: "Northern Sky",
  artist: "Nick Drake",
  album: "Bryter Layter",
  duration: 221,
};

test("lyrics stay hidden until the player knows whether a track has any", () => {
  const $ = render(track);
  expect($("div[hidden]").length).toBe(1);
  expect($("h2").text()).toBe("Lyrics");
  expect($(".lyrics-box").length).toBe(1);
  expect($("am-lyrics").length).toBe(0);
});

test("a track without album or duration still yields the same empty section", () => {
  const $ = render({ title: "Untitled", artist: "Unknown" });
  expect($(".lyrics-box").text()).toBe("");
  expect($("div[hidden]").length).toBe(1);
});
