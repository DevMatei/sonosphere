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

test("a rejected replacement cannot upload rows from the previous preview", async () => {
  await send(file(JSON.stringify([standard])));
  await send(file("["));
  expect(messages.at(-1)).toHaveProperty("error");
  messages.length = 0;
  await send({ chunk: 0 });
  expect(messages).toEqual([{ rows: [] }]);
});

test("chunk requests with no parsed rows return an empty list", async () => {
  await send({ chunk: 0 });
  expect(messages).toEqual([{ rows: [] }]);
});
