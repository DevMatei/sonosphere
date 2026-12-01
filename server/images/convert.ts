import { stripWebpMetadata } from "./metadata";
import { IMAGE_EDGES } from "../../shared/images";

const Image = Bun.Image;
Image.backend = "bun"; // Bun's bundled decoders, never system codecs

const MAX_PIXELS = 40_000_000;

const OPTIONS = { maxPixels: MAX_PIXELS, autoOrient: true };

function webp(input: Uint8Array, edge: number, quality: number) {
  return new Image(input, OPTIONS)
    .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
    .webp({ quality })
    .bytes()
    .then(stripWebpMetadata);
}

async function smallWebp(input: Uint8Array) {
  const small = await webp(input, IMAGE_EDGES.small, 78);
  return Buffer.from(small).toString("base64");
}

async function convert(input: Uint8Array) {
  const large = await webp(input, IMAGE_EDGES.large, 82);
  const small = await smallWebp(input);
  const { width, height } = await new Image(large, OPTIONS).metadata();
  return {
    width,
    height,
    large: Buffer.from(large).toString("base64"),
    small,
  };
}

if (import.meta.main) {
  try {
    const input = new Uint8Array(await Bun.stdin.arrayBuffer());
    if (process.argv[2] === "--validate-gif") {
      if (input.length >= 10) {
        const header = new DataView(input.buffer);
        if (header.getUint16(6, true) * header.getUint16(8, true) > MAX_PIXELS) {
          process.stdout.write(JSON.stringify({ error: "ERR_IMAGE_TOO_MANY_PIXELS" }));
          process.exit(0);
        }
      }
      // metadata() alone only reads headers. Decode the image with the usual pixel limit.
      await new Image(input, OPTIONS).resize(1, 1, { fit: "inside" }).png().bytes();
      process.stdout.write(JSON.stringify({ valid: true }));
    } else {
      const result = process.argv[2] === "--preview" ? { small: await smallWebp(input) } : await convert(input);
      process.stdout.write(JSON.stringify(result));
    }
  } catch (e) {
    const code = (e as { code?: string }).code ?? "ERR_IMAGE_DECODE_FAILED";
    process.stdout.write(JSON.stringify({ error: code }));
  }
}
