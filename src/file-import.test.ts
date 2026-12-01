import { expect, test } from "bun:test";
import { parseImportFile } from "./file-import";
import { MAX_IMPORT_FILE_BYTES } from "./import-zip";

const extended = {
  ts: "2024-01-02T12:34:56.500Z",
  ms_played: 30_500,
  master_metadata_album_artist_name: "Artist",
  master_metadata_track_name: "Track",
  master_metadata_album_album_name: "Album",
  skipped: true,
  ip_addr: "192.0.2.1",
};

const standard = { endTime: "2024-01-02 12:35", artistName: "Artist", trackName: "Track", msPlayed: 30_000 };
const row = { artist: "Artist", track: "Track", album: "Album", timestamp: Date.parse("2024-01-02T12:34:26Z") / 1000 };
const standardRow = { ...row, album: "", timestamp: Date.parse("2024-01-02T12:34:30Z") / 1000 };

function zip(entries: [name: string, text: string, declaredSize?: number][]) {
  const localFiles = [];
  const directory = [];
  let offset = 0;
  for (const [path, text, declaredSize] of entries) {
    const name = Buffer.from(path);
    const body = Buffer.from(text);
    const compressed = Bun.deflateSync(body);
    const crc = Bun.hash.crc32(body);
    const size = declaredSize ?? body.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    localFiles.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return new File([...localFiles, central, end], "export.zip");
}

test("imports a top-level loved list from a neutral filename", async () => {
  const file = new File([JSON.stringify({ loved: [row] })], "export.json");
  expect(await parseImportFile(file)).toEqual({ kind: "loved", rows: [row] });
});

test("keeps scrobble wrapper precedence when a loved list is also present", async () => {
  const file = new File([JSON.stringify({ scrobbles: [row], loved: [standardRow] })], "export.json");
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", rows: [row] });
});

test("recognizes renamed Spotify history and keeps only valid music plays of at least 30 seconds", async () => {
  const history = [
    null,
    { ...extended, ts: "2024-02-31T12:34:56Z" },
    { ...extended, ms_played: 29_999 },
    { ...extended, ms_played: "30500" },
    { ...extended, spotify_episode_uri: "spotify:episode:example" },
    { ...extended, audiobook_title: "Book" },
    { ...extended, master_metadata_track_name: null },
    extended,
  ];
  const file = new File([JSON.stringify(history)], "history.json");
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", spotify: true, rows: [row] });
});

test("reads older Spotify history JSON with UTC timestamps", async () => {
  const invalid = { ...standard, endTime: "2024-01-02 24:00" };
  const file = new File([JSON.stringify([invalid, standard])], "history.json");
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", spotify: true, rows: [standardRow] });
});

test("combines split Spotify history and ignores unrelated or overlapping files", async () => {
  const file = zip([
    ["Spotify Extended Streaming History/Streaming_History_Audio_0.json", JSON.stringify([extended])],
    ["Streaming_History_Audio_2023-2024_1.json", JSON.stringify([{ ...extended, master_metadata_track_name: "Next" }])],
    ["Spotify Account Data/StreamingHistory_music_0.json", JSON.stringify([standard])],
    ["Userdata.json", "unused", 0xffffffff],
  ]);
  const parsed = await parseImportFile(file);
  expect(parsed).toEqual({ kind: "scrobbles", spotify: true, rows: [row, { ...row, track: "Next" }] });
  expect(await parseImportFile(file)).toEqual(parsed);
});

test("reads Spotify Account Data ZIPs and ignores podcast exports", async () => {
  const file = zip([
    ["Spotify Account Data/StreamingHistory_music_0.json", JSON.stringify([standard])],
    ["Spotify Account Data/StreamingHistory_podcast_0.json", "unused", 0xffffffff],
  ]);
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", spotify: true, rows: [standardRow] });
});

test("falls back to standard Spotify history when extended history has no eligible plays", async () => {
  const file = zip([
    ["Streaming_History_Audio_0.json", "[]"],
    ["Streaming_History_Audio_1.json", JSON.stringify([{ ...extended, ms_played: 29_999 }])],
    ["StreamingHistory_music_0.json", JSON.stringify([standard])],
  ]);
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", spotify: true, rows: [standardRow] });
});

test("rejects malformed and oversized Spotify history without returning a partial import", async () => {
  const name = "Streaming_History_Audio_0.json";
  const good = JSON.stringify([extended]);
  const partial = zip([
    [name, good],
    ["Streaming_History_Audio_1.json", "["],
  ]);
  await expect(parseImportFile(partial)).rejects.toThrow("valid JSON");
  await expect(parseImportFile(zip([[name, good, 1]]))).rejects.toThrow("damaged");
  await expect(parseImportFile(zip([[name, good, 0xffffffff]]))).rejects.toThrow("too large");
  await expect(parseImportFile(new File(["[]"], name))).rejects.toThrow("at least 30 seconds");
});

test("keeps ListenBrainz feedback and recording IDs after the listens", async () => {
  const recordingMbid = "12345678-1234-1234-1234-123456789abc";
  const file = zip([
    ["feedback.jsonl", JSON.stringify({ recording_mbid: recordingMbid, score: 1 })],
    [
      "listens/2024-01.jsonl",
      JSON.stringify({
        listened_at: row.timestamp,
        track_metadata: { artist_name: "Artist", track_name: "Track", release_name: "Album" },
        mbid_mapping: { recording_mbid: recordingMbid },
      }),
    ],
    ["user.json", JSON.stringify({ username: "listener" })],
  ]);
  const { timestamp, ...names } = row;
  expect(await parseImportFile(file)).toEqual({
    kind: "listenbrainz",
    username: "listener",
    rows: [
      { ...names, timestamp, recordingMbid },
      { ...names, recordingMbid, score: 1 },
    ],
  });
});

test("preserves CSV and Last.fm JSON imports", async () => {
  const csv = new File([`artist,album,track,timestamp\nArtist,Album,Track,${row.timestamp}\n`], "history.csv");
  const lastfm = new File(
    [
      JSON.stringify({
        lovedtracks: { track: [{ artist: { name: "Artist" }, name: "Track", date: { uts: row.timestamp } }] },
      }),
    ],
    "tracks.json"
  );
  expect(await parseImportFile(csv)).toEqual({ kind: "scrobbles", rows: [row] });
  expect(await parseImportFile(lastfm)).toEqual({ kind: "loved", rows: [{ ...row, album: "" }] });
});

test("reads headerless CSV with blank lines, quoted fields and a final row without a newline", async () => {
  const file = new File(
    [
      `\r\n"Artist, Jr.",Album,"Track ""one""\r\ncontinued",${row.timestamp}\r\n,,,\r\nArtist,Album,Track,${row.timestamp}`,
    ],
    "history.csv"
  );
  expect(await parseImportFile(file)).toEqual({
    kind: "scrobbles",
    rows: [{ ...row, artist: "Artist, Jr.", track: 'Track "one"\r\ncontinued' }, row],
  });
});

test("rejects CSV with an unclosed quoted field after a valid row", async () => {
  const file = new File([`Artist,Album,Track,${row.timestamp}\n"unfinished`], "history.csv");
  await expect(parseImportFile(file)).rejects.toThrow("valid CSV");
});

test("reads nested Last.fm pages in order and skips now-playing and incomplete entries", async () => {
  const pages = [
    { recenttracks: { track: [{ ...row, "@attr": { nowplaying: "true" } }, row] } },
    [null, { artist: "Artist" }, { track: [{ ...row, track: "Next" }] }],
  ];
  const file = new File([`\n ${JSON.stringify(pages)}`], "history.txt");
  expect(await parseImportFile(file)).toEqual({
    kind: "scrobbles",
    rows: [row, { ...row, track: "Next" }],
  });
});

test("reads legacy headerless CSV with escaped quotes and mixed line endings", async () => {
  const csv = new File(
    [
      `"Artist, 名","Album\r\nSide B","Track ""Live""",${row.timestamp}\r\n , , , \rArtist,,Pre"Mid"Post\nArtist,,Track`,
    ],
    "history.csv"
  );
  expect(await parseImportFile(csv)).toEqual({
    kind: "scrobbles",
    rows: [
      { ...row, artist: "Artist, 名", album: "Album\r\nSide B", track: 'Track "Live"' },
      { ...row, album: "", track: "PreMidPost", timestamp: undefined },
      { ...row, album: "", timestamp: undefined },
    ],
  });
});

test("rejects CSV with an unclosed quoted field after a valid record", async () => {
  const csv = new File(['Artist,Album,Track\nArtist,Album,"Unclosed ""quote""'], "history.csv");
  await expect(parseImportFile(csv)).rejects.toThrow("valid CSV");
});

test("rejects oversized plain imports before reading them", async () => {
  let read = false;
  const file = {
    name: "history.csv",
    size: MAX_IMPORT_FILE_BYTES + 1,
    text: async () => {
      read = true;
      return "";
    },
  } as File;
  await expect(parseImportFile(file)).rejects.toThrow("too large");
  expect(read).toBe(false);
});

test("keeps generic JSON with duration and its own timestamp", async () => {
  const { artistName, trackName, msPlayed } = standard;
  const { album, timestamp } = row;
  const file = new File([JSON.stringify([{ artistName, trackName, msPlayed, album, timestamp }])], "history.json");
  expect(await parseImportFile(file)).toEqual({ kind: "scrobbles", rows: [row] });
});
