import { expect, test } from "bun:test";
import {
  artistTitle,
  fullTitle,
  journalTitle,
  releaseTitle,
  searchTitle,
  TITLES,
  tagTitle,
  titles,
  userTitle,
} from "./titles";

const tr = (key: string, params?: Record<string, string | number>) =>
  params
    ? `${key}(${Object.entries(params)
        .map(([name, value]) => `${name}=${value}`)
        .join(",")})`
    : key;

test("fullTitle appends the site name once", () => {
  expect(fullTitle("Home")).toBe("Home | Sonosphere");
  expect(fullTitle("Sonosphere")).toBe("Sonosphere");
  expect(fullTitle("Sonosphere - Track what you love")).toBe("Sonosphere - Track what you love");
});

test("titles exposes lazily translated title groups", () => {
  const calls: string[] = [];
  const t = titles((key) => {
    calls.push(key);
    return key;
  });
  expect(calls).toEqual([]);

  expect(t.TITLES.home).toBe("titleHome");
  expect(calls).toEqual(["titleHome"]);
  expect(Object.keys(t.TITLES)).toContain("profile");
  expect(t.ARTIST_TABS.tracks).toBe("artistTabTracks");
  expect(t.USER_TABS["listening-report"]).toBe("userTabReport");
});

test("titles composes artist, release, tag, search, user and journal titles", () => {
  const t = titles(tr);
  expect(t.artistTitle("A")).toBe("titleArtist(name=A)");
  expect(t.artistTitle("A", "albums")).toBe("titleSubpage(name=A,tab=artistTabAlbums)");
  expect(t.artistTitle("A", "bogus")).toBe("titleArtist(name=A)");
  expect(t.releaseTitle("R", "A")).toBe("titleRelease(title=R,artist=A)");
  expect(t.releaseTitle("R", "A", true)).toBe("titleWiki(title=titleRelease(title=R,artist=A))");
  expect(t.tagTitle("T")).toBe("titleTag(name=T)");
  expect(t.tagTitle("T", true)).toBe("titleWiki(title=titleTag(name=T))");
  expect(t.searchTitle("")).toBe("titleSearch");
  expect(t.searchTitle("q")).toBe("titleSearchFor(query=q)");
  expect(t.userTitle("u")).toBe("titleSubpage(name=u,tab=titleProfile)");
  expect(t.userTitle("u", "library")).toBe("titleSubpage(name=u,tab=userTabLibrary)");
  expect(t.userTitle("u", "bogus")).toBe("titleSubpage(name=u,tab=titleProfile)");
  expect(t.journalTitle("P", "u")).toBe("titleJournal(post=P,name=u)");
});

test("the exported titles render English names, tabs and wiki suffixes", () => {
  expect(TITLES.home).toBe("Home");
  expect(TITLES.guestHome).toBe("Sonosphere - Track what you love");

  expect(artistTitle("Radiohead")).toBe("Radiohead - Music, Albums & Tracks");
  expect(artistTitle("Radiohead", "albums")).toBe("Radiohead - Albums");
  expect(artistTitle("Radiohead", "wiki")).toBe("Radiohead - Biography");
  expect(artistTitle("Radiohead", "bogus")).toBe("Radiohead - Music, Albums & Tracks");

  expect(releaseTitle("OK Computer", "Radiohead")).toBe("OK Computer by Radiohead");
  expect(releaseTitle("Airbag", "Radiohead", true)).toBe("Airbag by Radiohead - Wiki");

  expect(tagTitle("shoegaze")).toBe("shoegaze Music");
  expect(tagTitle("shoegaze", true)).toBe("shoegaze Music - Wiki");

  expect(searchTitle("")).toBe("Search Music");
  expect(searchTitle("jazz")).toBe("Search for jazz");

  expect(userTitle("edi")).toBe("edi - Listener Profile");
  expect(userTitle("edi", "library")).toBe("edi - Music Library");
  expect(userTitle("edi", "listening-report")).toBe("edi - Listening Report");
  expect(userTitle("edi", "bogus")).toBe("edi - Listener Profile");

  expect(journalTitle("A post", "edi")).toBe("A post - edi’s Journal");
});
