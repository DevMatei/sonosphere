import { expect, test } from "bun:test";
import { t } from "./i18n";
import { parseListenBrainzExport } from "./listenbrainz-import";

const name = (value: string) => new File([value], "unused.json");

const mbid = "12345678-1234-1234-1234-123456789abc";
const otherMbid = "abcdefab-1234-1234-1234-123456789abc";

function listen(overrides: Record<string, unknown> = {}) {
  return {
    listened_at: 1_700_000_000,
    track_metadata: {
      artist_name: " Artist ",
      track_name: " Track ",
      release_name: " Album ",
      mbid_mapping: { recording_mbid: mbid },
      additional_info: {},
    },
    ...overrides,
  };
}

test("collects listens from month files in filename order", async () => {
  const later = new File(
    [
      JSON.stringify({
        listened_at: 1_700_000_100,
        track_metadata: { artist_name: "Later", track_name: "Song" },
      }),
    ],
    "listens/2024-02.jsonl"
  );
  const earlier = new File(
    [
      JSON.stringify({
        listened_at: 1_700_000_000,
        track_metadata: { artist_name: "Earlier", track_name: "Song", release_name: "Album" },
      }),
    ],
    "listens/2024-01.jsonl"
  );
  expect(await parseListenBrainzExport([later, earlier])).toEqual({
    username: null,
    listens: [
      { artist: "Earlier", track: "Song", album: "Album", timestamp: 1_700_000_000 },
      { artist: "Later", track: "Song", album: "", timestamp: 1_700_000_100 },
    ],
    feedback: [],
  });
});

test("keeps feedback after the listens and borrows the names from the matching recording", async () => {
  const files = [
    new File([JSON.stringify({ username: "  listener  " })], "user.json"),
    new File(
      [
        [
          JSON.stringify({
            listened_at: 1_700_000_000,
            track_metadata: { artist_name: "Artist", track_name: "Song", release_name: "Album" },
            mbid_mapping: { recording_mbid: mbid.toUpperCase() },
          }),
          JSON.stringify({
            listened_at: 1_700_000_001,
            track_metadata: {
              artist_name: "Artist",
              track_name: "Other",
              additional_info: { recording_mbid: otherMbid },
            },
          }),
        ].join("\n"),
      ],
      "listens/2024-01.jsonl"
    ),
    new File(
      [
        [
          JSON.stringify({ recording_mbid: mbid, score: 1, created: 1_700_000_500 }),
          JSON.stringify({ recording_mbid: otherMbid, score: -1 }),
          JSON.stringify({ recording_mbid: mbid, score: 0 }),
          JSON.stringify({ recording_mbid: "not a uuid", score: 1 }),
        ].join("\n"),
      ],
      "feedback.jsonl"
    ),
  ];
  expect(await parseListenBrainzExport(files)).toEqual({
    username: "listener",
    listens: [
      { artist: "Artist", track: "Song", album: "Album", timestamp: 1_700_000_000, recordingMbid: mbid },
      { artist: "Artist", track: "Other", album: "", timestamp: 1_700_000_001, recordingMbid: otherMbid },
    ],
    feedback: [
      { artist: "Artist", track: "Song", album: "Album", recordingMbid: mbid, score: 1, timestamp: 1_700_000_500 },
      { artist: "Artist", track: "Other", album: "", recordingMbid: otherMbid, score: -1 },
    ],
  });
});

test("ignores broken lines and rows without an artist or track", async () => {
  const file = new File(
    [
      [
        "{not json",
        "",
        "   ",
        JSON.stringify({ listened_at: 1_700_000_000, track_metadata: { artist_name: "Artist" } }),
        JSON.stringify({ listened_at: 1_700_000_000, track_metadata: { track_name: "Song" } }),
        JSON.stringify(listen()),
      ].join("\n"),
    ],
    "listens/2024-01.jsonl"
  );
  const result = await parseListenBrainzExport([file]);
  expect(result?.listens).toHaveLength(1);
  expect(result?.listens[0]?.artist).toBe("Artist");
});

test("falls back to inserted_at and root MBID mappings and drops invalid timestamps", async () => {
  const result = await parseListenBrainzExport([
    new File(
      [
        [
          JSON.stringify({
            listened_at: "0",
            inserted_at: 1_700_000_200,
            track_metadata: { artist_name: "Artist", track_name: "Song" },
            mbid_mapping: { recording_mbid: mbid },
          }),
          JSON.stringify({
            track_metadata: { artist_name: "Artist", track_name: "Song" },
          }),
        ].join("\n"),
      ],
      "listens/2024-01.jsonl"
    ),
  ]);
  expect(result?.listens).toEqual([
    { artist: "Artist", track: "Song", album: "", timestamp: 1_700_000_200, recordingMbid: mbid },
    { artist: "Artist", track: "Song", album: "" },
  ]);
});

test("returns null when no ListenBrainz file is present", async () => {
  expect(await parseListenBrainzExport([name("{}"), new File(["{}"], "user.json")])).toBeNull();
});

test("rejects an export with files but no usable rows", async () => {
  await expect(parseListenBrainzExport([new File([""], "listens/2024-01.jsonl")])).rejects.toThrow(t("player.lbEmpty"));
  await expect(
    parseListenBrainzExport([new File([JSON.stringify({ recording_mbid: mbid, score: 2 })], "feedback.jsonl")])
  ).rejects.toThrow(t("player.lbEmpty"));
});

test("ignores a missing or malformed user file", async () => {
  const listens = new File([JSON.stringify(listen())], "listens/2024-01.jsonl");
  expect((await parseListenBrainzExport([listens]))?.username).toBeNull();
  expect((await parseListenBrainzExport([listens, new File(["{oops"], "user.json")]))?.username).toBeNull();
  expect(
    (await parseListenBrainzExport([listens, new File([JSON.stringify({ username: 7 })], "user.json")]))?.username
  ).toBeNull();
  expect(
    (await parseListenBrainzExport([listens, new File([JSON.stringify({ username: "  " })], "user.json")]))?.username
  ).toBeNull();
});
