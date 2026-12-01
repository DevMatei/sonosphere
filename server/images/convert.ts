import { stripWebpMetadata } from "./metadata";
import { IMAGE_EDGES } from "../../shared/images";
import { writeImageFrame } from "./frame";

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

const smallWebp = (input: Uint8Array) => webp(input, IMAGE_EDGES.small, 78);

async function convert(input: Uint8Array) {
  const large = await webp(input, IMAGE_EDGES.large, 82);
  const small = await smallWebp(input);
  const { width, height } = await new Image(large, OPTIONS).metadata();
  return {
    width,
    height,
    large,
    small,
  };
}

async function validateGif(input: Uint8Array) {
  if (input.length >= 10) {
    const header = new DataView(input.buffer);
    if (header.getUint16(6, true) * header.getUint16(8, true) > MAX_PIXELS)
      return { error: "ERR_IMAGE_TOO_MANY_PIXELS" };
  }
  // metadata() alone only reads headers. Decode the image with the usual pixel limit.
  await new Image(input, OPTIONS).resize(1, 1, { fit: "inside" }).png().bytes();
  return { valid: true };
}

if (import.meta.main) {
  try {
    const input = new Uint8Array(await Bun.stdin.arrayBuffer());
    if (process.argv[2] === "--validate-gif") {
      writeImageFrame(await validateGif(input));
    } else {
      const result = process.argv[2] === "--preview" ? { small: await smallWebp(input) } : await convert(input);
      writeImageFrame(result);
    }
  } catch (e) {
    const code = (e as { code?: string }).code ?? "ERR_IMAGE_DECODE_FAILED";
    writeImageFrame({ error: code });
  }
}
