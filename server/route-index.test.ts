import { expect, test } from "bun:test";
import { compilePath, RouteIndex, routeKey } from "./route-index";

type Route = { method: string; re: RegExp; key: string; name: string };

const route = (method: string, path: string, name: string, prefix = ""): Route => ({
  method,
  name,
  ...compilePath(path, prefix),
});

test("routeKey keeps the leading run of literal segments", () => {
  expect(routeKey("/api/albums")).toBe("/api/albums");
  expect(routeKey("/api/albums/:id")).toBe("/api/albums");
  expect(routeKey("/api/albums/:id/tracks")).toBe("/api/albums");
  expect(routeKey("/api/files/*")).toBe("/api/files");
  expect(routeKey("/api/(raw|thumb)")).toBe("/api");
  expect(routeKey("/:slug")).toBe("");
  expect(routeKey("/")).toBe("");
  expect(routeKey("")).toBe("");
  expect(routeKey("/api/:id/with-dash_name")).toBe("/api");
});

test("compilePath turns params into captures and applies the prefix", () => {
  const { re, key } = compilePath("/api/users/:name/posts/:id", "/v2");
  expect(key).toBe("/v2/api/users");
  expect(re.exec("/v2/api/users/alice/posts/7")?.slice(1)).toEqual(["alice", "7"]);
  expect(re.test("/api/users/alice/posts/7")).toBe(false);
  expect(re.test("/v2/api/users/alice/posts/7/extra")).toBe(false);
});

test("compilePath keeps explicit patterns and escapes nothing but params", () => {
  const { re, key } = compilePath("/files/(raw|thumb)");
  expect(key).toBe("/files");
  expect(re.test("/files/raw")).toBe(true);
  expect(re.test("/files/blurred")).toBe(false);
});

test("compilePath treats each :word independently", () => {
  const { re } = compilePath("/a/:first/b/:second");
  expect(re.exec("/a/x/b/y")?.slice(1)).toEqual(["x", "y"]);
});

test("candidates return matching routes in registration order", () => {
  const index = new RouteIndex<Route>();
  index.add(route("GET", "/api/albums/:id", "album"));
  index.add(route("GET", "/api/albums", "albums"));
  index.add(route("POST", "/api/albums", "create"));
  index.add(route("GET", "/api/albums/featured", "featured"));

  expect(index.candidates("GET", "/api/albums").map((r) => r.name)).toEqual(["album", "albums"]);
  expect(index.candidates("GET", "/api/albums/featured").map((r) => r.name)).toEqual(["album", "albums", "featured"]);
  expect(index.candidates("POST", "/api/albums").map((r) => r.name)).toEqual(["create"]);
  expect(index.candidates("DELETE", "/api/albums")).toEqual([]);
});

test("candidates stop descending when a literal segment is absent", () => {
  const index = new RouteIndex<Route>();
  index.add(route("GET", "/api/albums/:id", "album"));
  index.add(route("GET", "/other", "other"));

  expect(index.candidates("GET", "/api/nope/42")).toEqual([]);
  expect(index.candidates("GET", "/api/albums/42").map((r) => r.name)).toEqual(["album"]);
});

test("bundled routes keep their own order after inclusion", () => {
  const parent = new RouteIndex<Route>();
  parent.add(route("GET", "/api/items/:id", "item"));

  const child = new RouteIndex<Route>();
  child.add(route("GET", "/api/items/special", "special"));
  child.add(route("POST", "/api/items", "create"));
  parent.include(child);
  parent.add(route("GET", "/api/items/featured", "featured"));

  expect(parent.candidates("GET", "/api/items/special").map((r) => r.name)).toEqual(["item", "special"]);
  expect(parent.candidates("GET", "/api/items/featured").map((r) => r.name)).toEqual(["item", "featured"]);
  expect(parent.candidates("POST", "/api/items").map((r) => r.name)).toEqual(["create"]);
});

test("including an empty index does not disturb later sequence numbers", () => {
  const index = new RouteIndex<Route>();
  index.add(route("GET", "/a/:id", "a"));
  index.include(new RouteIndex<Route>());
  index.add(route("GET", "/a/special", "special"));

  expect(index.candidates("GET", "/a/special").map((r) => r.name)).toEqual(["a", "special"]);
});

test("duplicate registrations are all returned", () => {
  const index = new RouteIndex<Route>();
  index.add(route("GET", "/api/same", "first"));
  index.add(route("GET", "/api/same", "second"));

  expect(index.candidates("GET", "/api/same").map((r) => r.name)).toEqual(["first", "second"]);
});

test("non-literal routes live at their literal prefix and still match", () => {
  const index = new RouteIndex<Route>();
  index.add(route("GET", "/:slug", "slug"));
  index.add(route("GET", "/files/(raw|thumb)", "variant"));
  index.add(route("GET", "/files/:name", "file"));

  expect(index.candidates("GET", "/about").map((r) => r.name)).toEqual(["slug"]);
  expect(index.candidates("GET", "/files/raw").map((r) => r.name)).toEqual(["slug", "variant", "file"]);
});
