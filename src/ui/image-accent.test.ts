import { afterEach, expect, test } from "bun:test";
import { imageAccents } from "./image-accent";

const globals = globalThis as unknown as Record<string, unknown>;
const original = {
  Image: globals.Image,
  document: globals.document,
};

type Pixels = (i: number) => [number, number, number, number];

class FakeImage {
  crossOrigin = "";
  src = "";
  decode = async () => {};
}

function fakeCanvas(read: (data: Uint8ClampedArray) => void, ctx: object | null = {}) {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  read(data);
  return {
    width: 0,
    height: 0,
    getContext: () =>
      ctx && {
        ...ctx,
        drawImage: () => {},
        getImageData: () => ({ data }),
      },
  };
}

function install(paint: Pixels, ctx: object | null = {}) {
  globals.Image = FakeImage;
  globals.document = {
    createElement: () =>
      fakeCanvas((data) => {
        for (let i = 0; i < data.length; i += 4) {
          const [r, g, b, a] = paint(i / 4);
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
          data[i + 3] = a;
        }
      }, ctx),
  };
}

afterEach(() => {
  globals.Image = original.Image;
  globals.document = original.document;
});

test("ranks the dominant color first and picks a distinct second color", async () => {
  install((i) => (i < 64 * 64 * 0.7 ? [255, 0, 0, 255] : [0, 0, 255, 255]));
  expect(await imageAccents("/cover.jpg")).toEqual(["#ff0000", "#0000ff"]);
});

test("skips transparent pixels and repeats a single color", async () => {
  install((i) => (i < 64 * 64 * 0.5 ? [10, 20, 30, 0] : [200, 100, 50, 255]));
  expect(await imageAccents("/cover.jpg")).toEqual(["#c86432", "#c86432"]);
});

test("rejects pictures without any visible color", async () => {
  install(() => [0, 0, 0, 0]);
  await expect(imageAccents("/empty.png")).rejects.toThrow("no visible colors");
});

test("rejects when the canvas cannot be read", async () => {
  install(() => [255, 0, 0, 255], null);
  await expect(imageAccents("/cover.jpg")).rejects.toThrow("could not read the picture");
});
