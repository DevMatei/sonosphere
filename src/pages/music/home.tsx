import { CloseIcon, HeartIcon, Spinner } from "../../icons";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { SiteBanner } from "../../banner";
import { t, tx } from "../../i18n";
import { Button } from "../../kit";
import { logger } from "../../../shared/log";
import { Link } from "react-router-dom";
import {
  clock,
  api,
  artistUrl,
  date,
  prefetch,
  qs,
  TITLES,
  trackUrl,
  useApi,
  useAuth,
  userUrl,
  useTitle,
} from "../../lib";
import { Async, Avatar, Empty, Pane, Section } from "../../ui/base";
import { UserLabels } from "../../ui/user-labels";
import { RecCard, Grid, RankList, TrackList } from "../../ui/lists";
import { EventList } from "../../ui/events";
import { TagChips } from "../../ui/tags";
import { StationRow } from "../../player";
import { HomeTabs, ImportPrompt, mixRecs } from "./shared";
import type { FriendActivity, FriendLove, Friends, Home as HomeData, Recommended } from "../../../shared/home";
import type { Blasts } from "../../../shared/listening";
import type { UserRecent } from "../../../shared/users";

const GuestHero = lazy(() => import("./home-hero"));
const Leaderboard = lazy(() => import("./leaderboard").then((m) => ({ default: m.Leaderboard })));

const WELCOME_KEY = "spin:welcome";
const log = logger("home");

function welcomeHidden() {
  try {
    return localStorage.getItem(WELCOME_KEY) === "0";
  } catch (e) {
    log.debug("could not read welcome dismissal", { error: e });
    return false;
  }
}

const RECOMMENDED = "/recommended";
const recentOf = (name: string) => `/user/recent${qs({ name, limit: 5 })}`;

function Recs() {
  const q = useApi<Recommended>(RECOMMENDED);
  return (
    <Async q={q}>
      {(d) => {
        if (!d.listened) return <ImportPrompt />;
        const recs = mixRecs(d);
        if (!recs.length) return <Empty>{t("music.noRecommendationsYet")}</Empty>;
        return (
          <div className="recs">
            {recs.map((r) => (
              <RecCard key={r.kind + r.item.id} {...r} />
            ))}
          </div>
        );
      }}
    </Async>
  );
}

function HomeFeed({ name }: { name: string }) {
  const [hidden, setHidden] = useState(welcomeHidden);

  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(WELCOME_KEY, "0");
    } catch (e) {
      log.debug("could not save welcome dismissal", { error: e });
    }
  };

  return (
    <>
      {!hidden && (
        <div className="welcome relative pe-10 mb-6">
          <Button kind="bare welcome-x" aria-label={t("music.dismiss")} onClick={dismiss}>
            <CloseIcon />
          </Button>
          <h1 className="text-[24px] m-0 mb-2 max-[600px]:text-[20px]">{t("music.welcome", { name })}</h1>
          <p className="m-0 text-site-ink-2 max-w-[62ch]">{t("music.welcomeBody")}</p>
        </div>
      )}
      <Pane>
        <Recs />
      </Pane>
    </>
  );
}

function PlayRows() {
  return (
    <ul className="play-rows list-none m-0 mb-7 p-0">
      <StationRow type="library" label={t("music.playLibrary")} />
      <StationRow type="mix" label={t("music.playMix")} />
      <StationRow type="recommended" label={t("music.playRecommendations")} />
    </ul>
  );
}

const FRIENDS_EVERY = 30_000;
let friendsRefreshFailed = false;

