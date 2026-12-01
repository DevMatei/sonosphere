import type { ImportDates, ImportWorkerReply, ImportWorkerRequest } from "../shared/import-worker";
import { IMPORT_CHUNK, OLDEST_SCROBBLE, SCROBBLE_FUTURE_GRACE, type ImportRow } from "../shared/imports";
import { parseImportFile } from "./file-import";
import { loadCatalog, t } from "./i18n";

let rows: ImportRow[] = [];
const reply = (message: ImportWorkerReply) => self.postMessage(message);

function dateSummary(rows: ImportRow[]): ImportDates {
  const latestAllowed = Math.floor(Date.now() / 1000) + SCROBBLE_FUTURE_GRACE;
  const dates: ImportDates = { missing: 0, outside: 0 };
  for (const { score, timestamp } of rows) {
    if (score) continue;
    if (timestamp === undefined || !Number.isSafeInteger(timestamp)) dates.missing++;
    else if (timestamp < OLDEST_SCROBBLE || timestamp > latestAllowed) dates.outside++;
    else {
      dates.earliest = Math.min(dates.earliest ?? timestamp, timestamp);
      dates.latest = Math.max(dates.latest ?? timestamp, timestamp);
    }
  }
  return dates;
}

self.onmessage = async ({ data }: MessageEvent<ImportWorkerRequest>) => {
  if ("chunk" in data) {
    const start = data.chunk * IMPORT_CHUNK;
    reply({ rows: rows.slice(start, start + IMPORT_CHUNK) });
    return;
  }

  rows = [];
  try {
    await loadCatalog(data.locale);
    const { rows: parsed, ...details } = await parseImportFile(new File([data.file], data.name), data.csv, true);
    rows = parsed;
    reply({ preview: { ...details, total: rows.length, sample: rows.slice(0, 5), dates: dateSummary(rows) } });
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : t("player.importReadFailed") });
  }
};
