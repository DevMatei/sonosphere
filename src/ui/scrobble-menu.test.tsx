import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import { PlayerProvider } from "../player";
import { TrackList, TrackListRow } from "./lists";
import { ScrobbleMenu } from "./scrobble-menu";
import type { Me } from "../../shared/auth";
import type { RecentTrack } from "../../shared/listening";
import { scrobbleAnchor } from "../../shared/paths";

const row: RecentTrack = {
  id: 123,
  playedAt: 1700000000,
  trackId: 456,
  title: "First track",
  duration: 180,
  artist: "Artist",
  album: "Album",
  image: null,
  user: "owner",
  userImage: null,
  loved: 0,
};

function render(children: ReactNode, username: string | null = "owner") {
  const me = username === null ? null : ({ username } as Me);
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <PlayerProvider>{children}</PlayerProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test.each([
  { username: "owner", expected: 1 },
  { username: "another-user", expected: 0 },
  { username: null, expected: 0 },
])("enforces scrobble-menu ownership for %j", ({ username, expected }) => {
  const $ = render(<ScrobbleMenu row={row} />, username);
  expect($(".scrobble-menu-trigger").length).toBe(expected);
  expect($("[data-scrobble-context-trigger]").length).toBe(expected);
});

test("puts the menu after the timestamp without adding an action column", () => {
  const $ = render(<TrackList items={[row]} time timeActions={(r) => <ScrobbleMenu row={r} />} />);
  const tail = $("td.c-time .track-tail");
  expect(tail.children().first().hasClass("track-time")).toBe(true);
  expect(tail.children().last().hasClass("track-time-actions")).toBe(true);
  expect(tail.find(".scrobble-menu-trigger").attr("aria-haspopup")).toBe("menu");
  expect(tail.find(".scrobble-menu-trigger").attr("aria-expanded")).toBe("false");
  expect(tail.find("[data-scrobble-context-trigger]").length).toBe(1);
  expect($("td.c-actions").length).toBe(0);
});

test("never offers history actions for the now-playing row", () => {
  const actions = mock((r: RecentTrack) => <ScrobbleMenu row={r} />);
  const $ = render(
    <TrackList items={[row]} time nowPlaying={{ title: "Live track", artist: "Artist" }} timeActions={actions} />
  );
  expect(actions).toHaveBeenCalledTimes(1);
  expect(actions).toHaveBeenCalledWith(row);
  expect($("tr.now .track-time-actions").length).toBe(0);
  expect($("tr.now").text()).toContain("Scrobbling now");
});

test("assigns play anchors only to history rows", () => {
  const $ = render(<TrackList items={[row]} nowPlaying={row} rowId={(r) => scrobbleAnchor(r.id)} />);
  expect($("tr#scrobble-123").length).toBe(1);
  expect($("tr.now").attr("id")).toBeUndefined();
});

test("preserves the separate column for bulk-selection controls", () => {
  const $ = render(
    <TrackList items={[row]} time actions={() => <input type="checkbox" aria-label="Select track" />} />
  );
  expect($("td.c-actions input[type=checkbox]").length).toBe(1);
  expect($("td.c-time .track-time-actions").length).toBe(0);
});

test("row selection intercepts body and link clicks but leaves controls and now-playing alone", () => {
  const select = mock();
  const now = TrackListRow({
    row: { title: "Live track", artist: "Artist", _np: true },
    index: 0,
    queue: [],
    max: 1,
    onSelect: select,
  });
  const history = TrackListRow({ row, index: 1, queue: [], max: 1, onSelect: select });
  expect(now.props.onClickCapture).toBeUndefined();
  expect(history.props.className).toBe("selectable");

  const preventDefault = mock();
  const stopPropagation = mock();
  const event = { button: 0, shiftKey: false, target: { closest: () => null }, preventDefault, stopPropagation };
  history.props.onClickCapture(event);
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith(row, { shiftKey: false });
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(stopPropagation).toHaveBeenCalledTimes(1);

  history.props.onMouseDownCapture({ ...event, target: { closest: () => ({}) } });
  expect(preventDefault).toHaveBeenCalledTimes(2);
  history.props.onClickCapture({ ...event, target: { closest: () => ({}) } });
  expect(select).toHaveBeenCalledTimes(1);
});

test("forwards shift to the selection handler and blocks shift text-selection on the row body", () => {
  const select = mock();
  const history = TrackListRow({ row, index: 0, queue: [], max: 1, onSelect: select });
  const preventDefault = mock();
  const stopPropagation = mock();
  const shiftEvent = {
    button: 0,
    shiftKey: true,
    target: { closest: () => null },
    preventDefault,
    stopPropagation,
  };
  history.props.onMouseDownCapture(shiftEvent);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  history.props.onClickCapture(shiftEvent);
  expect(select).toHaveBeenCalledWith(row, { shiftKey: true });
  expect(preventDefault).toHaveBeenCalledTimes(2);

  // Shift over a control is left to the control; no row-level text-selection block.
  const onControl = { ...shiftEvent, target: { closest: (s: string) => (s.includes("input") ? {} : null) } };
  history.props.onMouseDownCapture(onControl);
  expect(preventDefault).toHaveBeenCalledTimes(2);
});

test("does not call timestamp actions in untimed track lists", () => {
  const actions = mock((r: RecentTrack) => <ScrobbleMenu row={r} />);
  const $ = render(<TrackList items={[row]} timeActions={actions} />);
  expect(actions).not.toHaveBeenCalled();
  expect($(".scrobble-menu-trigger").length).toBe(0);
});
