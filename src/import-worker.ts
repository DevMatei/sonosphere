import type { ImportWorkerReply, ImportWorkerRequest } from "../shared/import-worker";
import { IMPORT_CHUNK, type ImportRow } from "../shared/imports";
import { parseImportFile } from "./file-import";
import { loadCatalog, t } from "./i18n";

let rows: ImportRow[] = [];
const reply = (message: ImportWorkerReply) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ImportWorkerRequest>) => {
  if ("chunk" in data) {
    const start = data.chunk * IMPORT_CHUNK;
    reply({ rows: rows.slice(start, start + IMPORT_CHUNK) });
    return;
  }

  rows = [];
  try {
    await loadCatalog(data.locale);
    const { rows: parsed, ...details } = await parseImportFile(new File([data.file], data.name));
    rows = parsed;
    reply({ preview: { ...details, total: rows.length, sample: rows.slice(0, 5) } });
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : t("player.importReadFailed") });
  }
};
