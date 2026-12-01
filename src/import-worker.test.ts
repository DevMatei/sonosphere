import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { ImportWorkerReply, ImportWorkerRequest } from "../shared/import-worker";
import type { ImportRow } from "../shared/imports";

const messages: ImportWorkerReply[] = [];
const post = spyOn(globalThis, "postMessage").mockImplementation((message: unknown) => {
  messages.push(message as ImportWorkerReply);
});

await import("./import-worker");

const onmessage = (globalThis as typeof globalThis & { onmessage?: (event: MessageEvent) => Promise<void> }).onmessage!;

const row: ImportRow = {
  artist: "Artist",
  track: "Track",
  album: "Album",
  timestamp: Date.parse("2024-01-02T12:34:30Z") / 1000,
};

const standard = {
  endTime: "2024-01-02 12:35",
  artistName: "Artist",
  trackName: "Track",
  msPlayed: 30_000,
};

function send(data: ImportWorkerRequest) {
  return onmessage({ data } as MessageEvent);
}

function file(text: string, name = "history.json") {
  return { file: new File([text], "source.json"), name, locale: "en" as const };
}

beforeEach(() => {
  messages.length = 0;
});

afterAll(() => {
  post.mockRestore();
});

test("parses an upload in the worker and returns a preview with a sample", async () => {
  await send(file(JSON.stringify([standard])));
  expect(messages).toEqual([
    {
      preview: {
        kind: "scrobbles",
        spotify: true,
        total: 1,
        sample: [{ ...row, album: "" }],
        dates: { earliest: row.timestamp, latest: row.timestamp, missing: 0, outside: 0 },
      },
    },
  ]);
});

test("serves parsed rows in chunks after a preview", async () => {
  const listens = Array.from({ length: 3 }, (_, i) => ({ ...standard, trackName: `Track ${i}` }));
  await send(file(JSON.stringify(listens)));
  const preview = messages.at(-1);
  expect(preview && "preview" in preview ? preview.preview.total : 0).toBe(3);

  messages.length = 0;
  await send({ chunk: 0 });
  const rows = messages[0];
  expect(rows && "rows" in rows ? rows.rows.map((r) => r.track) : []).toEqual(["Track 0", "Track 1", "Track 2"]);

  messages.length = 0;
  await send({ chunk: 1 });
  expect(messages).toEqual([{ rows: [] }]);
});

test("a new upload replaces the previous rows", async () => {
  await send(file(JSON.stringify([standard])));
  messages.length = 0;
  await send(file(JSON.stringify([{ ...standard, trackName: "Second" }])));
  messages.length = 0;
  await send({ chunk: 0 });
  expect(messages).toEqual([
    {
      rows: [
        {
          artist: "Artist",
          track: "Second",
          album: "",
          timestamp: row.timestamp,
        },
      ],
    },
  ]);
});

test("returns a readable error for a broken upload", async () => {
  await send(file("["));
  expect(messages).toHaveLength(1);
  const reply = messages[0];
  expect(reply && "error" in reply ? reply.error : "").toContain("JSON");
});

test("an upload with no eligible plays is reported as an error", async () => {
  await send(file(JSON.stringify([{ ...standard, msPlayed: 1 }])));
  const reply = messages[0];
  expect(reply && "error" in reply ? reply.error.length : 0).toBeGreaterThan(0);
});

test("chunk requests before an upload return an empty list", async () => {
  await send({ chunk: 0 });
  expect(messages).toEqual([{ rows: [] }]);
});

test("corrects CSV mappings and timezone, then reports timestamp eligibility across the file", async () => {
  const request = file(
    [
      "Song,Band,When",
      "First,Artist,2024-01-02 14:34:30",
      "Explicit,Artist,2024-01-02T12:34:30Z",
      "Invalid,Artist,2024-02-31T12:34:30Z",
      "Old,Artist,1999-01-01",
      "Missing artist,,2024-01-01",
      "Early,Artist,2024-01-01T00:00:00Z",
      "Late,Artist,2099-01-01T00:00:00Z",
    ].join("\n"),
    "history.csv"
  );
  await send(request);
  expect(messages.at(-1)).toMatchObject({ preview: { csv: { columnCount: 3 } } });

  await send({
    ...request,
    csv: { header: true, mapping: { artist: 0, track: 0, album: -1, timestamp: 2 }, offset: "+02:00" },
  });
  expect(messages.at(-1)).toMatchObject({ preview: { total: 0, csv: { mappingValid: false } } });

  await send({
    ...request,
    csv: { header: true, mapping: { artist: 1, track: 0, album: -1, timestamp: 2 }, offset: "+02:00" },
  });
  expect(messages.at(-1)).toMatchObject({
    preview: {
      total: 6,
      csv: { mappingValid: true, missingNames: 1, rawSample: expect.any(Array) },
      dates: { earliest: Date.parse("2024-01-01T00:00:00Z") / 1000, latest: row.timestamp, missing: 1, outside: 2 },
    },
  });
  await send({ chunk: 0 });
  const reply = messages.at(-1);
  expect(reply && "rows" in reply ? reply.rows.slice(0, 3) : []).toEqual([
    { ...row, album: "", track: "First" },
    { ...row, album: "", track: "Explicit" },
    { ...row, album: "", track: "Invalid", timestamp: undefined },
  ]);
});
