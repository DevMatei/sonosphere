import { t } from "../i18n";
import type { WikiRevision } from "../../shared/wiki";

type Line = { kind: "same" | "removed" | "added"; text: string };

function diff(before: string, after: string): Line[] {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const lines: Line[] = [];
  let start = 0;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (start < oldEnd && start < newEnd && oldLines[start] === newLines[start]) {
    lines.push({ kind: "same", text: oldLines[start]! });
    start++;
  }
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const width = newEnd - start + 1;
  const size = (oldEnd - start + 1) * width;
  // For large replacements, show the changed block without a quadratic search.
  const matches = size <= 1_000_000 ? new Uint32Array(size) : null;
  if (matches) {
    for (let i = oldEnd - 1; i >= start; i--) {
      for (let j = newEnd - 1; j >= start; j--) {
        const index = (i - start) * width + j - start;
        matches[index] =
          oldLines[i] === newLines[j]
            ? 1 + matches[index + width + 1]!
            : Math.max(matches[index + width]!, matches[index + 1]!);
      }
    }
  }

  let i = start;
  let j = start;
  while (i < oldEnd && j < newEnd && matches) {
    const index = (i - start) * width + j - start;
    if (oldLines[i] === newLines[j]) {
      lines.push({ kind: "same", text: oldLines[i++]! });
      j++;
    } else if (matches[index + width]! >= matches[index + 1]!) {
      lines.push({ kind: "removed", text: oldLines[i++]! });
    } else {
      lines.push({ kind: "added", text: newLines[j++]! });
    }
  }
  while (i < oldEnd) lines.push({ kind: "removed", text: oldLines[i++]! });
  while (j < newEnd) lines.push({ kind: "added", text: newLines[j++]! });
  for (const text of oldLines.slice(oldEnd)) lines.push({ kind: "same", text });
  return lines;
}

export function WikiDiff({ before, after }: { before: WikiRevision; after: WikiRevision }) {
  return (
    <section aria-label={t("music.wikiDiffVersions", { from: before.version, to: after.version })}>
      <h3>{t("music.wikiDiffVersions", { from: before.version, to: after.version })}</h3>
      {before.content === after.content ? (
        <p>{t("music.wikiDiffEmpty")}</p>
      ) : (
        <ol className="plain wiki-diff">
          {diff(before.content, after.content).map(({ kind, text }, index) => (
            <li key={index} className={`wiki-diff-${kind}`}>
              {kind !== "same" && (
                <>
                  <span className="sr-only">
                    {t(kind === "added" ? "music.wikiLineAdded" : "music.wikiLineRemoved")}{" "}
                  </span>
                  <span aria-hidden="true">{kind === "added" ? "+ " : "− "}</span>
                </>
              )}
              {text}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
