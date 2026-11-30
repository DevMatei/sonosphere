import { expect, test } from "bun:test";
import { compilePath, RouteIndex } from "./route-index";

type Route = { method: "GET" | "POST"; re: RegExp; key: string; name: string };

function build(routes: [Route["method"], string, string][]) {
  const index = new RouteIndex<Route>();
  for (const [method, path, name] of routes) index.add({ method, name, ...compilePath(path) });
  return index;
}

const matched = (index: RouteIndex<Route>, method: Route["method"], pathname: string) =>
  index.candidates(method, pathname).find((route) => route.re.test(pathname))?.name ?? null;

const paramsOf = (index: RouteIndex<Route>, method: Route["method"], pathname: string) =>
  index
    .candidates(method, pathname)
    .find((route) => route.re.test(pathname))
    ?.re.exec(pathname)
    ?.slice(1)
    .map(decodeURIComponent) ?? [];

test("looks up literal prefixes and filters by method", () => {
  const index = build([
    ["GET", "/api/albums", "albums"],
    ["POST", "/api/albums", "create"],
    ["GET", "/admin/users", "admin"],
    ["GET", "/api/tracks", "tracks"],
    ["GET", "/api/albums/:id", "album"],
  ]);
  expect(index.candidates("GET", "/admin/users").map((route) => route.name)).toEqual(["admin"]);
  expect(index.candidates("GET", "/api/albums").map((route) => route.name)).toEqual(["albums", "album"]);
  expect(index.candidates("POST", "/api/albums").map((route) => route.name)).toEqual(["create"]);
  expect(index.candidates("GET", "/elsewhere")).toEqual([]);
});

test("matches param routes and extracts their values", () => {
  const index = build([
    ["GET", "/api/users/me", "me"],
    ["GET", "/api/users/:name", "user"],
    ["GET", "/api/users/:name/posts/:id", "post"],
  ]);
  expect(matched(index, "GET", "/api/users/me")).toBe("me");
  expect(matched(index, "GET", "/api/users/alice")).toBe("user");
  expect(paramsOf(index, "GET", "/api/users/alice")).toEqual(["alice"]);
  expect(paramsOf(index, "GET", "/api/users/alice/posts/7")).toEqual(["alice", "7"]);
});

test("keeps registration order across buckets", () => {
  const paramFirst = build([
    ["GET", "/api/items/:id", "item"],
    ["GET", "/api/items/special", "special"],
  ]);
  expect(matched(paramFirst, "GET", "/api/items/special")).toBe("item");

  const literalFirst = build([
    ["GET", "/api/items/special", "special"],
    ["GET", "/api/items/:id", "item"],
  ]);
  expect(matched(literalFirst, "GET", "/api/items/special")).toBe("special");
});

test("keeps wildcard and non-literal patterns as candidates", () => {
  const index = build([
    ["GET", "/:slug", "slug"],
    ["GET", "/files/(raw|thumb)", "variant"],
    ["GET", "/files/:name", "file"],
  ]);
  expect(matched(index, "GET", "/about")).toBe("slug");
  expect(matched(index, "GET", "/files/raw")).toBe("variant");
  expect(matched(index, "GET", "/files/notes")).toBe("file");
  expect(index.candidates("GET", "/about").map((route) => route.name)).toEqual(["slug"]);
});

test("include appends routes without changing precedence", () => {
  const index = build([["GET", "/api/items/:id", "item"]]);
  index.include(
    build([
      ["GET", "/api/items/special", "special"],
      ["POST", "/api/items", "create"],
    ])
  );
  expect(matched(index, "GET", "/api/items/special")).toBe("item");
  expect(matched(index, "POST", "/api/items")).toBe("create");
});

test("only considers routes under the request's literal prefix", () => {
  const index = new RouteIndex<Route>();
  for (let i = 0; i < 810; i++) {
    const { re, key } = compilePath(`/api/area${i}/:id`);
    index.add({ method: "GET", re, key, name: `route${i}` });
  }
  expect(index.candidates("GET", "/api/area809/42").map((route) => route.name)).toEqual(["route809"]);
});
