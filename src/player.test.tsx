import { beforeEach, expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "./lib";
import { PlayButton, PlayerProvider, playerStorageKey, usePlayer } from "./player";
import { t } from "./i18n";
import type { Me } from "../shared/auth";

const storage = new Map<string, string>();

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "listener",
    playbackOrder: ["youtube", "music", "spotify"],
    ...overrides,
  } as Me;
}

function render(children: ReactNode, user: Me | null = null) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: user, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <PlayerProvider>{children}</PlayerProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
});

test("player storage keys are namespaced per account and guest", () => {
  expect(playerStorageKey(7)).toBe("spin:player:7");
  expect(playerStorageKey(0)).toBe("spin:player:0");
  expect(playerStorageKey(null)).toBe("spin:player:guest");
});

test("the empty player is hidden but keeps accessible controls", () => {
  const $ = render(<span>page</span>);
  const player = $(".vplayer");
  expect(player.length).toBe(1);
  expect(player.hasClass("off")).toBe(true);
  expect(player.attr("aria-hidden")).toBe("true");
  expect(player.attr("role")).toBe("region");
  expect(player.attr("aria-label")).toBe(t("player.player"));
  expect($("audio").attr("preload")).toBe("metadata");

  const seek = $("[role=slider]");
  expect(seek.attr("aria-valuenow")).toBe("0");
  expect(seek.attr("aria-valuemax")).toBe("0");
  expect(seek.attr("tabindex")).toBe("-1");
  expect($(".vplayer-meta").length).toBe(0);
});

test("restores a saved queue for the signed-in account", () => {
  storage.set(
    playerStorageKey(1),
    JSON.stringify({
      queue: [{ title: "Saved song", artist: "Artist", album: "Album", duration: 180 }],
      index: 0,
      station: null,
      position: 42,
      length: 180,
      source: "youtube",
      videoId: "video-1",
    })
  );
  const $ = render(<span>page</span>, me());
  const player = $(".vplayer");
  expect(player.hasClass("off")).toBe(false);
  expect(player.attr("aria-hidden")).toBe("false");
  expect($(".vplayer-meta").text()).toContain("Saved song");
  expect($(".vplayer-meta").text()).toContain("Artist");
  expect($("[role=slider]").attr("aria-valuenow")).toBe("42");
  expect($("[role=slider]").attr("aria-valuemax")).toBe("180");
  expect($("[role=slider]").attr("tabindex")).toBe("0");
  expect($("[aria-label='" + t("player.previousTrack") + "']").length).toBe(1);
  expect($("[aria-label='" + t("player.nextTrack") + "']").is("[disabled]")).toBe(true);
});

test("corrupt saved state falls back to the empty player", () => {
  storage.set(playerStorageKey(1), "{not json");
  const $ = render(<span>page</span>, me());
  expect($(".vplayer").hasClass("off")).toBe(true);
  expect($(".vplayer-meta").length).toBe(0);
});

test("a guest does not read an account's saved queue", () => {
  storage.set(
    playerStorageKey(null),
    JSON.stringify({ queue: [{ title: "Guest song", artist: "Artist" }], index: 0, position: 0, length: 30 })
  );
  const $ = render(<span>page</span>);
  expect($(".vplayer-meta").text()).toContain("Guest song");
});

test("PlayButton names the track and shows the play label", () => {
  const queue = [{ title: "Song", artist: "Artist" }];
  const $ = render(<PlayButton queue={queue} />);
  const button = $("button[aria-label='" + t("player.playTitle", { title: "Song" }) + "']");
  expect(button.length).toBe(1);
  expect(button.hasClass("play-btn")).toBe(true);

  const labelled = render(<PlayButton queue={queue} label="Listen" />);
  expect(labelled("button").text()).toContain("Listen");
  expect(labelled("button").attr("aria-label")).toBe("Listen");
});

test("PlayButton renders nothing for an empty queue", () => {
  expect(render(<PlayButton queue={[]} />)(".play-btn").length).toBe(0);
  expect(render(<PlayButton queue={[{ title: "Song", artist: "Artist" }]} index={2} />)(".play-btn").length).toBe(0);
});

test("player hooks refuse to run outside the provider", () => {
  function Probe() {
    usePlayer();
    return null;
  }
  expect(() => renderToStaticMarkup(<Probe />)).toThrow("The player is used outside <PlayerProvider>");
});
