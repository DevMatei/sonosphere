import { join } from "node:path";
import { fail } from "../http";
import type { ErrorKey } from "../i18n";
import { IMAGE_EDGES } from "../../shared/images";
import { decodeImageFrame, MAX_IMAGE_FRAME_BYTES, type ImageFrame } from "./frame";

export type Converted = { width: number; height: number; large: Uint8Array; small: Uint8Array };

export function sniff(b: Uint8Array): "jpeg" | "png" | "webp" | "gif" | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61))) return "gif";
  return null;
}

const SCRIPT = join(import.meta.dir, "convert.ts");
const TIME_LIMIT_MS = 30_000;
const MAX_RUNNING = 2;
const MAX_WAITING = 8;
const PROCESSING_FAILED = "pictureProcessingFailed";

const REASONS: Record<string, ErrorKey> = {
  ERR_IMAGE_TOO_MANY_PIXELS: "imageTooManyPixels",
  ERR_IMAGE_UNKNOWN_FORMAT: "uploadPngJpegWebpGif",
  ERR_IMAGE_FORMAT_UNSUPPORTED: "uploadPngJpegWebpGif",
};

let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(job: () => Promise<T>): Promise<T> {
  if (running < MAX_RUNNING) running++;
  else {
    if (waiting.length >= MAX_WAITING) return fail(503, "pictureProcessingFailed");
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await job();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

// Decoders are a classic way in for malicious files, so decoding runs in a separate process with no environment.
async function runChild(input: Uint8Array, mode: "full" | "preview" | "validate-gif"): Promise<ImageFrame> {
  const cmd = [process.execPath, "--no-env-file", SCRIPT];
  if (mode !== "full") cmd.push(`--${mode}`);
  const child = Bun.spawn(cmd, {
    stdin: input,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", HOME: "/tmp" },
    timeout: TIME_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  const output = async () => {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of child.stdout) {
      bytes += chunk.byteLength;
      if (bytes > MAX_IMAGE_FRAME_BYTES) {
        child.kill("SIGKILL");
        return null;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, bytes);
  };
  const [data, err, code] = await Promise.all([output(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0 || !data?.length) {
    console.error("image conversion failed:", code, err.trim().slice(0, 300));
    return fail(500, PROCESSING_FAILED);
  }
  try {
    return decodeImageFrame(data);
  } catch {
    return fail(500, PROCESSING_FAILED);
  }
}

const isWebp = (data: Uint8Array | undefined): data is Uint8Array => !!data && sniff(data) === "webp";
const isEdge = (n: number | undefined): n is number =>
  n !== undefined && Number.isInteger(n) && n > 0 && n <= IMAGE_EDGES.large;

async function processImage(input: Uint8Array, preview: boolean): Promise<ImageFrame & { small: Uint8Array }> {
  if (!sniff(input)) fail(400, "uploadPngJpegWebpGif");
  const out = await slot(() => runChild(input, preview ? "preview" : "full"));
  if (out.error) fail(400, REASONS[out.error] ?? "fileNotAnImage");
  if (!isWebp(out.small)) return fail(500, PROCESSING_FAILED);
  return { ...out, small: out.small };
}

export async function convert(input: Uint8Array): Promise<Converted> {
  const out = await processImage(input, false);
  if (!isEdge(out.width) || !isEdge(out.height) || !isWebp(out.large)) return fail(500, PROCESSING_FAILED);
  return {
    width: out.width,
    height: out.height,
    large: out.large,
    small: out.small,
  };
}

export async function convertPreview(input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return Uint8Array.from((await processImage(input, true)).small);
}

export async function validateGif(input: Uint8Array): Promise<void> {
  if (sniff(input) !== "gif") fail(400, "fileNotAnImage");
  const out = await slot(() => runChild(input, "validate-gif"));
  if (out.error) fail(400, REASONS[out.error] ?? "fileNotAnImage");
  if (!out.valid) fail(500, PROCESSING_FAILED);
}
