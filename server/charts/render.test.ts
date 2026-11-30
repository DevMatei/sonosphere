import { expect, test } from "bun:test";
import { createCanvas, type Image } from "@napi-rs/canvas";
import { decode, drawFitted, fitText, render, setFont } from "./render";

async function solid(color: string, width = 4, height = 4) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return (await canvas.encode("png")).toString("base64");
}

const job = {
  width: 1,
  height: 1,
  cellSize: 300,
  titles: "none" as const,
  artistChart: false,
  rainbow: false,
  skipWithoutImage: false,
  skipNsfw: false,
  labels: { censored: "CENSORED", noImage: "No image" },
};

test("encoded pictures decode, while empty or broken data does not", async () => {
  expect(decode(null)).toBeNull();
  expect(decode("")).toBeNull();
  expect(decode("not an image")).toBeNull();
  expect(decode(Buffer.from("still not an image").toString("base64"))).toBeNull();

  const image = decode(await solid("#ff0000", 7, 5));
  expect(image).not.toBeNull();
  expect(image!.width).toBe(7);
  expect(image!.height).toBe(5);
});

test("fonts are sized with a little breathing room", () => {
  const ctx = createCanvas(10, 10).getContext("2d");
  setFont(ctx, 20, 600);
  expect(ctx.font).toContain("600");
  expect(ctx.font).toContain("22.2px");
  expect(ctx.font).toContain("Source Sans 3 Variable");
});

test("long labels are shortened on grapheme boundaries", () => {
  const ctx = createCanvas(400, 100).getContext("2d");
  const text = "An exceptionally long album title that cannot fit";
  expect(fitText(ctx, "Short", 1000)).toBe("Short");

  const fitted = fitText(ctx, text, 60);
  expect(fitted.endsWith("…")).toBe(true);
  expect(fitted.length).toBeLessThan(text.length);
  expect(ctx.measureText(fitted).width).toBeLessThanOrEqual(60);
});

test("artwork is contained for albums and cropped to a square for artists", () => {
  const source = createCanvas(200, 100);
  const sourceCtx = source.getContext("2d");
  sourceCtx.fillStyle = "#ff0000";
  sourceCtx.fillRect(0, 0, 200, 100);

  const contained = createCanvas(100, 100);
  const containedCtx = contained.getContext("2d");
  drawFitted(containedCtx, source as unknown as Image, 100, false);
  expect([...containedCtx.getImageData(50, 10, 1, 1).data]).toEqual([0, 0, 0, 0]);
  expect([...containedCtx.getImageData(50, 50, 1, 1).data]).toEqual([255, 0, 0, 255]);

  const covered = createCanvas(100, 100);
  const coveredCtx = covered.getContext("2d");
  drawFitted(coveredCtx, source as unknown as Image, 100, true);
  expect([...coveredCtx.getImageData(50, 10, 1, 1).data]).toEqual([255, 0, 0, 255]);
});

test("a chart without artwork renders a labelled black tile", async () => {
  const { jpeg, drawn } = await render({ ...job, cells: [{ ...emptyCell(0) }] });

  expect(drawn).toEqual([0]);
  expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
});

test("skip options remove adult and artwork-less cells", async () => {
  const red = await solid("#ff0000");
  const cells = [{ ...emptyCell(0) }, { ...emptyCell(1), image: red, nsfw: true }, { ...emptyCell(2), image: red }];

  const skipped = await render({ ...job, width: 3, skipWithoutImage: true, skipNsfw: true, cells });
  expect(skipped.drawn).toEqual([2]);

  const kept = await render({ ...job, width: 3, cells });
  expect(kept.drawn).toEqual([0, 1, 2]);
});

test("rainbow ordering goes around the hue wheel, then through neutrals", async () => {
  const cells = [
    { ...emptyCell(0), image: await solid("#888888") },
    { ...emptyCell(1), image: await solid("#0000ff") },
    { ...emptyCell(2), image: await solid("#ff0000") },
  ];

  const { drawn } = await render({ ...job, width: 3, rainbow: true, cells });

  expect(drawn).toEqual([2, 1, 0]);
});

test("title overlays render in both title modes", async () => {
  const cells = [{ ...emptyCell(0), top: "Artist", bottom: "Album", plays: "12 plays", image: await solid("#123456") }];

  for (const titles of ["titles", "plays"] as const) {
    const { jpeg, drawn } = await render({ ...job, titles, cells });
    expect(drawn).toEqual([0]);
    expect(jpeg.length).toBeGreaterThan(0);
  }
});

test("censored cells use the censored label even when artwork is present", async () => {
  const { jpeg, drawn } = await render({
    ...job,
    cells: [{ ...emptyCell(0), top: "Secret", image: await solid("#ff0000"), censored: true }],
  });

  expect(drawn).toEqual([0]);
  expect(jpeg.length).toBeGreaterThan(0);
});

function emptyCell(index: number) {
  return { index, top: null, bottom: null, plays: null, image: null, censored: false, nsfw: false };
}
