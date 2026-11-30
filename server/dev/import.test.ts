import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as realFs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writer } from "./import.repo";

const dir = mkdtempSync(join(tmpdir(), "sonosphere-import-"));

const state = {
  calls: [] as string[],
  writes: [] as { path: string; data: string }[],
  queueChanged: 0,
  refreshes: 0,
  users: new Map<string, number>(),
  owners: [] as { userId: number; registeredAt: number }[],
  scrobbles: [] as unknown[],
  follow: [] as string[],
  marked: [] as string[],
};

function freshWriter() {
  const artists = new Map<string, number>();
  const albums = new Map<string, number>();
  const tracks = new Map<string, number>();
  const tags = new Map<string, number>();
  const albumArtist = new Map<number, number>();
  let next = 100;

  const id = (map: Map<string, number>, key: string) => {
    const found = map.get(key);
    if (found) return found;
    const value = next++;
    map.set(key, value);
    return value;
  };

  const writer = {
    artist: async (name: string) => id(artists, name),
    album: async (artistId: number, title: string) => {
      const key = `${artistId}:${title}`;
      const value = id(albums, key);
      albumArtist.set(value, artistId);
      return value;
    },
    track: async (artistId: number, title: string) => id(tracks, `${artistId}:${title}`),
    tag: async (name: string) => id(tags, name),
    albumArtist: async (albumId: number) => albumArtist.get(albumId),
    raiseBase: async (table: string, itemId: number, listeners: number, plays: number) => {
      state.calls.push(`base:${table}:${itemId}:${listeners}:${plays}`);
    },
    setTrackAlbum: async (trackId: number, albumId: number, onlyIfNone: boolean) => {
      state.calls.push(`track-album:${trackId}:${albumId}:${onlyIfNone}`);
    },
    setDuration: async (trackId: number, duration: number, onlyIfNone: boolean) => {
      state.calls.push(`duration:${trackId}:${duration}:${onlyIfNone}`);
    },
    setReleaseDate: async (albumId: number, date: string | null, onlyIfNone: boolean) => {
      state.calls.push(`release:${albumId}:${date}:${onlyIfNone}`);
    },
    addSimilar: async (artistId: number, similarId: number, score: number) => {
      state.calls.push(`similar:${artistId}:${similarId}:${score}`);
    },
    addTagging: async (tagId: number, type: string, itemId: number, weight: number, at: number) => {
      state.calls.push(`tagging:${tagId}:${type}:${itemId}:${weight}:${at}`);
    },
    addWiki: async (type: string, itemId: number, content: string, at: number) => {
      state.calls.push(`wiki:${type}:${itemId}:${content.length}:${at}`);
    },
    catalogueSizes: async () => ({
      artists: artists.size,
      albums: albums.size,
      tracks: tracks.size,
      tags: tags.size,
    }),
    addImage: async (data: Buffer, at: number) => {
      state.calls.push(`image:${data.length}:${at}`);
      return `image-${state.calls.length}`;
    },
    setImage: async (table: string, itemId: number, imageId: string) => {
      state.calls.push(`set-image:${table}:${itemId}:${imageId}`);
    },
    userId: async (name: string) => state.users.get(name),
    addUser: async (u: { usernameNorm: string }) => {
      const value = next++;
      state.users.set(u.usernameNorm, value);
      state.calls.push(`user:${u.usernameNorm}`);
      return value;
    },
    setRegistered: async (userId: number, registeredAt: number) => {
      state.owners.push({ userId, registeredAt });
    },
    setRealname: async (userId: number, realname: string) => {
      state.calls.push(`realname:${userId}:${realname}`);
    },
    addScrobble: async (userId: number, trackId: number, artistId: number, albumId: number | null, at: number) => {
      state.scrobbles.push({ userId, trackId, artistId, albumId, at });
      return 1;
    },
    addLoved: async (userId: number, trackId: number, at: number) => {
      state.calls.push(`loved:${userId}:${trackId}:${at}`);
      return 1;
    },
    addFollow: async (followerId: number, followeeId: number, at: number) => {
      state.follow.push(`${followerId}>${followeeId}:${at}`);
      return 1;
    },
    addPlaylist: async (userId: number, title: string, at: number) => {
      state.calls.push(`playlist:${userId}:${title}:${at}`);
      return true;
    },
    addObsession: async (userId: number, trackId: number, at: number) => {
      state.calls.push(`obsession:${userId}:${trackId}:${at}`);
      return true;
    },
    addTagShout: async (authorId: number, tagId: number, body: string, at: number) => {
      state.calls.push(`shout:${authorId}:${tagId}:${body.length}:${at}`);
    },
    addEvent: async (title: string, startsAt: number, at: number) => {
      state.calls.push(`event:${title}:${startsAt}:${at}`);
      return 55;
    },
    setEventText: async (eventId: number, field: string, value: string, overwrite: boolean) => {
      state.calls.push(`event-text:${eventId}:${field}:${value}:${overwrite}`);
    },
    setEventStart: async (eventId: number, startsAt: number) => {
      state.calls.push(`event-start:${eventId}:${startsAt}`);
    },
    addEventArtist: async (eventId: number, artistId: number, position: number) => {
      state.calls.push(`event-artist:${eventId}:${artistId}:${position}`);
    },
    addAttendance: async (eventId: number, userId: number, status: string, at: number) => {
      state.calls.push(`attendance:${eventId}:${userId}:${status}:${at}`);
    },
    markImported: async (summary: string) => {
      state.marked.push(summary);
    },
  };
  return writer as unknown as Writer;
}

