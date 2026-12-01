import type { CorrectionExample, CorrectionScopePreview, EditScope } from "../../shared/listening";
import { t } from "../i18n";
import { dateTime } from "../lib";
import { clean, norm } from "../../server/util";

type CorrectionDraft = { artist: string; track: string; album: string };
type CorrectionNames = Pick<CorrectionExample, "artist" | "track" | "album">;

function names({ track, artist, album }: CorrectionNames) {
  return t("player.correctionExample", { track, artist, album: album ?? t("player.correctionNoAlbum") });
}

export function CorrectionPreview({
  scope,
  draft,
  preview,
}: {
  scope: EditScope;
  draft: CorrectionDraft;
  preview: CorrectionScopePreview;
}) {
  const artist = clean(draft.artist);
  const track = clean(draft.track);
  const album = clean(draft.album);
  const replaceAlbum = scope === "album" || (scope === "track" && norm(album) !== norm(preview.sourceAlbum ?? ""));
  const valid = artist && (scope !== "track" || track);
  const examples = preview.examples[scope];

  return (
    <section className="scrobble-correction-preview small">
      <h3>{t("player.correctionPreview")}</h3>
      <p>{t("player.correctionScopeSummary", { count: preview[scope], shown: examples.length })}</p>
      <ul>
        {examples.map((before) => {
          const after = {
            artist: norm(artist) === norm(before.artist) ? before.artist : artist,
            track: scope === "track" && norm(track) !== norm(before.track) ? track : before.track,
            album: replaceAlbum && norm(album) !== norm(before.album ?? "") ? album || null : before.album,
          };
          return (
            <li key={before.id}>
              <div className="muted">{dateTime(before.playedAt)}</div>
              <div>{t("player.correctionBefore", { names: names(before) })}</div>
              <div>
                {t("player.correctionAfter", { names: valid ? names(after) : t("player.correctionIncomplete") })}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="muted">{t("player.correctionDuplicates")}</p>
    </section>
  );
}
