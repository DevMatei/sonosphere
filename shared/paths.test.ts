import { expect, test } from "bun:test";
import {
  albumUrl,
  artistUrl,
  dec,
  enc,
  scrobbleAnchor,
  SHORT_KINDS,
  shortMusicUrl,
  shortUrl,
  shortUserUrl,
  tagUrl,
  trackUrl,
  userUrl,
} from "./paths";

test("enc escapes a path segment and uses plus for spaces", () => {
  expect(enc("Radiohead")).toBe("Radiohead");
  expect(enc("OK Computer")).toBe("OK+Computer");
  expect(enc("AC/DC")).toBe("AC%2FDC");
  expect(enc("Björk")).toBe("Bj%C3%B6rk");
  expect(enc("a?b&c=d")).toBe("a%3Fb%26c%3Dd");
  expect(enc("a#b")).toBe("a%23b");
  expect(enc("")).toBe("");
});

test("enc escapes literal percent and plus for a later decode", () => {
  expect(enc("100%")).toBe("100%2525");
  expect(enc("a+b")).toBe("a%252Bb");
  expect(dec(dec(enc("100% + louder")))).toBe("100% + louder");
});

test("dec decodes escapes and turns pluses into spaces", () => {
  expect(dec("OK+Computer")).toBe("OK Computer");
  expect(dec("AC%2FDC")).toBe("AC/DC");
  expect(dec("%E2%9C%93")).toBe("✓");
  expect(dec("a+b%20c")).toBe("a b c");
  expect(dec(undefined)).toBe("");
  expect(dec("")).toBe("");
});

test("dec leaves malformed escapes unchanged", () => {
  expect(dec("bad%")).toBe("bad%");
  expect(dec("%E0%A4%A")).toBe("%E0%A4%A");
});

test("builds encoded artist, album, track and tag paths", () => {
  expect(artistUrl("Björk")).toBe("/music/Bj%C3%B6rk");
  expect(artistUrl("AC/DC")).toBe("/music/AC%2FDC");
  expect(albumUrl("Radiohead", "OK Computer")).toBe("/music/Radiohead/OK+Computer");
  expect(albumUrl("AC/DC", "Back In Black")).toBe("/music/AC%2FDC/Back+In+Black");
  expect(trackUrl("Radiohead", "Airbag")).toBe("/music/Radiohead/_/Airbag");
  expect(trackUrl("A B", "C D")).toBe("/music/A+B/_/C+D");
  expect(tagUrl("shoegaze")).toBe("/tag/shoegaze");
  expect(tagUrl("post rock")).toBe("/tag/post+rock");
});

test("builds encoded user paths", () => {
  expect(userUrl("edi")).toBe("/user/edi");
  expect(userUrl("a b")).toBe("/user/a%20b");
  expect(userUrl("Björk")).toBe("/user/Bj%C3%B6rk");
});

test("builds scrobble anchors and short links", () => {
  expect(scrobbleAnchor(0)).toBe("scrobble-0");
  expect(scrobbleAnchor(7)).toBe("scrobble-7");
  expect(shortUrl("abc")).toBe("https://sonosp.here/abc");
  expect(shortMusicUrl("a", 1)).toBe("https://sonosp.here/a/1");
  expect(shortMusicUrl("r", 36)).toBe("https://sonosp.here/r/10");
  expect(shortMusicUrl("t", 1295)).toBe("https://sonosp.here/t/zz");
  expect(shortUserUrl(7)).toBe("https://sonosp.here/u/7");
  expect(shortUserUrl(36)).toBe("https://sonosp.here/u/10");
  expect(SHORT_KINDS).toEqual({ a: "artist", r: "album", t: "track" });
});
