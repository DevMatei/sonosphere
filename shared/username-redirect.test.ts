import { expect, test } from "bun:test";
import { usernameRedirect } from "./username-redirect";

const redirect = (path: string, current: string) => usernameRedirect(new URL(path, "https://sonosphere.test"), current);

test("leaves non-user paths alone", () => {
  expect(redirect("/", "alice")).toBeNull();
  expect(redirect("/music/Artist", "alice")).toBeNull();
  expect(redirect("/user", "alice")).toBeNull();
  expect(redirect("/user/", "alice")).toBeNull();
  expect(redirect("/users/bob", "alice")).toBeNull();
});

test("leaves the current username alone", () => {
  expect(redirect("/user/alice", "alice")).toBeNull();
  expect(redirect("/user/alice/tracks?page=2#top", "alice")).toBeNull();
  expect(redirect("/user/%61lice", "alice")).toBeNull();
});

test("redirects an old username to the current one", () => {
  expect(redirect("/user/old", "alice")).toBe("/user/alice");
});

test("keeps the subpath, query and hash", () => {
  expect(redirect("/user/old/tracks?page=2#top", "alice")).toBe("/user/alice/tracks?page=2#top");
  expect(redirect("/user/old/", "alice")).toBe("/user/alice/");
});

test("encodes the current username", () => {
  expect(redirect("/user/old", "Björk")).toBe("/user/Bj%C3%B6rk");
  expect(redirect("/user/old", "a b")).toBe("/user/a%20b");
});

test("decodes the previous username before comparing", () => {
  expect(redirect("/user/old%20name", "new name")).toBe("/user/new%20name");
  expect(redirect("/user/%E2%9C%93", "check")).toBe("/user/check");
});

test("ignores urls with malformed escapes", () => {
  expect(redirect("/user/%E0%A4%A", "alice")).toBeNull();
});
