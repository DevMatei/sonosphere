import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Me } from "../shared/auth";

let authMe: Me | null = null;

mock.module("./lib", () => ({
  useAuth: () => ({ me: authMe, setMe: mock(), refresh: mock() }),
  api: mock(async () => ({})),
  useApi: () => ({ data: null, error: null, loading: false, reload: mock(), setData: mock() }),
}));

mock.module("./ui/username", () => ({
  Username: ({ user, name }: { user?: { username?: string | null }; name?: string | null }) => (
    <span>{name ?? user?.username}</span>
  ),
}));

const { ImpersonationBanner, SiteBanner, VerifyBanner } = await import("./banner");

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "listener",
    email: "listener@example.com",
    registeredAt: Math.floor(Date.now() / 1000) - 86_400,
    admin: false,
    emailVerified: false,
    impersonating: null,
    ...overrides,
  } as Me;
}

function render(node: ReactNode, path = "/") {
  return load(renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>));
}

beforeEach(() => {
  authMe = null;
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});

test("site banner renders nothing until an announcement arrives", () => {
  expect(render(<SiteBanner />).text()).toBe("");
});

test("impersonation banner is hidden unless an account is being impersonated", () => {
  expect(render(<ImpersonationBanner />).text()).toBe("");

  authMe = me({ impersonating: { by: "moderator" } });
  const $ = render(<ImpersonationBanner />);
  expect($(".site-banner.impersonation").length).toBe(1);
  expect($.text()).toContain("Acting as");
  expect($.text()).toContain("listener");
  expect($.text()).toContain("moderator");
  expect($("button.banner-link").text()).toBe("Return to your account");
});

test("verification banner explains the restrictions and offers a resend", () => {
  authMe = me();
  const $ = render(<VerifyBanner />);
  expect($(".site-banner.warning").length).toBe(1);
  expect($.text()).toContain("listener@example.com");
  expect($.text()).toContain("restricted");
  expect($.text()).toMatch(/\d+ days/);
  expect($("button.banner-link").text()).toBe("Resend verification email");
  expect($("button[aria-label='Hide for now']").length).toBe(1);
});

test("verification banner omits restrictions for admins", () => {
  authMe = me({ admin: true });
  const $ = render(<VerifyBanner />);
  expect($.text()).toContain("listener@example.com");
  expect($.text()).not.toContain("restricted");
});

test("verification banner stays hidden when it does not apply", () => {
  authMe = me({ emailVerified: true });
  expect(render(<VerifyBanner />).text()).toBe("");

  authMe = me({ impersonating: { by: "moderator" } });
  expect(render(<VerifyBanner />).text()).toBe("");

  authMe = me();
  expect(render(<VerifyBanner />, "/verify").text()).toBe("");

  sessionStorage.setItem("spin.verify.dismissed", "1");
  expect(render(<VerifyBanner />).text()).toBe("");
});
