import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ListeningInvestigation, ListeningPair } from "../../shared/listening-evidence";
import * as real from "../lib";

const result: {
  data: ListeningInvestigation | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
} = { data: null, error: null, loading: false, reload: () => {} };
const paths: string[] = [];
let forceOpen = false;

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    return result;
  },
}));

mock.module("react", () => {
  const react = require("react") as typeof import("react");
  return {
    ...react,
    useState<T>(initial: T | (() => T)) {
      if (forceOpen) {
        forceOpen = false;
        return [true as T, () => {}] as const;
      }
      return react.useState(initial);
    },
  };
});

const { ListeningInvestigationView } = await import("./listening");

const play = (id: number, title: string, duration: number | null = 200) => ({
  id,
  track: id,
  album: null,
  artist: id,
  title,
  artistName: "Artist",
  albumTitle: null,
  at: 1_700_000_000,
  source: "web",
  duration,
});

const pair: ListeningPair = {
  previous: play(1, "First track"),
  current: play(2, "Second track"),
  gap: 10,
  minimum: 30,
};

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <ListeningInvestigationView id={5} />
      </MemoryRouter>
    )
  );
}

function renderOpen() {
  forceOpen = true;
  const tree = ListeningInvestigationView({ id: 5 });
  return load(renderToStaticMarkup(<MemoryRouter>{tree}</MemoryRouter>));
}

test("starts collapsed and does not request evidence", () => {
  paths.length = 0;
  const $ = render();
  expect($("section").length).toBe(1);
  expect($("button").attr("aria-expanded")).toBe("false");
  expect($("button").attr("type")).toBe("button");
  expect($("button").text()).toContain("Inspect listening evidence");
  expect($(".listening-investigation").length).toBe(0);
  expect(paths).toEqual([]);
});

test("expands into captured evidence with both plays and gap details", () => {
  paths.length = 0;
  result.data = {
    captured: {
      from: 1_699_999_000,
      to: 1_700_001_000,
      capturedAt: 1_700_002_000,
      score: 8.6,
      points: 4,
      weight: 2,
      count: 2,
      pairs: [pair],
    },
    from: 1_699_999_000,
    to: 1_700_001_000,
    pairs: [pair],
  };
  result.error = null;
  const $ = renderOpen();
  expect(paths).toEqual(["/admin/reports/5/listening"]);
  expect($(".listening-investigation").length).toBe(1);
  expect($("h3").first().text()).toBe("Saved evidence from the latest triggering batch");
  expect($(".stat").first().text()).toContain("Score9+4 points at 2× weight");
  const table = $(".listening-pairs").first();
  expect(table.find("tbody tr:not(:first-child)").length).toBe(2);
  expect(table.text()).toContain("First track");
  expect(table.text()).toContain("Second track");
  expect(table.find(".listening-flagged").text()).toContain("20s too soon");
  expect(table.find(".listening-flagged").text()).toContain("10s gap, needs 30s");
  expect(table.text()).toContain("3:20");
  expect($("input[type=datetime-local]").length).toBe(2);
});

test("legacy evidence and an empty reconstruction explain what is missing", () => {
  result.data = {
    captured: null,
    from: 1_699_999_000,
    to: 1_700_001_000,
    pairs: [],
  };
  const $ = renderOpen();
  expect($(".listening-investigation").text()).toContain("no saved play evidence");
  expect($(".listening-investigation").text()).toContain("No matching anomalies in this range");
  expect($(".listening-pairs").length).toBe(0);
});

test("unknown previous durations are marked", () => {
  result.data = {
    captured: null,
    from: 1_699_999_000,
    to: 1_700_001_000,
    pairs: [{ ...pair, previous: { ...play(1, "Unknown length"), duration: null } }],
  };
  const $ = renderOpen();
  expect($(".listening-pairs td").eq(3).text()).toBe("Unknown");
  expect($(".listening-pairs").length).toBe(1);
});

test("chained pairs share one run and source switches stand out", () => {
  const third = { ...play(3, "Third track"), at: 1_700_000_012, source: "spotify" };
  result.data = {
    captured: null,
    from: 1_699_999_000,
    to: 1_700_001_000,
    pairs: [pair, { previous: pair.current, current: third, gap: 12, minimum: 95 }],
  };
  const $ = renderOpen();
  expect($(".listening-run").length).toBe(1);
  expect($(".listening-run th").text()).toContain("3 plays over 0:12");
  expect($(".listening-switch").text()).toBe("spotify");
});

test("caps a long reconstruction at 100 pairs", () => {
  result.data = {
    captured: null,
    from: 1_699_999_000,
    to: 1_700_001_000,
    pairs: Array.from({ length: 101 }, (_, i) => ({
      ...pair,
      previous: play(i * 2 + 1, `Previous ${i}`),
      current: play(i * 2 + 2, `Current ${i}`),
    })),
  };
  const $ = renderOpen();
  expect($(".listening-flagged").length).toBe(100);
  expect($("body").text()).toContain("Showing the first 100 pairs");
});

test("a failed evidence request shows the shared error state", () => {
  result.data = null;
  result.error = Object.assign(new Error("Evidence locked"), { status: 500 });
  const $ = renderOpen();
  expect($(".state.error").text()).toContain("Evidence locked");
  expect($(".listening-investigation").length).toBe(0);
});
