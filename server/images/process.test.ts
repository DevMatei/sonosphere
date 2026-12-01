import { expect, mock, test } from "bun:test";

class HttpError extends Error {
  constructor(
    public status: number,
    public key: string
  ) {
    super(key);
  }
}

mock.module("../http", () => ({
  HttpError,
  fail: (status: number, key: string) => {
    throw new HttpError(status, key);
  },
  bad: (key: string) => {
    throw new HttpError(400, key);
  },
}));

const { convert, convertPreview, sniff, validateGif } = await import("./process");

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

const png = async (width: number, height: number) =>
  new Uint8Array(await new Bun.Image(PNG).resize(width, height).png().bytes());

test("recognises the supported picture formats", () => {
  expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
  expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
  expect(sniff(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("webp");
  expect(sniff(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]))).toBe("gif");
  expect(sniff(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("gif");
});

test("does not mistake other or truncated data for a picture", () => {
  expect(sniff(new Uint8Array())).toBeNull();
  expect(sniff(new Uint8Array([0x89, 0x50]))).toBeNull();
  expect(sniff(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x46]))).toBeNull();
  expect(sniff(new TextEncoder().encode("<html>nope</html>"))).toBeNull();
});

test("refuses data that is not a known picture format before starting a child process", async () => {
  await expect(convert(new TextEncoder().encode("not an image"))).rejects.toMatchObject({
    status: 400,
    key: "uploadPngJpegWebpGif",
  });
});

test("converts a picture in a child process and returns both WebP sizes", async () => {
  const input = await png(4, 2);

  const result = await convert(input);

  expect(result.width).toBe(4);
  expect(result.height).toBe(2);
  expect(sniff(result.large)).toBe("webp");
  expect(sniff(result.small)).toBe("webp");
  expect(result.large.length).toBeGreaterThan(0);
  expect(result.small.length).toBeGreaterThan(0);
}, 30_000);

test("surfaces a decode failure from the child process", async () => {
  const truncated = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  await expect(convert(truncated)).rejects.toMatchObject({ status: 400 });
  await expect(convertPreview(truncated)).rejects.toMatchObject({ status: 400 });
}, 30_000);

test("runs several conversions through a bounded number of slots", async () => {
  const input = await png(2, 2);
  const [first, preview, third] = await Promise.all([convert(input), convertPreview(input), convert(input)]);

  expect(first).toMatchObject({ width: 2, height: 2 });
  expect([...preview]).toEqual([...first.small]);
  expect(third).toEqual(first);
}, 30_000);

test("validates preserved GIF pixels without converting to WebP", async () => {
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  await expect(validateGif(gif)).resolves.toBeUndefined();
  await expect(validateGif(gif.subarray(0, 9))).rejects.toMatchObject({ status: 400 });
  const oversized = Buffer.from(gif);
  oversized.writeUInt16LE(10_000, 6);
  oversized.writeUInt16LE(10_000, 8);
  await expect(validateGif(oversized)).rejects.toMatchObject({ status: 400, key: "imageTooManyPixels" });
});
