import "../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { ApiError } from "../lib";
import type { AppInfo } from "../../shared/apps";

const lib = await import("../lib");

type Reply = { data?: unknown; error?: ApiError | null };
let reply: (path: string | null) => Reply = () => ({});
let me: Me | null = null;
const paths: (string | null)[] = [];

mock.module("../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    paths.push(path);
    const r = reply(path);
    return { data: r.data ?? null, error: r.error ?? null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { Connect } = await import("./connect");

const app: AppInfo = {
  name: "Scrobble Bridge",
  description: "Sends your plays here.",
  owner: "dev",
  callbackUrl: "https://apps.example/callback",
};

function render(url: string) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/connect" element={<Connect />} />
        </Routes>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  paths.length = 0;
  me = null;
  reply = (path) => (path?.startsWith("/apps/lookup") ? { data: app } : {});
});

test("a link without an API key explains what is missing", () => {
  const $ = render("/connect");
  expect($(".state.empty").text()).toBe("This link is missing its api_key.");
  expect($("code").text()).toBe("api_key");
  expect(paths).toEqual([null]);
});

test("shows the app, owner, scope and destination before consent", () => {
  const $ = render("/connect?api_key=key-123&cb=https://app.example/return");
  expect(paths).toContain("/apps/lookup?api_key=key-123");
  expect($("h1").text()).toBe("Connect an application");
  expect($(".card").text()).toContain("Scrobble Bridge");
  expect($(".card").text()).toContain("by dev");
  expect($(".card a[href='/user/dev']").text()).toBe("dev");
  expect($(".card").text()).toContain("Sends your plays here.");
  expect($(".card").text()).toContain("scrobble, update “now playing”");
  expect($(".card").text()).toContain("After approving you'll be sent back to app.example.");
  expect($(".card button").first().text()).toBe("Yes, allow access");
  expect($(".card a[href='/']").text()).toBe("No, cancel");
});

test("names the signed-in account when consent is for a session", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  const $ = render("/connect?api_key=key-123");
  expect($(".card").text()).toContain("wants to connect to your Sonosphere account (edi)");
  expect($(".card").text()).toContain("After approving you'll be sent back to apps.example.");
});

test("does not promise a callback for an unparseable destination", () => {
  const $ = render("/connect?api_key=key-123&cb=not-a-url");
  expect($(".card").text()).toContain("wants to connect");
  expect($(".card").text()).not.toContain("After approving");
});

test("shows the lookup error instead of a consent form", () => {
  reply = (path) =>
    path?.startsWith("/apps/lookup")
      ? { error: Object.assign(new Error("Unknown app"), { status: 404 }) satisfies ApiError }
      : {};
  const $ = render("/connect?api_key=nope");
  expect($(".state.error").text()).toContain("Nothing here.");
  expect($(".state.error").text()).toContain("Unknown app");
  expect($(".card").length).toBe(0);
});