function FriendsListening({ me }: { me: string }) {
  const [friends, setFriends] = useState<FriendActivity[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const retry = useRef<() => void>(() => {});
  const section = useRef<HTMLElement>(null);
  const onScreen = useRef(true);
  useEffect(() => {
    const el = section.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      onScreen.current = true;
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      onScreen.current = entry.isIntersecting;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const load = async (force = false) => {
      if (pending || (!force && (document.hidden || !onScreen.current))) return;
      pending = true;
      if (force) setStatus("loading");
      await api<Friends>("/home/friends", { signal: controller.signal })
        .then((r) => {
          friendsRefreshFailed = false;
          if (controller.signal.aborted) return;
          setFriends(r.items);
          setStatus("ready");
        })
        .catch((e) => {
          if (controller.signal.aborted) return;
          setStatus("failed");
          if (friendsRefreshFailed) return;
          friendsRefreshFailed = true;
          log.debug("could not refresh friends listening", { error: e });
        });
      pending = false;
    };
    const refresh = () => void load();
    retry.current = () => void load(true);
    void load(true);
    const timer = setInterval(refresh, FRIENDS_EVERY);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return (
    <Section
      sectionRef={section}
      title={t("music.friendsListening")}
      more={`${userUrl(me)}/following`}
      moreLabel={t("music.following")}
    >
      <div role="status">
        {status === "loading" && <p className="muted">{t("common.loading")}</p>}
        {status === "failed" && <p>{t("music.friendsListeningFailed")}</p>}
        {status === "ready" && !friends.length && <p className="muted">{t("music.friendsListeningEmpty")}</p>}
      </div>
      {status === "failed" && (
        <Button kind="btn ghost" onClick={() => retry.current()}>
          {t("common.tryAgain")}
        </Button>
      )}
      {!!friends.length && (
        <ul className="feed">
          {friends.slice(0, 8).map((f) => (
            <li key={f.user.username}>
              <Avatar user={f.user} />
              <div className="grow">
                <span>
                  <Link className="strong" to={userUrl(f.user.username)}>
                    <Username user={f.user} />
                  </Link>
                  <UserLabels name={f.user.username} />
                </span>
                <span className="muted">
                  {tx("music.trackByArtist", {
                    track: <Link to={trackUrl(f.track.artist, f.track.title)}>{f.track.title}</Link>,
                    artist: <Link to={artistUrl(f.track.artist)}>{f.track.artist}</Link>,
                  })}
                </span>
              </div>
              {f.nowPlaying ? (
                <span className="np small">
                  {t("music.scrobblingNow")}{" "}
                  <i className="eq">
                    <i />
                    <i />
                    <i />
                  </i>
                </span>
              ) : (
                "playedAt" in f.track && (
                  <span className="muted small">{date(f.track.playedAt, { day: "numeric", month: "short" })}</span>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function ThisWeekBack({ name }: { name: string }) {
  const { data } = useApi<Blasts>(`/user/blasts${qs({ name, offset: 0, ...clock() })}`);
  const year = data?.years[0];
  if (!year) return null;
  return (
    <Section
      title={t("music.thisWeekIn", { year: year.year })}
      more={`${userUrl(name)}/listening-report/blasts`}
      moreLabel={t("user.scrobbleCount", { count: year.playcount })}
    >
      <RankList kind="artist" items={year.topArtists.slice(0, 3)} compact />
    </Section>
  );
}

function FriendLoves({ items }: { items: FriendLove[] }) {
  return (
    <Section title={t("music.lovedByFriends")}>
      <ul className="plain">
        {items.map((love) => (
          <li key={love.user + love.id}>
            <Link className="strong" to={trackUrl(love.artist, love.title)}>
              {love.title}
            </Link>{" "}
            <span className="muted">- {love.artist}</span>
            <br />
            <span className="muted small">
              <HeartIcon on />{" "}
              <Link to={userUrl(love.user)}>
                <Username name={love.user} />
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Home() {
  const { me } = useAuth();
  const username = me?.username;
  useEffect(() => {
    if (username === undefined) return;
    prefetch(RECOMMENDED);
    prefetch(recentOf(username));
  }, [username]);
  useTitle(me ? TITLES.home : TITLES?.guestHome);
  return (
    <>
      {me ? (
        <HomeTabs at="home" />
      ) : (
        <Suspense fallback={null}>
          <GuestHero />
        </Suspense>
      )}
      {!me && <SiteBanner />}
      <Suspense fallback={me ? <Spinner page /> : <div role="status" aria-label={t("music.loadingCharts")} />}>
        <HomeContent name={username} />
      </Suspense>
    </>
  );
}

function HomeContent({ name }: { name?: string }) {
  const q = useApi<HomeData>("/home");
  return (
    <div className={name ? "wrap page home-page" : "wrap page"}>
      <Async q={q}>
        {(d) => {
          const week = d.trendingPeriod === "week";
          return (
            <div className="cols">
              <div className="main">
                {name && (
                  <>
                    <HomeFeed name={name} />
                    <Suspense fallback={null}>
                      <HomeRecent name={name} />
                    </Suspense>
                    <FriendsListening key={name} me={name} />
                  </>
                )}
                <Section title={week ? t("music.trendingArtists") : t("music.topArtists")} more="/charts">
                  <Grid kind="artist" cols={4} items={d.trendingArtists.slice(0, 8)} />
                </Section>
                <Section title={week ? t("music.topTracksThisWeek") : t("music.topTracks")} more="/charts?kind=tracks">
                  <TrackList items={d.trendingTracks} rank={1} count="listeners" />
                </Section>
                <Section title={week ? t("music.albumsOnTheRise") : t("music.topAlbums")} more="/charts?kind=albums">
                  <Grid kind="album" items={d.trendingAlbums} />
                </Section>
                <Suspense fallback={null}>
                  <Leaderboard />
                </Suspense>
              </div>
              <aside className="side">
                {name && <PlayRows />}
                {name && (
                  <Suspense fallback={null}>
                    <ThisWeekBack name={name} />
                  </Suspense>
                )}
                {name && d.friendLoves && d.friendLoves.length > 0 && <FriendLoves items={d.friendLoves} />}
                <Section title={t("music.popularTags")} more="/charts?kind=tags">
                  <TagChips tags={d.tags} />
                </Section>
                <Section title={t("music.upcomingEvents")} more="/events">
                  <EventList items={d.events} />
                </Section>
              </aside>
            </div>
          );
        }}
      </Async>
    </div>
  );
}

function HomeRecent({ name }: { name: string }) {
  const q = useApi<UserRecent>(recentOf(name));
  if (!q.data?.items.length) return null;
  const nowPlaying = "nowPlaying" in q.data ? q.data.nowPlaying : null;
  return (
    <Section title={t("music.yourRecentTracks")} more={`${userUrl(name)}/library`} moreLabel={t("music.library")}>
      <TrackList items={q.data.items} nowPlaying={nowPlaying} time />
    </Section>
  );
}
import { Username } from "../../ui/username";
