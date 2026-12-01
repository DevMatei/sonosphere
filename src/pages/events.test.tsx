import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { EventList as Events, EventSummary } from "../../shared/events";

let payload: Events | null = null;
let error: Error | null = null;
const requested: string[] = [];
const store = new Map<string, string>();

const actual = await import("../lib");
mock.module("../lib", () => ({
  ...actual,
  useApi: <T,>(path: string | null) => {
    if (path) requested.push(path);
    return {
      data: (path ? payload : null) as T | null,
      error: path ? error : null,
      loading: false,
      reload: () => {},
      setData: () => {},
    };
  },
}));

const { EventsPage } = await import("./events");

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  } satisfies Storage,
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
});

const event: EventSummary = {
  id: 11,
  title: "Album launch",
  venue: "Basement",
  city: "Berlin",
  country: "DE",
  startsAt: 1800000000,
  timezone: "Europe/Berlin",
  timeKnown: true,
  creator: null,
  source: "user",
  going: 4,
  interested: 2,
  status: "going",
  artists: [{ name: "Kraftwerk", image: null }],
};

const list = (items: EventSummary[], near: Events["near"] = null): Events => ({
  items,
  total: items.length,
  limit: 20,
  page: 1,
  offset: 0,
  near,
});

const me = { id: 1, username: "viewer" } as Me;

function render(entry = "/events", signedIn = false): ReturnType<typeof load> {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: signedIn ? me : null, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[entry]}>
          <EventsPage />
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

beforeEach(() => {
  payload = null;
  error = null;
  requested.length = 0;
  store.clear();
});

test("lists events and offers the event form", () => {
  payload = list([event]);
  const $ = render();
  expect($("h1").text()).toBe(t("events.title"));
  expect($("a[href='/events/add']").length).toBe(1);
  expect($("ul.events").text()).toContain("Album launch");
  expect($("ul.events").text()).toContain("Kraftwerk");
  expect($("a[href='/event/11']").length).toBe(1);
  expect(requested.at(-1)).toBe("/events");
});

test("hides the followed-artists filter from guests and shows it when signed in", () => {
  payload = list([event]);
  expect(render()(".check").length).toBe(0);
  const $ = render("/events", true);
  expect($(".check").text()).toContain(t("events.artistsIListenTo"));
});

test("uses a saved place on the near tab and explains how to change it", () => {
  store.set("spin.events.near", JSON.stringify({ country: "NO", city: "Oslo" }));
  payload = list([event], { country: "NO", city: "Oslo", wide: false, manual: true });
  const $ = render("/events?when=near");
  expect(requested.at(-1)).toBe("/events?when=near&country=NO&city=Oslo");
  expect($(".near-note").text()).toContain(t("events.nearPicked", { place: "Oslo, NO" }));
  expect($(".near-note").text()).toContain(t("events.useConnection"));
});

test("falls back to the connection when no place was saved", () => {
  payload = list([], { country: "SE", city: "", wide: true, manual: false });
  const $ = render("/events?when=near");
  expect(requested.at(-1)).toBe("/events?when=near");
  expect($(".near-note").text()).toContain(t("events.nearWide", { place: "SE" }));
  expect($(".near-note").text()).not.toContain(t("events.useConnection"));
});

test("lets visitors choose a place when the connection has no location", () => {
  payload = list([]);
  const $ = render("/events?when=near");
  expect($(".near-note button").text()).toBe(t("events.choosePlace"));
});

test("uses a linked place without overwriting the remembered place", () => {
  const saved = JSON.stringify({ country: "NO", city: "Oslo" });
  store.set("spin.events.near", saved);
  payload = list([]);
  render("/events?when=near&country=SE&city=Stockholm");
  expect(requested.at(-1)).toBe("/events?when=near&country=SE&city=Stockholm");
  expect(store.get("spin.events.near")).toBe(saved);
});

test("shows the empty state and the error message", () => {
  payload = list([]);
  expect(render()(".state.empty").text()).toBe(t("events.noEvents"));

  error = new Error("events unavailable");
  const $ = render();
  expect($(".state.error").text()).toContain(t("common.somethingWrong"));
  expect($(".state.error").text()).toContain("events unavailable");
});
