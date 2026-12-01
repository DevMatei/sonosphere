import { Link, useSearchParams } from "react-router-dom";
import { useId, useState } from "react";
import type { DismissedRecommendation, DismissedRecommendations as DismissedData } from "../../shared/recommend";
import { t } from "../i18n";
import { Button } from "../kit";
import { albumUrl, api, artistUrl, date, invalidate, invalidateMatching, qs, trackUrl, useApi, useTitle } from "../lib";
import { Async, Empty, Pager, useAction } from "../ui/base";
import { HomeTabs } from "./music/shared";

const ENDPOINT = "/recommended/dismissed";
const typeLabel = { artist: "user.typeArtist", album: "user.typeAlbum", track: "user.typeTrack" } as const;
const itemUrl = { artist: (_artist: string, name: string) => artistUrl(name), album: albumUrl, track: trackUrl };

function DismissedRow({ item }: { item: DismissedRecommendation }) {
  const act = useAction({ immediate: true });
  const [restored, setRestored] = useState(false);
  const labelId = useId();
  const { kind, id, name, artist, at } = item;
  const restore = () =>
    act.run(async () => {
      await api("/recommended/dismiss", { body: { kind, id, dismissed: false } });
      setRestored(true);
      invalidate("/recommended");
      invalidateMatching((path) => path.startsWith(`${ENDPOINT}?`));
    });

  return (
    <li>
      <div className="grow min-w-0 break-words">
        <span id={labelId}>
          {name === null ? t("music.dismissedItemUnavailable") : <Link to={itemUrl[kind](artist, name)}>{name}</Link>}
        </span>
        <div className="muted small">
          {t(typeLabel[kind])}
          {kind !== "artist" && (
            <>
              {" "}
              · <Link to={artistUrl(artist)}>{artist}</Link>
            </>
          )}
          {" · "}
          <time dateTime={new Date(at * 1000).toISOString()}>{date(at)}</time>
        </div>
        {act.note}
      </div>
      <Button
        kind="btn ghost small"
        type="button"
        loading={act.busy}
        disabled={restored}
        aria-describedby={labelId}
        onClick={restore}
      >
        {t("music.undoDismissal")}
      </Button>
    </li>
  );
}

export function DismissedRecommendations() {
  const [params] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  const q = useApi<DismissedData>(`${ENDPOINT}${qs({ page })}`);
  const title = t("music.dismissedRecommendations");
  useTitle(title);

  return (
    <>
      <HomeTabs at="dismissed" />
      <div className="wrap page narrow">
        <h1 className="page-title">{title}</h1>
        <Async q={q}>
          {(d) => (
            <>
              {d.items.length > 0 ? (
                <ul className="feed">
                  {d.items.map((item) => (
                    <DismissedRow key={`${item.kind}:${item.id}`} item={item} />
                  ))}
                </ul>
              ) : d.page > 1 ? (
                <p>
                  <Link to="/recommended?show=dismissed">{t("music.dismissedFirstPage")}</Link>
                </p>
              ) : (
                <Empty>{t("music.noDismissedRecommendations")}</Empty>
              )}
              <Pager total={d.total} limit={d.limit} />
            </>
          )}
        </Async>
      </div>
    </>
  );
}
