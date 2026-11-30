import { expect, test } from "bun:test";
import { profileLinkIcon, profileLinks, storedProfileLinks, type ProfileLinkIcon } from "./profile-links";

test("maps known hosts and their subdomains to icons", () => {
  const cases: [string, ProfileLinkIcon][] = [
    ["https://bandcamp.com/artist", "bandcamp"],
    ["https://www.bandcamp.com/artist", "bandcamp"],
    ["https://BANDCAMP.COM/artist", "bandcamp"],
    ["https://bandcamp.com:8443/artist", "bandcamp"],
    ["https://last.fm/user/alice", "lastfm"],
    ["https://open.spotify.com/track/x", "spotify"],
    ["https://youtu.be/abc", "youtube"],
    ["https://twitter.com/alice", "x"],
    ["https://fb.me/alice", "facebook"],
    ["https://bsky.app/profile/alice", "bluesky"],
    ["https://boxd.it/abc", "letterboxd"],
    ["https://discord.com/invite/abc", "discord"],
  ];
  for (const [url, icon] of cases) expect(profileLinkIcon(url)).toBe(icon);
});

test("does not match lookalike hosts", () => {
  for (const url of [
    "https://notbandcamp.com",
    "https://bandcamp.com.evil.test",
    "https://evil.test/?url=bandcamp.com",
    "https://bandcamp.co",
    "https://x.com.evil.test",
  ]) {
    expect(profileLinkIcon(url)).toBe("link");
  }
});

test("falls back to a generic icon for malformed or unsupported URLs", () => {
  for (const url of [
    "",
    "bandcamp.com",
    "//bandcamp.com",
    "not a url",
    "mailto:x@bandcamp.com",
    "javascript:alert(1)",
  ]) {
    expect(profileLinkIcon(url)).toBe("link");
  }
});

test("accepts up to eight links and trims labels and urls", () => {
  expect(
    profileLinks([
      { label: "  Bandcamp ", url: " https://bandcamp.com/artist " },
      { label: "", url: "http://example.test" },
    ])
  ).toEqual([
    { label: "Bandcamp", url: "https://bandcamp.com/artist" },
    { label: "", url: "http://example.test" },
  ]);
});

test("accepts an empty list", () => {
  expect(profileLinks([])).toEqual([]);
});

test("rejects non-arrays and more than eight links", () => {
  for (const value of [null, undefined, {}, "link", 0, true]) expect(profileLinks(value)).toBeNull();
  const eight = Array.from({ length: 8 }, (_, i) => ({ label: `Link ${i}`, url: `https://example.test/${i}` }));
  expect(profileLinks(eight)).toHaveLength(8);
  expect(profileLinks([...eight, { label: "Nine", url: "https://example.test/9" }])).toBeNull();
});

test("rejects malformed entries", () => {
  const cases: unknown[] = [
    null,
    "text",
    [],
    {},
    { label: "x" },
    { url: "https://example.test" },
    { label: 1, url: "https://example.test" },
    { label: "x", url: 1 },
    { label: "x", url: "" },
    { label: "x", url: "not a url" },
  ];
  for (const item of cases) expect(profileLinks([item])).toBeNull();
});

test("rejects unsupported protocols, credentials and relative URLs", () => {
  for (const url of [
    "ftp://example.test/x",
    "mailto:x@example.test",
    "javascript:alert(1)",
    "data:text/plain,x",
    "https://user@example.test",
    "https://user:pass@example.test",
    "/relative",
    "https://",
  ]) {
    expect(profileLinks([{ label: "x", url }])).toBeNull();
  }
});

test("enforces label and URL length boundaries after trimming", () => {
  const prefix = "https://example.test/";
  const urlAtLimit = `${prefix}${"a".repeat(500 - prefix.length)}`;
  expect(urlAtLimit).toHaveLength(500);
  expect(profileLinks([{ label: "a".repeat(60), url: urlAtLimit }])).toHaveLength(1);
  expect(profileLinks([{ label: "a".repeat(61), url: urlAtLimit }])).toBeNull();
  expect(profileLinks([{ label: "x", url: `${urlAtLimit}a` }])).toBeNull();
  expect(profileLinks([{ label: ` ${"a".repeat(60)} `, url: ` ${urlAtLimit} ` }])).toHaveLength(1);
});

test("keeps only the label and url fields", () => {
  expect(profileLinks([{ label: "x", url: "https://example.test", icon: "star" }])).toEqual([
    { label: "x", url: "https://example.test" },
  ]);
});

test("reads stored links defensively", () => {
  const links = [{ label: "Bandcamp", url: "https://bandcamp.com/artist" }];
  expect(storedProfileLinks(JSON.stringify(links))).toEqual(links);
  for (const raw of ["", "not json", "null", "{}", '"text"', "42", JSON.stringify([{ label: "x", url: "ftp://x" }])]) {
    expect(storedProfileLinks(raw)).toEqual([]);
  }
});
