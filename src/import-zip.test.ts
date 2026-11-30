import { expect, test } from "bun:test";
import { t } from "./i18n";
import { MAX_IMPORT_FILE_BYTES, openImportZip } from "./import-zip";

type Spec = {
  name: string;
  text?: string;
  method?: 0 | 8 | number;
  declaredSize?: number;
  localOffset?: number;
};

const invalid = () => t("player.importZipInvalid");
const tooLarge = () => t("player.importFileTooLarge");

function zip(entries: Spec[], corrupt?: "eocd" | "central" | "local") {
  const localFiles: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const spec of entries) {
    const name = Buffer.from(spec.name);
    const body = Buffer.from(spec.text ?? "");
    const method = spec.method ?? 8;
    const compressed = method === 8 ? Buffer.from(Bun.deflateSync(body)) : body;
    const crc = Bun.hash.crc32(body);
    const size = spec.declaredSize ?? body.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    localFiles.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(spec.localOffset ?? offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  if (corrupt === "central") directory[0]!.writeUInt32LE(0, 0);
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(corrupt === "eocd" ? 0 : 0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(corrupt === "local" ? 0 : offset, 16);
  const all = Buffer.concat([...localFiles, central, end]);
  if (corrupt === "local") all.writeUInt32LE(0, 0);
  return new File([all], "export.zip");
}

test("opens stored and deflated entries with their original names", async () => {
  const file = zip([
    { name: "stored.json", text: '{"ok":true}', method: 0 },
    { name: "listens/2024-01.jsonl", text: '{"listened_at":1}', method: 8 },
  ]);
  const entries = await openImportZip(file);
  expect(entries.map((entry) => entry.name)).toEqual(["stored.json", "listens/2024-01.jsonl"]);
  expect(await entries[0]!.text()).toBe('{"ok":true}');
  expect(await entries[1]!.text()).toBe('{"listened_at":1}');
});

test("rejects oversized archive files before reading them", async () => {
  let read = false;
  const file = {
    size: MAX_IMPORT_FILE_BYTES + 1,
    arrayBuffer: async () => {
      read = true;
      return new ArrayBuffer(0);
    },
  } as File;
  await expect(openImportZip(file)).rejects.toThrow(tooLarge());
  expect(read).toBe(false);
});

test("rejects archives without a valid directory", async () => {
  await expect(openImportZip(zip([{ name: "a.json", text: "{}" }], "eocd"))).rejects.toThrow(invalid());
  await expect(openImportZip(zip([{ name: "a.json", text: "{}" }], "central"))).rejects.toThrow(invalid());
  await expect(openImportZip(zip([{ name: "a.json", text: "{}" }], "local"))).rejects.toThrow(invalid());
  await expect(openImportZip(new File(["not a zip"], "x.zip"))).rejects.toThrow(invalid());
});

test("validates each entry against its declared local header", async () => {
  const wrongOffset = await openImportZip(zip([{ name: "a.json", text: "{}", localOffset: 999 }]));
  await expect(wrongOffset[0]!.text()).rejects.toThrow(invalid());

  const unsupported = await openImportZip(zip([{ name: "a.json", text: "{}", method: 12 }]));
  await expect(unsupported[0]!.text()).rejects.toThrow(invalid());

  const wrongSize = await openImportZip(zip([{ name: "a.json", text: "abcdef", declaredSize: 3 }]));
  await expect(wrongSize[0]!.text()).rejects.toThrow(invalid());
});

test("rejects an entry whose expanded content exceeds the import budget", async () => {
  const entries = await openImportZip(
    zip([
      { name: "big.json", text: "{}", method: 0, declaredSize: 64 * 1024 * 1024 + 1 },
      { name: "fine.json", text: "{}", method: 0 },
    ])
  );
  await expect(entries[0]!.text()).rejects.toThrow(tooLarge());
  expect(await entries[1]!.text()).toBe("{}");
});
