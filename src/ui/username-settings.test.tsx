import "../test-i18n";
import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ComponentProps } from "react";
import * as lib from "../lib";
import * as kit from "../kit";
import type { ApiError } from "../lib";
import type { UsernameStatus } from "../../shared/account";
import type { Me } from "../../shared/auth";

type Query = { data: UsernameStatus | null; error: ApiError | null; loading: boolean };
let query: Query = { data: null, error: null, loading: false };

const me = {
  id: 7,
  username: "alice",
  usernameFont: "default",
  cosmetics: [],
} as unknown as Me;
const setMe = mock();
const api = mock(async () => ({ id: me.id, username: "oldname" }));
let undoClick: ComponentProps<typeof kit.Button>["onClick"];

const Button = kit.Button;
mock.module("../kit", () => ({
  ...kit,
  Button: (props: ComponentProps<typeof Button>) => {
    if (props.children === "Undo username change") undoClick = props.onClick;
    return <Button {...props} />;
  },
}));
mock.module("../lib", () => ({
  ...lib,
  api,
  dateTime: () => "1 Dec 2026, 09:00",
  invalidateAll: mock(),
  useApi: () => ({ ...query, reload: () => {}, setData: () => {} }),
}));

const { UsernameSettings } = await import("./username-settings");

const status = (overrides: Partial<UsernameStatus> = {}): UsernameStatus => ({
  username: "alice",
  changeAfter: 0,
  shortest: 3,
  undo: null,
  ...overrides,
});

function render() {
  return load(
    renderToStaticMarkup(
      <lib.AuthContext.Provider value={{ me, setMe, refresh: mock() }}>
        <MemoryRouter>
          <UsernameSettings />
        </MemoryRouter>
      </lib.AuthContext.Provider>
    )
  );
}

test("shows the username form with the server length rules", () => {
  query = { data: status(), error: null, loading: false };
  const $ = render();
  expect($("section header h2").text()).toBe("Username");
  expect($("form input").val()).toBe("alice");
  expect($("form input").attr("minlength")).toBe("3");
  expect($("form input").attr("maxlength")).toBe("15");
  expect($("form input").attr("pattern")).toBe("[a-zA-Z][a-zA-Z0-9_\\-]{2,14}");
  expect($("form input").attr("required")).toBeDefined();
  expect($("form input").attr("autocomplete")).toBe("username");
  expect($("form").text()).toContain("3");
  expect($("form").text()).not.toContain("shorter usernames");
  expect(
    $("form button")
      .filter((_, button) => $(button).text() === "Change username")
      .attr("aria-disabled")
  ).toBeUndefined();
  expect($(".form-error").length).toBe(0);
});

test("explains an unlocked shorter username and a cooldown", () => {
  query = {
    data: status({ shortest: 2, changeAfter: Math.floor(Date.now() / 1000) + 3600 }),
    error: null,
    loading: false,
  };
  const $ = render();
  expect($("form").text()).toContain("Invite 25 people to unlock 2-character usernames");
  expect($("form").text()).toContain("You can change your username again on");
  expect($("form").text()).toContain("1 Dec 2026, 09:00");
  expect(
    $("form button")
      .filter((_, button) => $(button).text() === "Change username")
      .attr("aria-disabled")
  ).toBe("true");
});

test("offers undo while the previous username is still reserved", () => {
  query = {
    data: status({
      undo: { username: "oldname", expiresAt: Math.floor(Date.now() / 1000) + 86400 },
    }),
    error: null,
    loading: false,
  };
  const $ = render();
  expect($("form").text()).toContain("oldname");
  expect($("form").text()).toContain("1 Dec 2026, 09:00");
  const undo = $("form button").filter((_, button) => $(button).text() === "Undo username change");
  expect(undo.length).toBe(1);
});

test("undo merges the returned username into the latest state for the matching account", async () => {
  query = {
    data: status({ undo: { username: "oldname", expiresAt: Math.floor(Date.now() / 1000) + 3600 } }),
    error: null,
    loading: false,
  };
  render();
  await undoClick!({} as Parameters<NonNullable<typeof undoClick>>[0]);
  expect(api).toHaveBeenCalledWith("/me/username/undo", { body: {} });

  const update = setMe.mock.lastCall![0] as (current: Me | null) => Me | null;
  const latest = { ...me, unread: 2, dm: { unread: 3, requests: 1 }, impersonating: { by: "admin" } };
  expect(update(latest)).toEqual({ ...latest, username: "oldname" });
  const other = { ...latest, id: 8, username: "bob" };
  expect(update(other)).toBe(other);
  expect(update(null)).toBeNull();
});

test("an expired undo is not offered", () => {
  query = {
    data: status({ undo: { username: "oldname", expiresAt: Math.floor(Date.now() / 1000) - 10 } }),
    error: null,
    loading: false,
  };
  const $ = render();
  expect($("form").text()).not.toContain("oldname");
  expect($("form button").filter((_, button) => $(button).text() === "Undo username change").length).toBe(0);
});

test("a failed status load shows the error and a try again button", () => {
  query = {
    data: null,
    error: Object.assign(new Error("Status unavailable"), { status: 500 }) as ApiError,
    loading: false,
  };
  const $ = render();
  expect($("[role=alert]").text()).toContain("Status unavailable");
  expect($("[role=alert] button").text()).toBe("Try again");
  expect($("form").length).toBe(0);
});

afterAll(() => mock.restore());
