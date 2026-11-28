import { t } from "./i18n";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_IMPORT_FILE_BYTES = 128 * 1024 * 1024;

type Entry = { name: string; method: number; size: number; compressed: number; offset: number };

function directory(bytes: Uint8Array, view: DataView): Entry[] {
  let end = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
    if (view.getUint32(p, true) === EOCD && p + 22 + view.getUint16(p + 20, true) === bytes.length) {
      end = p;
      break;
    }
  }
  if (end < 0) throw new Error(t("player.importZipInvalid"));

  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const limit = p + view.getUint32(end + 12, true);
  if (limit > end) throw new Error(t("player.importZipInvalid"));

  const entries: Entry[] = [];
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > limit || view.getUint32(p, true) !== CENTRAL) throw new Error(t("player.importZipInvalid"));
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > limit) throw new Error(t("player.importZipInvalid"));
    entries.push({
      name: decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen)),
      method: view.getUint16(p + 10, true),
      compressed: view.getUint32(p + 20, true),
      size: view.getUint32(p + 24, true),
      offset: view.getUint32(p + 42, true),
    });
    p = next;
  }
  return entries;
}

async function inflate(bytes: Uint8Array<ArrayBuffer>, method: number, size: number): Promise<Uint8Array> {
  if (method === 0) {
    if (bytes.length !== size) throw new Error(t("player.importZipInvalid"));
    return bytes;
  }
  if (method !== 8) throw new Error(t("player.importZipInvalid"));

  const output = new Uint8Array(size);
  let offset = 0;
  let consumed = 0;
  // Feed small chunks so the decoder can't buffer the whole expanded entry before the size check.
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const next = Math.min(consumed + 16 * 1024, bytes.length);
      if (next > consumed) controller.enqueue(bytes.subarray(consumed, next));
      consumed = next;
      if (consumed === bytes.length) controller.close();
    },
  });
  try {
    await input.pipeThrough(new DecompressionStream("deflate-raw")).pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          output.set(chunk, offset);
          offset += chunk.length;
        },
      })
    );
  } catch {
    throw new Error(t("player.importZipInvalid"));
  }
  if (offset !== size) throw new Error(t("player.importZipInvalid"));
  return output;
}

export async function openImportZip(file: File): Promise<Pick<File, "name" | "text">[]> {
  if (file.size > MAX_IMPORT_FILE_BYTES) throw new Error(t("player.importFileTooLarge"));
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder();
  let total = 0;

  return directory(bytes, view).map((entry) => ({
    name: entry.name,
    async text() {
      const { size, offset, compressed, method } = entry;
      if (size > MAX_ENTRY_BYTES || total + size > MAX_IMPORT_FILE_BYTES) {
        throw new Error(t("player.importFileTooLarge"));
      }
      if (offset + 30 > bytes.length || view.getUint32(offset, true) !== LOCAL) {
        throw new Error(t("player.importZipInvalid"));
      }
      const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
      const end = start + compressed;
      if (end > bytes.length) throw new Error(t("player.importZipInvalid"));
      total += size;
      return decoder.decode(await inflate(bytes.subarray(start, end), method, size));
    },
  }));
}
