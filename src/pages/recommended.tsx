import { useSearchParams } from "react-router-dom";
import { t } from "../i18n";
import { TITLES, useApi, useTitle } from "../lib";
import { Async, Empty, Section } from "../ui/base";
import { EventList } from "../ui/events";
import { Dismiss, RecCard, TrackList, recommendationReasonText, type TrackRow } from "../ui/lists";
import { PlayButton, StationButton } from "../player";
import { HomeTabs, ImportPrompt, type HomeTab } from "./music/shared";
import { DismissedRecommendations } from "./dismissed-recommendations";
import { NewReleases } from "./new-releases";
import type { Recommended as RecommendedData } from "../../shared/home";
import type { RecommendedTrack } from "../../shared/recommend";

type RecTab = Exclude<HomeTab, "home" | "dismissed" | "releases">;

const RECOMMENDED_TITLES: Record<RecTab, () => string> = {
  artists: () => t("music.recommendedArtists"),
  albums: () => t("music.recommendedAlbums"),
  tracks: () => t("music.recommendedTracks"),
  events: () => t("music.recommendedEvents"),
};

const renderTrackDismiss = (row: TrackRow<RecommendedTrack>) => row.id && <Dismiss kind="track" id={row.id} />;

function trackReason(row: RecommendedTrack) {
  const why = recommendationReasonText(row.reason);
  return why && <div className="track-rec-reason muted small">{why}</div>;
}

function RecommendedBody({ d, at }: { d: RecommendedData; at: HomeTab }) {
  if (at === "events") {
    return d.events.length ? <EventList items={d.events} /> : <Empty>{t("music.noUpcomingEvents")}</Empty>;
  }
  if (!d.listened) return <ImportPrompt />;
  if (at === "tracks") {
    if (!d.tracks.length) return <Empty>{t("music.noRecommendationsYet")}</Empty>;
    const aside = (
      <span className="row">
        <PlayButton queue={d.tracks} label={t("music.playAll")} />
        <StationButton type="recommended" label={t("music.recommendationsRadio")} ghost />
      </span>
    );
    return (
      <Section title={t("music.tracksToTry")} aside={aside}>
        <TrackList items={d.tracks} count="listeners" actions={renderTrackDismiss} description={trackReason} />
      </Section>
    );
  }
  if (at === "albums") {
    if (!d.albums.length) return <Empty>{t("music.noRecommendationsYet")}</Empty>;
    return (
      <div className="recs four">
        {d.albums.map((x) => (
          <RecCard key={x.id} kind="album" item={x} />
        ))}
      </div>
    );
  }
  if (!d.artists.length) return <Empty>{t("music.noRecommendationsYet")}</Empty>;
  return (
    <div className="recs four">
      {d.artists.map((x) => (
        <RecCard key={x.id} kind="artist" item={x} />
      ))}
    </div>
  );
}

function RecommendedPicks({ at }: { at: RecTab }) {
  const q = useApi<RecommendedData>("/recommended");
  useTitle(TITLES.recommended);
  return (
    <>
      <HomeTabs at={at} />
      <div className="wrap page home-page">
        <h1 className="page-title">{RECOMMENDED_TITLES[at]()}</h1>
        <Async q={q}>{(d) => <RecommendedBody d={d} at={at} />}</Async>
      </div>
    </>
  );
}

export function Recommended() {
  const show = useSearchParams()[0].get("show");
  if (show === "dismissed") return <DismissedRecommendations />;
  if (show === "releases") return <NewReleases />;
  const at = show === "tracks" || show === "albums" || show === "events" ? show : "artists";
  return <RecommendedPicks at={at} />;
}
