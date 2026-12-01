export const PLAYLIST_MAX = 1000;
export const PLAYLIST_CSV_BYTES = 1024 * 1024;

export type PlaylistCsvRow = { row: number; artist: string; title: string; trackId: number | null };
export type PlaylistCsvPreview = { rows: PlaylistCsvRow[] };

const formula = /^\s*[=+\-@]|^[\t\r\n]/;

export function writePlaylistCsv(rows: { artist: string; title: string }[]): string {
  const cell = (value: string) => {
    const safe = formula.test(value) || value.startsWith("'") ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return ["artist,track", ...rows.map(({ artist, title }) => `${cell(artist)},${cell(title)}`), ""].join("\r\n");
}

export function readPlaylistCsv(csv: string) {
  const rows: Omit<PlaylistCsvRow, "trackId">[] = [];
  const text = csv.replace(/^\uFEFF/, "");
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  let artistAt = -1;
  let titleAt = -1;
  let row = 1;
  let cells: string[] = [];
  while (field.lastIndex < text.length) {
    const match = field.exec(text);
    if (!match) return { error: "playlistCsvInvalid" } as const;
    cells.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    if (match[3] === "," && field.lastIndex < text.length) continue;
    if (cells.length > 1 || cells[0]?.trim()) {
      if (artistAt < 0) {
        const header = cells.map((cell) => cell.trim().toLowerCase());
        artistAt = header.indexOf("artist");
        titleAt = header.findIndex((cell) => cell === "track" || cell === "title");
        if (artistAt < 0 || titleAt < 0) return { error: "playlistCsvInvalid" } as const;
      } else {
        if (rows.length === PLAYLIST_MAX) return { error: "playlistFull" } as const;
        rows.push({ row, artist: readCell(cells[artistAt]), title: readCell(cells[titleAt]) });
      }
    }
    cells = [];
    row++;
  }
  return rows.length ? { rows } : ({ error: "playlistCsvInvalid" } as const);
}

function readCell(cell = ""): string {
  if (cell.startsWith("''") || (cell.startsWith("'") && formula.test(cell.slice(1)))) return cell.slice(1);
  return cell.trim();
}
