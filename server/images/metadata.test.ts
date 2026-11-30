import { expect, test } from "bun:test";
import { stripGifMetadata, stripWebpMetadata } from "./metadata";

const chunk = (kind: string, data: Uint8Array) => {
  const header = Buffer.alloc(8);
  header.write(kind, 0, "ascii");
  header.writeUInt32LE(data.length, 4);
  const padding = data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, Buffer.from(data), padding]);
};

const webp = (...chunks: Buffer[]) => {
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return new Uint8Array(Buffer.concat([header, body]));
};

const gifHeader = (packed = 0) => {
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "ascii");
  header.writeUInt16LE(2, 6);
  header.writeUInt16LE(2, 8);
  header[10] = packed;
  return header;
};

const gifExtensions = {
  control: Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00]),
  comment: Buffer.from([0x21, 0xfe, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00]),
  netscape: Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from("NETSCAPE2.0", "ascii"),
    Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]),
  ]),
  animexts: Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from("ANIMEXTS1.0", "ascii"),
    Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]),
  ]),
  otherApp: Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from("XMP DataXMP", "ascii"),
    Buffer.from([0x02, 0x41, 0x42, 0x00]),
  ]),
};

const frame = Buffer.from([0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0x00, 0x02, 0x02, 0x4c, 0x01, 0x00]);

test("removes WebP EXIF, XMP and colour-profile chunks while keeping image data", () => {
  const vp8x = chunk("VP8X", new Uint8Array([0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const input = webp(
    vp8x,
    chunk("ICCP", new Uint8Array([1, 2, 3])),
    chunk("VP8 ", new Uint8Array([4, 5, 6])),
    chunk("EXIF", new Uint8Array([7, 8])),
    chunk("XMP ", new Uint8Array([9]))
  );

  const output = Buffer.from(stripWebpMetadata(input));
  const kinds: string[] = [];
  for (let offset = 12; offset < output.length; ) {
    const kind = output.toString("ascii", offset, offset + 4);
    const size = output.readUInt32LE(offset + 4);
    kinds.push(kind);
    offset += 8 + size + (size & 1);
  }

  expect(kinds).toEqual(["VP8X", "VP8 "]);
  expect(output.readUInt32LE(4)).toBe(output.length - 8);
  expect(output[12 + 8]).toBe(0xd3);
  expect([...output.subarray(output.length - 4)]).toEqual([4, 5, 6, 0]);
});

test("keeps odd-sized WebP chunks and their padding byte", () => {
  const output = stripWebpMetadata(webp(chunk("VP8 ", new Uint8Array([1, 2, 3]))));
  expect(output.length).toBe(12 + 8 + 4);
  expect(output.at(-1)).toBe(0);
});

test("rejects a truncated WebP chunk", () => {
  const input = webp();
  const truncated = new Uint8Array([...input, ...chunk("VP8 ", new Uint8Array([1, 2, 3])).subarray(0, 9)]);
  expect(() => stripWebpMetadata(truncated)).toThrow("Truncated WebP chunk");
});

test("rejects trailing bytes that are not a whole WebP chunk", () => {
  const input = webp(chunk("VP8 ", new Uint8Array([1, 2])));
  expect(() => stripWebpMetadata(new Uint8Array([...input, 0]))).toThrow("Invalid WebP container");
});

test("keeps GIF control and loop extensions and drops comments and other metadata", () => {
  const globalTable = Buffer.alloc(6, 0xaa);
  const input = Buffer.concat([
    gifHeader(0x80),
    globalTable,
    gifExtensions.comment,
    gifExtensions.control,
    gifExtensions.otherApp,
    gifExtensions.netscape,
    frame,
    Buffer.from([0x3b]),
  ]);

  const output = Buffer.from(stripGifMetadata(input));
  const expected = Buffer.concat([
    gifHeader(0x80),
    globalTable,
    gifExtensions.control,
    gifExtensions.netscape,
    frame,
    Buffer.from([0x3b]),
  ]);
  expect(output.equals(expected)).toBe(true);
});

test("keeps ANIMEXTS loop extensions", () => {
  const output = stripGifMetadata(Buffer.concat([gifHeader(), gifExtensions.animexts, frame, Buffer.from([0x3b])]));
  expect(Buffer.from(output).includes(Buffer.from("ANIMEXTS1.0", "ascii"))).toBe(true);
});

test("removes an application extension that is not a recognised loop block", () => {
  const output = stripGifMetadata(Buffer.concat([gifHeader(), gifExtensions.otherApp, frame, Buffer.from([0x3b])]));
  expect(Buffer.from(output).includes(Buffer.from("XMP DataXMP", "ascii"))).toBe(false);
});

test("rejects malformed GIF input", () => {
  expect(() => stripGifMetadata(new Uint8Array(12))).toThrow("Truncated GIF header");
  expect(() => stripGifMetadata(Buffer.concat([gifHeader(), Buffer.from([0x21, 0xfe, 0x05, 0x41])]))).toThrow(
    "Truncated GIF block"
  );
  expect(() => stripGifMetadata(Buffer.concat([gifHeader(), Buffer.from([0x2c, 0, 0])]))).toThrow(
    "Truncated GIF frame"
  );
  expect(() => stripGifMetadata(Buffer.concat([gifHeader(), Buffer.from([0x99])]))).toThrow("Invalid GIF block");
  expect(() => stripGifMetadata(gifHeader())).toThrow("Missing GIF trailer");
});
