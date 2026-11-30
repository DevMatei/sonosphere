import { expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { card, type CardJob } from "./year-card";

async function artwork(color: string) {
  const canvas = createCanvas(20, 20);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 20, 20);
  return (await canvas.encode("png")).toString("base64");
}

const job: CardJob = {
  name: "ada",
  title: "2025 in music",
  plays: "12,345",
  playsLabel: "12,345 scrobbles",
  days: "230",
  daysLabel: "230 days",
  artistsLabel: "Top artists",
  tracksLabel: "Top tracks",
  artists: [],
  tracks: [],
};

test("an empty year card still produces a full-size PNG", async () => {
  const png = await card(job);

  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(png.readUInt32BE(16)).toBe(1080);
  expect(png.readUInt32BE(20)).toBe(1350);
});

test("top artists and tracks are drawn with their artwork and labels", async () => {
  const image = await artwork("#2438d6");
  const png = await card({
    ...job,
    artists: [
      { name: "Radio Head", plays: "120 plays", image },
      { name: "Blur", plays: "80 plays", image: null },
    ],
    tracks: [
      { title: "Airbag", artist: "Radio Head", plays: "20 plays", image },
      { title: "Song 2", artist: "Blur", plays: "18 plays", image },
    ],
  });

  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(png.length).toBeGreaterThan(10_000);
});

test("overlong names and missing artwork do not break the card", async () => {
  const png = await card({
    ...job,
    name: "a".repeat(400),
    title: "A very long year title ".repeat(20),
    artists: Array.from({ length: 5 }, (_, i) => ({
      name: `Artist ${i} ${"x".repeat(200)}`,
      plays: "1 play",
      image: null,
    })),
    tracks: Array.from({ length: 5 }, (_, i) => ({
      title: `Track ${i} ${"y".repeat(200)}`,
      artist: "Artist",
      plays: "1 play",
      image: null,
    })),
  });

  expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
});
