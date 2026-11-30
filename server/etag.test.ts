import { expect, test } from "bun:test";
import { ifNoneMatch, weakEtag } from "./etag";

test("weakEtag changes with the body and is a weak validator", () => {
  const a = weakEtag('{"a":1}');
  expect(a.startsWith('W/"')).toBe(true);
  expect(weakEtag('{"a":1}')).toBe(a);
  expect(weakEtag('{"a":2}')).not.toBe(a);
});

test("ifNoneMatch accepts the exact tag, a list, and the wildcard", () => {
  const etag = weakEtag("payload");
  expect(ifNoneMatch(null, etag)).toBe(false);
  expect(ifNoneMatch('"other"', etag)).toBe(false);
  expect(ifNoneMatch(etag, etag)).toBe(true);
  expect(ifNoneMatch(`"other", ${etag}`, etag)).toBe(true);
  expect(ifNoneMatch("*", etag)).toBe(true);
});
