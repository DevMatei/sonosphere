import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../../i18n";
import * as lib from "../../lib";

const responses = new Map<string, unknown>();
const actualLib = { ...lib };
const useApi = <T,>(path: string | null) => ({
  data: (path ? (responses.get(path) ?? null) : null) as T | null,
  error: null,
  loading: false,
  reload: () => {},
  setData: () => {},
});

mock.module("../../lib", () => ({ ...actualLib, useApi }));
afterAll(() => {
  mock.module("../../lib", () => actualLib);
});

const { ALBUMS_PATH } = await import("./system");
const { default: Scrobble } = await import("./scrobble");

const albums = [
  { id: 1, title: "First song", artist: "First artist", image: "a".repeat(32) },
  { id: 2, title: "Second song", artist: "Second artist", image: "b".repeat(32) },
];

function render() {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <Scrobble onNext={() => {}} />
      </MemoryRouter>
    )
  );
}

test("shows the chart leader as now playing with a zero scrobble count", () => {
  responses.set(ALBUMS_PATH, { items: albums });
  const $ = render();
  expect($(".ob-title").text()).toBe(t("onboarding.scrobbleTitle"));
  expect($(".ob-lede").text()).toBe(t("onboarding.scrobbleBody"));
  expect($(".ob-track b").text()).toBe("First song");
  expect($(".ob-artist").text()).toBe("First artist");
  expect($(".ob-track img").attr("src")).toBe(`/api/image/${"a".repeat(32)}?s=small`);
  expect($(".ob-count b").text()).toBe("0");
  expect($(".ob-count .ob-eyebrow").text()).toBe(t("onboarding.scrobbleLabel", { count: 0 }));
  expect($(".ob-go").text()).toContain(t("onboarding.next"));
});

test("keeps the copy and action when the demo has no albums", () => {
  responses.delete(ALBUMS_PATH);
  const $ = render();
  expect($(".ob-demo").length).toBe(0);
  expect($(".ob-title").text()).toBe(t("onboarding.scrobbleTitle"));
  expect($(".ob-go").length).toBe(1);
});
