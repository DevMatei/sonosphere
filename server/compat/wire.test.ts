import { expect, test } from "bun:test";
import { failed, ok, paramsOf } from "./wire";

const url = new URL("https://example.test/2.0/?method=track.scrobble&format=json");

test("compatible API accepts indexed form fields and JSON, falling back to query on broken JSON", () => {
  expect(paramsOf(url, "artist%5B0%5D=A+%26+B&track%5B0%5D=Song", "application/x-www-form-urlencoded")).toEqual({
    method: "track.scrobble",
    format: "json",
    "artist[0]": "A & B",
    "track[0]": "Song",
  });
  expect(paramsOf(url, '{"timestamp":1700000000}', "application/json")).toEqual({
    method: "track.scrobble",
    format: "json",
    timestamp: 1700000000,
  });
  expect(paramsOf(url, "{", "application/json")).toEqual({ method: "track.scrobble", format: "json" });
});

test("compatible API serializes repeated tracks and attributes in JSON and XML", async () => {
  const body = {
    recenttracks: {
      "@attr": { page: 1 },
      track: [{ name: "A & B", artist: { "#text": "<Band>" } }, { name: "Next" }],
    },
  };
  const json = ok(true, body);
  expect(json.headers.get("content-type")).toStartWith("application/json");
  expect(await json.json()).toEqual(body);
  const xml = ok(false, body);
  expect(xml.headers.get("content-type")).toStartWith("text/xml");
  expect(xml.headers.get("access-control-allow-origin")).toBe("*");
  expect(await xml.text()).toEndWith(
    '<lfm status="ok"><recenttracks page="1"><track><name>A &amp; B</name><artist>&lt;Band&gt;</artist></track><track><name>Next</name></track></recenttracks></lfm>'
  );
});

test("compatible API represents rejected sessions in either response format", async () => {
  const json = failed(true, 9, "Invalid session key", 403);
  const xml = failed(false, 9, "Invalid session key", 403);
  expect(json.status).toBe(403);
  expect(xml.status).toBe(403);
  expect(await json.json()).toEqual({ error: 9, message: "Invalid session key" });
  expect(await xml.text()).toEndWith('<lfm status="failed"><error code="9">Invalid session key</error></lfm>');
});
