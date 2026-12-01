import "../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "../../shared/auth";
import type { ApiError } from "../lib";
import type { OAuthPending } from "../../shared/auth";

const lib = await import("../lib");

type Reply = { data?: unknown; error?: ApiError | null };
let reply: (path: string | null) => Reply = () => ({});
let me: Me | null = null;

mock.module("../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    const r = reply(path);
    return { data: r.data ?? null, error: r.error ?? null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { AuthPage, OAuthJoinPage } = await import("./auth");
const { ForgotPage, ResetPage } = await import("./account-recovery");
const { VerifyPage } = await import("./verify");

const pending: OAuthPending = { provider: "Discord", username: "pending-user", email: "edi@example.com" };

function render(path: string, element: React.ReactNode) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  me = null;
  reply = (path) => {
    if (path === "/auth/config") return { data: { turnstile: null, oauth: [{ id: "discord", label: "Discord" }] } };
    return {};
  };
});

test("the login form offers OAuth, a password field and account links", () => {
  const $ = render("/login?next=%2Fsettings", <AuthPage mode="login" />);
  expect($("h1").text()).toBe("Log in");
  expect($("input[aria-label='Username or email']").length).toBe(1);
  expect($("input[aria-label='Password']").attr("type")).toBe("password");
  expect($("input[aria-label='Email']").length).toBe(0);
  expect($("a.oauth-discord, a[href^='/api/auth/oauth/discord/start']").length).toBe(1);
  expect($("a[href='/forgot']").text()).toBe("Forgot your password?");
  expect($("a[href='/join?next=%2Fsettings']").text()).toBe("Create an account");
});

test("the join form asks for an email and links the agreement", () => {
  const $ = render("/join", <AuthPage mode="join" />);
  expect($("h1").text()).toBe("Join Sonosphere");
  expect($("input[aria-label='Username']").attr("maxlength")).toBe("15");
  expect($("input[aria-label='Email']").attr("type")).toBe("email");
  expect($("input[aria-label='Password']").attr("minlength")).toBe("8");
  expect($("a[href='/terms']").text()).toBe("Terms of Service");
  expect($("a[href='/privacy']").text()).toBe("Privacy Policy");
  expect($("a[href='/login']").text()).toBe("Log in");
  expect($("a[href='/forgot']").length).toBe(0);
});

test("the join username field is described by its rules", () => {
  const $ = render("/join", <AuthPage mode="join" />);
  const rules = $("input[aria-label='Username']").attr("aria-describedby")?.split(" ") ?? [];
  const hint = rules.map((id) => $(`[id='${id}']`).text()).join(" ");
  expect(hint).toBe("3–15 characters: letters, numbers, - and _, starting with a letter");
  expect($("input[aria-label='Username or email']").length).toBe(0);
});

test("OAuth failures are shown above the form", () => {
  const $ = render("/login?oauth=expired", <AuthPage mode="login" />);
  expect($("[role='alert']").text()).toBe("That sign-in took too long, or was started in another browser. Try again.");
});

test("the OAuth join page asks for a username when a signup is pending", () => {
  reply = (path) => (path === "/auth/oauth/pending" ? { data: pending } : {});
  const $ = render("/oauth/join", <OAuthJoinPage />);
  expect($("h1").text()).toBe("Join Sonosphere");
  expect($(".form").text()).toContain("You're signing up with Discord as edi@example.com.");
  expect($("input").attr("value")).toBe("pending-user");
  expect($("input").attr("maxlength")).toBe("15");
  expect($("a[href='/terms']").length).toBe(1);
});

test("a failed pending signup points back to the join page", () => {
  reply = (path) =>
    path === "/auth/oauth/pending"
      ? { error: Object.assign(new Error("No pending sign-in"), { status: 400 }) satisfies ApiError }
      : {};
  const $ = render("/oauth/join", <OAuthJoinPage />);
  expect($("[role='alert']").text()).toBe("No pending sign-in");
  expect($("a[href='/join']").text()).toBe("Back to the join page");
});

test("the forgot page asks for an email", () => {
  const $ = render("/forgot", <ForgotPage />);
  expect($("h1").text()).toBe("Reset your password");
  expect($("input[type='email']").length).toBe(1);
  expect($("a[href='/login']").text()).toBe("Back to log in");
});

test("reset without a token explains how to get a new link", () => {
  const $ = render("/reset", <ResetPage />);
  expect($("h1").text()).toBe("Choose a new password");
  expect($(".form").text()).toContain("This link is missing its code.");
  expect($("a[href='/forgot']").text()).toBe("ask for a new one");
  expect($("input").length).toBe(0);
});

test("verify without a token points at the missing code", () => {
  const $ = render("/verify", <VerifyPage />);
  expect($("h1").text()).toBe("Confirm your email");
  expect($("[role='alert']").text()).toBe("This link is missing its code. Open the link from the email again.");
  expect($("a[href='/login']").text()).toBe("Log in");
});

test("verify with a token reports progress in a persistent status region", () => {
  const $ = render(`/verify?token=${"a".repeat(64)}`, <VerifyPage />);
  expect($("[role='status']").text()).toBe("Confirming...");
  expect($("[role='status']").attr("hidden")).toBeUndefined();
  expect($("[role='alert']").length).toBe(0);
});

test("signed-in visitors are redirected away from the login form", () => {
  me = { id: 1, username: "edi", role: "user" } as Me;
  const $ = render("/login", <AuthPage mode="login" />);
  expect($("form").length).toBe(0);
  expect($("h1").length).toBe(0);
});