mock.module("./import.repo", () => ({
  imported: async () => false,
  load: async <T>(fn: (w: Writer) => T) => fn(freshWriter()),
}));
mock.module("../recommend/repo", () => ({
  queueChanged: async () => {
    state.queueChanged++;
  },
}));
mock.module("../recommend/worker", () => ({
  refreshTaste: async () => {
    state.refreshes++;
    return false;
  },
}));
mock.module("node:fs", () => ({
  ...realFs,
  writeFileSync: (path: string, data: string) => {
    state.writes.push({ path: String(path), data: String(data) });
  },
}));

const { importPages } = await import("./import");

async function page(files: Record<string, string>) {
  const root = mkdtempSync(join(dir, "pages-"));
  for (const [name, html] of Object.entries(files)) await Bun.write(join(root, name), html);
  return root;
}

beforeEach(() => {
  state.calls = [];
  state.writes = [];
  state.queueChanged = 0;
  state.refreshes = 0;
  state.users = new Map();
  state.owners = [];
  state.scrobbles = [];
  state.follow = [];
  state.marked = [];
});

afterAll(() => {
  delete process.env.IMPORT_PASSWORD;
  rmSync(dir, { recursive: true, force: true });
});

test("a missing import folder is refused", async () => {
  await expect(importPages(join(dir, "absent"), () => {})).rejects.toThrow("Import folder not found");
});

test("a folder without recognised pages still records the import", async () => {
  const root = await page({
    "ignored.html": `<html><head><link rel="canonical" href="/music/Ignored"></head><body class="namespace--settings"></body></html>`,
    "not-html.txt": "ignored",
  });
  const printed: string[] = [];

  const result = await importPages(root, (line) => printed.push(line));

  expect(result.owner).toBe("");
  expect(result.stats.pages).toBeUndefined();
  expect(state.calls).toEqual([]);
  expect(state.marked).toHaveLength(1);
  expect(JSON.parse(state.marked[0]!)).toMatchObject({ dir: root, owner: "", stats: { artists: 0, albums: 0 } });
  expect(state.queueChanged).toBe(1);
  expect(state.refreshes).toBe(1);
  expect(printed[0]).toBe(`Imported ${root}`);
  expect(printed[1]).toStartWith("  0 artists");
});

