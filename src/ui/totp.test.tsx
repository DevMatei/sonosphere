import "../test-i18n";
import { afterAll, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as lib from "../lib";
import type { ApiError } from "../lib";
import type { Me } from "../../shared/auth";
import type { TotpStatus } from "../../shared/totp";

type Query = { data: TotpStatus | null; error: ApiError | null; loading: boolean };
let query: Query = { data: null, error: null, loading: false };
let me = { username: "alice", hasPassword: true } as unknown as Me;
const setMe = mock();

mock.module("../lib", () => ({
  ...lib,
  api: mock(async () => ({ codes: ["one", "two"] })),
  useApi: () => ({ ...query, reload: () => {}, setData: () => {} }),
}));

const { PasswordToConfirm, TotpChallenge, TotpSettings } = await import("./totp");

function render(children: ReactNode) {
  return load(
    renderToStaticMarkup(
      <lib.AuthContext.Provider value={{ me, setMe, refresh: mock() }}>
        <MemoryRouter>{children}</MemoryRouter>
      </lib.AuthContext.Provider>
    )
  );
}

test("an enabled account can replace codes, disable, and sees the remaining count", () => {
  query = { data: { enabled: true, recoveryRemaining: 3 }, error: null, loading: false };
  const $ = render(<TotpSettings />);
  expect($("section header h2").text()).toBe("Two-factor authentication");
  expect($("section").text()).toContain("Two-factor authentication is enabled.");
  expect($("form input").attr("autocomplete")).toBe("one-time-code");
  expect($("form").text()).toContain("Recovery codes remaining: 3");
  expect($("form button").filter((_, button) => $(button).text() === "Replace recovery codes").length).toBe(1);
  const disable = $("form button").filter((_, button) => $(button).text() === "Disable two-factor authentication");
  expect(disable.attr("aria-disabled")).toBe("true");
});

test("an account with a password is asked to confirm it before setup", () => {
  query = { data: { enabled: false, recoveryRemaining: 0 }, error: null, loading: false };
  me = { username: "alice", hasPassword: true } as unknown as Me;
  const $ = render(<TotpSettings />);
  expect($("section").text()).toContain("Protect your account with an authenticator app.");
  expect($("form input[type=password]").length).toBe(1);
  expect($("form input[autocomplete=one-time-code]").length).toBe(0);
  expect(
    $("form button")
      .filter((_, button) => $(button).text() === "Enable two-factor authentication")
      .attr("aria-disabled")
  ).toBeUndefined();
});

test("an account without a password is pointed at the account tab and cannot start setup", () => {
  query = { data: { enabled: false, recoveryRemaining: 0 }, error: null, loading: false };
  me = { username: "alice", hasPassword: false } as unknown as Me;
  const $ = render(<TotpSettings />);
  expect($("form a[href='/settings/account']").text()).toBe("Account");
  expect($("form input").length).toBe(0);
  expect(
    $("form button")
      .filter((_, button) => $(button).text() === "Enable two-factor authentication")
      .attr("aria-disabled")
  ).toBe("true");
});

test("the challenge asks for a code, not a password", () => {
  const onLogin = mock();
  const $ = render(<TotpChallenge onLogin={onLogin} />);
  expect($("form.card h2").text()).toBe("Two-factor authentication");
  expect($("form input").attr("autocomplete")).toBe("one-time-code");
  expect($("form input").attr("autofocus")).toBeDefined();
  expect($("form button").text()).toBe("Log in");
  const hint = $(`[id='${$("form input").attr("aria-describedby")}']`).text();
  expect(hint).toBe("Enter the 6-digit code from your authenticator app, or one of your saved recovery codes.");
});

test("the password prompt links to account settings", () => {
  const $ = render(<PasswordToConfirm />);
  expect($("p a").attr("href")).toBe("/settings/account");
  expect($("p").text()).toContain("Account");
});

test("a failed status load shows the shared error box", () => {
  query = {
    data: null,
    error: Object.assign(new Error("TOTP unavailable"), { status: 500 }) as ApiError,
    loading: false,
  };
  const $ = render(<TotpSettings />);
  expect($(".state.error").text()).toContain("TOTP unavailable");
  expect($("form").length).toBe(0);
});

afterAll(() => mock.restore());
