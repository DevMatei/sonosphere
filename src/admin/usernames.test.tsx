import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AdminUsernameStatus } from "../../shared/account";
import * as real from "../lib";

const result: {
  data: AdminUsernameStatus | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
} = { data: null, error: null, loading: false, reload: () => {} };
const paths: string[] = [];
let refreshed = 0;

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    return result;
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => refreshed++ }),
  api: async () => ({ ok: true }),
  invalidateAll: () => {},
}));

const { ManageUsernames } = await import("./usernames");

function status(overrides: Partial<AdminUsernameStatus> = {}): AdminUsernameStatus {
  return {
    username: "listener",
    changeAfter: 0,
    shortest: 7,
    undo: null,
    held: [],
    ...overrides,
  };
}

function render(name = "listener") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <ManageUsernames name={name} onChange={() => {}} />
      </MemoryRouter>
    )
  );
}

test("shows the cooldown and every reserved previous name", () => {
  paths.length = 0;
  const future = Math.floor(Date.now() / 1000) + 86_400;
  result.data = status({
    changeAfter: future,
    held: [
      { username: "old-name", expiresAt: future },
      { username: "older-name", expiresAt: future + 1000 },
    ],
  });
  result.error = null;
  const $ = render("listener one");
  expect(paths).toEqual(["/admin/users/listener%20one/username"]);
  expect($("h2").text()).toBe("Usernames");
  expect($("input").val()).toBe("listener one");
  expect($(".muted.small").first().text()).toContain("Cooldown ends");
  expect($(".plain li").length).toBe(2);
  expect($(".plain").text()).toContain("old-name");
  expect($(".plain").text()).toContain("until");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Remove cooldown")
      .attr("aria-disabled")
  ).not.toBe("true");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Release all reserved usernames")
      .attr("aria-disabled")
  ).not.toBe("true");
});

test("an account with no cooldown or held names cannot run either cleanup action", () => {
  result.data = status();
  result.error = null;
  const $ = render();
  expect($(".muted.small").first().text()).toBe("No active username cooldown.");
  expect($(".muted.small").last().text()).toBe("None.");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Remove cooldown")
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Release all reserved usernames")
      .attr("aria-disabled")
  ).toBe("true");
});

test("a failed status request shows an alert and hides the form", () => {
  result.data = null;
  result.error = Object.assign(new Error("No such account"), { status: 404 });
  refreshed = 0;
  const $ = render();
  expect($('[role="alert"]').text()).toContain("No such account");
  expect($('[role="alert"]').text()).toContain("Try again");
  expect($("form").length).toBe(0);
  expect(refreshed).toBe(0);
});
