export const MAX_IMAGE_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 1024;

type Metadata = { error?: string; valid?: boolean; width?: number; height?: number };
export type ImageFrame = Metadata & { large?: Uint8Array; small?: Uint8Array };
type Header = Metadata & { largeBytes: number; smallBytes: number };

export function writeImageFrame({ large, small, ...metadata }: ImageFrame) {
  const header = Buffer.from(
    JSON.stringify({ ...metadata, largeBytes: large?.length ?? 0, smallBytes: small?.length ?? 0 })
  );
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(header.length);
  process.stdout.write(prefix);
  process.stdout.write(header);
  if (large) process.stdout.write(large);
  if (small) process.stdout.write(small);
}

export function decodeImageFrame(data: Buffer): ImageFrame {
  if (data.length < 4 || data.length > MAX_IMAGE_FRAME_BYTES) throw new Error("Invalid image frame size");
  const headerEnd = 4 + data.readUInt32BE(0);
  if (headerEnd <= 4 || headerEnd > 4 + MAX_HEADER_BYTES || headerEnd > data.length)
    throw new Error("Invalid image frame header");

  const { largeBytes, smallBytes, width, height, error, valid } = JSON.parse(
    data.toString("utf8", 4, headerEnd)
  ) as Header;
  if (
    !Number.isSafeInteger(largeBytes) ||
    !Number.isSafeInteger(smallBytes) ||
    largeBytes < 0 ||
    smallBytes < 0 ||
    headerEnd + largeBytes + smallBytes !== data.length
  ) {
    throw new Error("Invalid image frame payload lengths");
  }
  const smallAt = headerEnd + largeBytes;
  return {
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    ...(error !== undefined && { error }),
    ...(valid !== undefined && { valid }),
    ...(largeBytes && { large: data.subarray(headerEnd, smallAt) }),
    ...(smallBytes && { small: data.subarray(smallAt) }),
  };
}