test("an artist page imports its stats, picture, tags, wiki and similar artists", async () => {
  const root = await page({
    "artist.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/music/Glass+Harbor">
    </head><body class="namespace--music_artist_overview">
      <h1>Glass Harbor</h1>
      <ul>
        <li class="header-metadata-item"><h4>Listeners</h4><div class="header-metadata-display">1.2M</div></li>
        <li class="header-metadata-item"><h4>Scrobbles</h4><abbr title="3,456">3.4K</abbr></li>
      </ul>
      <ul class="tag"><li><a href="/tag/shoegaze">shoegaze</a></li><li><a href="/tag/dream+pop">dream pop</a></li></ul>
      <div class="wiki-block-inner-2"><p>Glass Harbor make long, slow songs that drift between the tides.</p></div>
      <div class="catalogue-overview-similar-artists-item"><a href="/music/Tide+Pool">Tide Pool</a></div>
    </body></html>`,
  });

  const result = await importPages(root, () => {});

  expect(result.owner).toBe("");
  expect(state.calls).toContain("base:artists:100:1200000:3456");
  expect(state.calls.some((call) => call.startsWith("tagging:102:artist:100:100:"))).toBe(true);
  expect(state.calls.some((call) => call.startsWith("tagging:103:artist:100:92:"))).toBe(true);
  expect(state.calls.some((call) => call.startsWith("wiki:artist:100:64:"))).toBe(true);
  expect(state.calls.some((call) => call.startsWith("similar:100:") && call.endsWith(":0.95"))).toBe(true);
  expect(result.stats).toMatchObject({ pages: 1, artists: 2 });
});

test("an album page imports its ordered tracklist, picture and release date", async () => {
  const root = await page({
    "album.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/music/Glass+Harbor/Tides">
    </head><body class="namespace--music_album_overview">
      <div class="album-overview-cover-art"><img src="./cover.jpg"></div>
      <table>
        <tr class="chartlist-row">
          <td class="chartlist-index">2</td>
          <td class="chartlist-name"><a href="/music/Glass+Harbor/_/Echoes">Echoes</a></td>
          <td class="chartlist-duration">4:05</td>
        </tr>
        <tr class="chartlist-row">
          <td class="chartlist-index">1</td>
          <td class="chartlist-name"><a href="/music/Glass+Harbor/_/First+Light">First Light</a></td>
          <td class="chartlist-duration">1:02:03</td>
        </tr>
      </table>
      <dl class="catalogue-metadata"><dt>Release date</dt><dd>3 January 2024</dd></dl>
    </body></html>`,
    "cover.jpg": "not really a jpeg",
  });

  await importPages(root, () => {});

  expect(state.calls).toContain("duration:102:245:true");
  expect(state.calls).toContain("duration:103:3723:true");
  expect(state.calls).toContain("release:101:2024-01-03:false");
  expect(state.calls.some((call) => call.startsWith("image:"))).toBe(true);
  expect(state.calls).toContain("set-image:albums:101:image-1");
  expect(state.calls).toContain("base:albums:101:0:0");
});

