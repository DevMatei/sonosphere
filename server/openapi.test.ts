import { expect, test } from "bun:test";
import { listenBrainzEndpoints as endpoints } from "./listenbrainz/openapi";
import { openApiHandler } from "./openapi";

test("generates one path item for all verbs and declares each path parameter", async () => {
  const handle = openApiHandler([endpoints.latestImport, endpoints.setLatestImport, endpoints.similarTo]);
  const response = handle(new Request("https://example.com/openapi.json"));
  expect(response.headers.get("content-type")).toStartWith("application/json");
  const spec = await response.json();

  expect(Object.keys(spec.paths["/1/latest-import"])).toEqual(["get", "post"]);
  expect(spec.paths["/1/latest-import"].post.security).toContainEqual({ ListenBrainzToken: [] });
  expect(spec.paths["/1/user/{name}/similar-to/{other}"].get.parameters).toEqual([
    { name: "name", in: "path", required: true, schema: { type: "string" } },
    { name: "other", in: "path", required: true, schema: { type: "string" } },
  ]);
});
