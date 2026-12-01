import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "./lib";
import { PlayButton, PlayerProvider, playerStorageKey, usePlayer } from "./player";
import { t } from "./i18n";
import type { Me } from "../shared/auth";
import { setupDom, teardownDom } from "./ui/test-dom";

const storage = new Map<string, string>();
const writeStorage = mock((key: string, value: string) => storage.set(key, value));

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
  writeStorage.mockClear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: writeStorage,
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

test("saves playback changes without rewriting the queue and restores the latest position", async () => {
  const key = playerStorageKey(null);
  const queue = Array.from({ length: 100 }, (_, i) => ({ title: `Saved song ${i}`, artist: "Artist", duration: 180 }));
  storage.set(
    key,
    JSON.stringify({ queue, index: 20, position: 42, length: 180, source: "youtube", videoId: "video-1" })
  );
  const { window, document } = setupDom();
  const root = createRoot(document.getElementById("root")!);
  let seek = (_seconds: number) => {};
  function Probe() {
    seek = usePlayer().seek;
    return null;
  }
  try {
    await act(async () =>
      root.render(
        <AuthContext.Provider value={{ me: null, setMe: () => {}, refresh: () => {} }}>
          <MemoryRouter>
            <PlayerProvider>
              <Probe />
            </PlayerProvider>
          </MemoryRouter>
        </AuthContext.Provider>
      )
    );
    window.dispatchEvent(new Event("pagehide"));
    expect(writeStorage.mock.calls.map(([key]) => key)).toEqual([key]);
    expect(JSON.parse(storage.get(key)!).queue).toEqual(queue);
    expect(document.querySelector('script[src="https://www.youtube.com/iframe_api"]')).toBeNull();
    writeStorage.mockClear();

    await act(async () => seek(70));
    window.dispatchEvent(new Event("pagehide"));
    expect(writeStorage.mock.calls.map(([key]) => key)).toEqual([`${key}:playback`]);
    const snapshot = storage.get(`${key}:playback`)!;
    expect(snapshot.length).toBeLessThan(storage.get(key)!.length / 10);
    const playback = JSON.parse(snapshot);
    expect(playback).not.toHaveProperty("queue");
    expect(playback.position).toBe(70);
    expect(render(null)("[role=slider]").attr("aria-valuenow")).toBe("70");

    storage.set(`${key}:playback`, JSON.stringify({ ...playback, revision: "stale" }));
    expect(render(null)("[role=slider]").attr("aria-valuenow")).toBe("42");
  } finally {
    await act(async () => root.unmount());
    teardownDom();
  }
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