test("a user page creates the owner, imports plays and writes the login note", async () => {
  process.env.IMPORT_PASSWORD = "correct horse";
  const root = await page({
    "user.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/user/Alice">
    </head><body class="namespace--user_overview">
      <div class="header-scrobble-since">scrobbling since 3 Jan 2015</div>
      <div class="header-title-display-name">Alice Real</div>
      <div class="header-avatar"><img src="./avatar.png"></div>
      <table>
        <tr class="chartlist-row" data-timestamp="1700000000">
          <td><a class="chartlist-name" href="/music/Glass+Harbor/_/Echoes">Echoes</a></td>
          <td><a class="cover-art" href="/music/Glass+Harbor/Tides"></a></td>
          <td><a data-track-url="/music/Glass+Harbor/_/Echoes" data-track-name="Echoes" data-artist-name="Glass Harbor"></a></td>
        </tr>
      </table>
    </body></html>`,
    "avatar.png": "avatar",
  });

  const result = await importPages(root, () => {});

  expect(result.owner).toBe("Alice");
  expect(state.users.get("alice")).toBe(100);
  expect(state.owners).toEqual([{ userId: 100, registeredAt: new Date(2015, 0, 3, 12).getTime() / 1000 }]);
  expect(state.calls).toContain("realname:100:Alice Real");
  expect(state.calls.some((call) => call.startsWith("set-image:users:100:"))).toBe(true);
  expect(state.scrobbles).toEqual([{ userId: 100, trackId: 102, artistId: 101, albumId: 103, at: 1700000000 }]);
  expect(result.stats).toMatchObject({ account: 1, scrobbles: 1, pages: 1 });

  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]!.path).toBe("data/dev-login.txt");
  expect(state.writes[0]!.data).toContain("username: Alice");
  expect(state.writes[0]!.data).toContain("password: correct horse");
});

test("following, playlists and earworms from the owner's pages are imported", async () => {
  const root = await page({
    "following.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/user/Alice">
    </head><body class="namespace--user_following">
      <div class="user-list-item"><a class="user-list-link" href="/user/Bob">Bob</a></div>
      <div class="user-list-item"><a class="user-list-link" href="/user/Alice">Alice</a></div>
    </body></html>`,
    "playlists.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/user/Alice">
    </head><body class="namespace--user_playlists_overview">
      <h3 class="playlisting-playlists-item-name">Rainy Days</h3>
    </body></html>`,
    "obsessions.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/user/Alice">
    </head><body class="namespace--user_obsessions_overview">
      <li class="obsession-history-item">
        <div class="obsession-history-item-artist">Glass Harbor</div>
        <div class="obsession-history-item-heading">Echoes</div>
        <div class="obsession-history-item-date">3 Jan 2024</div>
      </li>
    </body></html>`,
  });

  const result = await importPages(root, () => {});

  expect(result.owner).toBe("Alice");
  expect(state.users.get("alice")).toBe(100);
  expect(state.users.get("bob")).toBe(101);
  expect(state.follow).toHaveLength(1);
  expect(state.follow[0]).toStartWith("100>101:");
  expect(state.calls.some((call) => call.startsWith("playlist:100:Rainy Days:"))).toBe(true);
  expect(state.calls.some((call) => call.startsWith("obsession:100:"))).toBe(true);
  expect(result.stats).toMatchObject({ follows: 1, "playlists (title only)": 1, obsessions: 1 });
});

test("an event page and its attendance list import the show", async () => {
  const root = await page({
    "event.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/event/12345">
    </head><body class="namespace--events_event_overview">
      <h1>Harbor Night</h1>
      <div itemprop="startDate" content="2024-05-01">8:00pm</div>
      <div itemprop="location"><span itemprop="name">The Hall</span></div>
      <div itemprop="addressLocality">Harbor City</div>
      <div itemprop="addressCountry">DE</div>
      <div class="qa-event-link"><a href="https://tickets.example/123">Tickets</a></div>
      <div class="qa-event-description"><p>A long night of slow music by the water.</p></div>
      <div itemprop="performer"><a class="link-block-target" href="/music/Glass+Harbor">Glass Harbor</a></div>
    </body></html>`,
    "attendance.html": `<!doctype html><html><head>
      <link rel="canonical" href="https://www.last.fm/event/12345/attendance/going">
    </head><body class="namespace--events_event_attendance_going">
      <div class="user-list-item"><a class="user-list-link" href="/user/Bob">Bob</a></div>
    </body></html>`,
  });

  const result = await importPages(root, () => {});

  const start = new Date(2024, 4, 1).getTime() / 1000 + 20 * 3600;
  expect(state.calls.some((call) => call.startsWith(`event:Harbor Night:${start}:`))).toBe(true);
  expect(state.calls).toContain(`event-start:55:${start}`);
  expect(state.calls).toContain("event-text:55:venue:The Hall:false");
  expect(state.calls).toContain("event-text:55:city:Harbor City:false");
  expect(state.calls).toContain("event-text:55:country:DE:false");
  expect(state.calls).toContain("event-text:55:url:https://tickets.example/123:false");
  expect(
    state.calls.some((call) => call.startsWith("event-text:55:description:A long night") && call.endsWith(":true"))
  ).toBe(true);
  expect(state.calls).toContain("event-artist:55:100:0");
  expect(state.calls.some((call) => call.startsWith("attendance:55:") && call.includes(":going:"))).toBe(true);
  expect(result.stats).toMatchObject({ events: 1, "event attendances": 1 });
});
