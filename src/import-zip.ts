import { t } from "./i18n";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_IMPORT_FILE_BYTES = 128 * 1024 * 1024;

type Entry = { name: string; method: number; size: number; compressed: number; offset: number };

async function readEnd(file: File): Promise<{ tail: Uint8Array; end: number }> {
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  const view = new DataView(tail.buffer);
  for (let p = tail.length - 22; p >= 0; p--) {
    if (view.getUint32(p, true) === EOCD && p + 22 + view.getUint16(p + 20, true) === tail.length) {
      return { tail, end: p };
    }
  }
  throw new Error(t("player.importZipInvalid"));
}

function centralEntries(cd: Uint8Array, count: number): Entry[] {
  const view = new DataView(cd.buffer);
  const decoder = new TextDecoder();
  const entries: Entry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || view.getUint32(p, true) !== CENTRAL) throw new Error(t("player.importZipInvalid"));
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cd.length) throw new Error(t("player.importZipInvalid"));
    entries.push({
      name: decoder.decode(cd.subarray(p + 46, p + 46 + nameLen)),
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
  const { tail, end } = await readEnd(file);
  const view = new DataView(tail.buffer);
  const count = view.getUint16(end + 10, true);
  const cdOffset = view.getUint32(end + 16, true);
  const cdSize = view.getUint32(end + 12, true);
  const eocdAt = file.size - tail.length + end;
  if (cdOffset + cdSize > eocdAt) throw new Error(t("player.importZipInvalid"));
  const cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const decoder = new TextDecoder();
  let total = 0;

  return centralEntries(cd, count).map((entry) => ({
    name: entry.name,
    async text() {
      const { size, offset, compressed, method } = entry;
      if (size > MAX_ENTRY_BYTES || total + size > MAX_IMPORT_FILE_BYTES) {
        throw new Error(t("player.importFileTooLarge"));
      }
      if (offset + 30 > file.size) throw new Error(t("player.importZipInvalid"));
      const header = new Uint8Array(await file.slice(offset, offset + 30).arrayBuffer());
      const headerView = new DataView(header.buffer);
      if (headerView.getUint32(0, true) !== LOCAL) throw new Error(t("player.importZipInvalid"));
      const start = offset + 30 + headerView.getUint16(26, true) + headerView.getUint16(28, true);
      const stop = start + compressed;
      if (stop > file.size) throw new Error(t("player.importZipInvalid"));
      total += size;
      const bytes = new Uint8Array(await file.slice(start, stop).arrayBuffer());
      return decoder.decode(await inflate(bytes, method, size));
    },
  }));
}
