import { Arrow, RightIcon, Spinner } from "../../icons";
import { FeedLinks } from "../../ui/feed-links";
import { lazy, Suspense, useMemo, useState } from "react";
import { DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { Button } from "../../kit";
import { Markdown } from "../../md";
import { StationButton } from "../../player";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { usernameRedirect } from "../../../shared/username-redirect";
import {
  clock,
  api,
  artistUrl,
  date,
  invalidateAll,
  dec,
  num,
  qs,
  trackUrl,
  useApi,
  useAuth,
  userUrl,
  TITLES,
  useTitle,
  userTitle,
} from "../../lib";
import { Art, Async, DateRange, Empty, Pane, Section, Stat, Tabs, useRange } from "../../ui/base";
import { CountryLabel } from "../../ui/country-label";
import { EventList } from "../../ui/events";
import { FollowButton, Grid, TrackList } from "../../ui/lists";
import { MoreMenu } from "../../ui/more-menu";
import { ScrobbleMenu } from "../../ui/scrobble-menu";
import { shortUserUrl } from "../../../shared/paths";
import { ReportButton, Shoutbox } from "../../ui/shoutbox";
import { Hero } from "../music/shared";
import { ProfileLinkIcon } from "../../ui/profile-link-icon";
import { t, tx } from "../../i18n";
import { UserLabels } from "../../ui/user-labels";
import { Username } from "../../ui/username";
import { CosmeticAvatar } from "../../ui/cosmetics";
import { ProfileCosmetics } from "../../ui/profile-cosmetics";
import { ProfileShellTheme, profileAccentStyle } from "../../ui/profile-accent";
import type { BlockResult } from "../../../shared/blocks";
import type { UserEvents as UserEventList } from "../../../shared/events";
import { reportType, type RecentTrack, type TopAlbum, type TopArtist, type TopTrack } from "../../../shared/listening";
import type { SuspendResult } from "../../../shared/reports";
import type { ProfileCore as Profile, ProfileDetails, UserRecent, UserTop } from "../../../shared/users";
import type { TasteLabel } from "../../../shared/recommend";

const Journal = lazy(() => import("./journal").then((m) => ({ default: m.Journal })));
const JournalPost = lazy(() => import("./journal").then((m) => ({ default: m.JournalPost })));
const JournalEditor = lazy(() => import("./journal").then((m) => ({ default: m.JournalEditor })));
const Library = lazy(() => import("./library").then((m) => ({ default: m.Library })));
const LibraryArtist = lazy(() => import("./library").then((m) => ({ default: m.LibraryArtist })));
const Report = lazy(() => import("./report").then((m) => ({ default: m.Report })));
const People = lazy(() => import("./social").then((m) => ({ default: m.People })));
const Neighbours = lazy(() => import("./social").then((m) => ({ default: m.Neighbours })));
const Loved = lazy(() => import("./social").then((m) => ({ default: m.Loved })));
const Obsessions = lazy(() => import("./social").then((m) => ({ default: m.Obsessions })));
const Playlists = lazy(() => import("./social").then((m) => ({ default: m.Playlists })));
const UserTags = lazy(() => import("./social").then((m) => ({ default: m.UserTags })));

type Tab =
  | "overview"
  | "library"
  | "library-artist"
  | "report"
  | "following"
  | "followers"
  | "loved"
  | "obsessions"
  | "playlists"
  | "events"
  | "neighbours"
  | "tags"
  | "shoutbox"
  | "cosmetics"
  | "journal"
  | "journal-new"
  | "journal-post"
  | "journal-edit";

const TITLE_TABS: Partial<Record<Tab, string>> = { "library-artist": "library", report: "listening-report" };

function pageTitle(name: string, tab: Tab) {
  if (tab === "journal-post") return null;
  if (tab === "journal-new" || tab === "journal-edit") return TITLES.editJournal;
  return userTitle(name, TITLE_TABS[tab] ?? tab);
}

const LISTENING_TABS: Tab[] = ["library", "library-artist", "report", "loved", "neighbours"];

const setBlock = (username: string, block: boolean) => api<BlockResult>("/block", { body: { username, block } });

function profileTabs(u: Profile, base: string, locked: boolean) {
  const tabs: [string, string, boolean?][] = [
    [base, t("user.tabOverview"), true],
    [`${base}/listening-report`, t("user.tabReports")],
    [`${base}/library`, t("user.tabLibrary")],
    [`${base}/following`, t("user.tabFollowing", { count: u.following })],
    [`${base}/followers`, t("user.tabFollowers", { count: u.followers })],
    [`${base}/loved`, t("user.tabLoved")],
    [`${base}/journal`, t("user.tabJournal")],
    [`${base}/earworms`, t("user.tabEarworms")],
    [`${base}/playlists`, t("user.tabPlaylists")],
    [`${base}/events`, t("user.tabEvents")],
    [`${base}/soundalikes`, t("user.tabSoundalikes")],
    [`${base}/tags`, t("user.tabTags")],
    [`${base}/wall`, t("user.tabWall", { count: u.shoutCount })],
  ];
  if (!locked) return tabs;
  // A private listener's profile has no listening tabs, numbers or station for anyone else.
  const listening = new Set([`${base}/listening-report`, `${base}/library`, `${base}/loved`, `${base}/soundalikes`]);
  return tabs.filter((t) => !listening.has(t[0]));
}

function useProfileDetails(name: string, overview: boolean) {
  const q = useApi<ProfileDetails>(`/user/details${qs({ name, overview: overview ? 1 : 0, ...clock() })}`);
  return q.loading ? null : q.data;
}

function ProfileStreak({ name, base, overview }: { name: string; base: string; overview: boolean }) {
  const streak = useProfileDetails(name, overview)?.streak ?? 0;
  if (!streak) return null;
  return (
    <Stat
      label={t("user.statStreak")}
      value={<Link to={`${base}/listening-report/stats`}>{t("user.dayCount", { count: streak })}</Link>}
    />
  );
}

function ProfileStats({ u, base, locked, overview }: { u: Profile; base: string; locked: boolean; overview: boolean }) {
  const followers = (
    <Stat label={t("user.statFollowers")} value={<Link to={`${base}/followers`}>{num(u.followers)}</Link>} />
  );
  if (locked) return followers;
  return (
    <>
      <Stat label={t("user.statScrobbles")} value={<Link to={`${base}/library`}>{num(u.playcount)}</Link>} />
      <Stat label={t("user.statArtists")} value={<Link to={`${base}/library/artists`}>{num(u.artistCount)}</Link>} />
      <Stat label={t("user.statLovedTracks")} value={<Link to={`${base}/loved`}>{num(u.lovedCount)}</Link>} />
      <Suspense fallback={null}>
        <ProfileStreak name={u.username} base={base} overview={overview} />
      </Suspense>
      {followers}
    </>
  );
}

function ProfileActions({ u, mine, onChange }: { u: Profile; mine: boolean; onChange: () => void }) {
  const { me } = useAuth();
  if (mine) {
    return (
      <>
        <Button kind="btn ghost" href="/settings">
          {t("user.editProfile")}
        </Button>
        <Button kind="btn ghost" href="/settings/appearance#cosmetics">
          {t("user.cosmetics")}
        </Button>
        <Button kind="btn ghost" href="/scrobble">
          {t("user.scrobbleManually")}
        </Button>
        <MoreMenu label={t("user.moreActions", { name: u.username })} link={shortUserUrl(u.id)} />
      </>
    );
  }
  return (
    <>
      {!u.blocked && <FollowButton username={u.username} following={u.isFollowing} onChange={onChange} />}
      {!u.hidden && <StationButton type="library" name={u.username} label={t("user.playLibrary")} ghost />}
      {me && !u.blocked && (
        <Button kind="btn ghost" href={`/messages/to/${encodeURIComponent(u.username)}`}>
          {t("user.message")}
        </Button>
      )}
      <ProfileMenu u={u} onChange={onChange} />
    </>
  );
}

export function UserPage({ tab }: { tab: Tab }) {
  const p = useParams();
  const name = p.name!;
  const base = userUrl(name);
  const q = useApi<Profile>(`/user${qs({ name, core: 1 })}`);
  const { me } = useAuth();
  useTitle(q.error?.status === 404 ? TITLES.notFound : pageTitle(q.data?.username ?? name, tab));
  const location = useLocation();
  const redirect = q.data
    ? usernameRedirect(
        new URL(location.pathname + location.search + location.hash, window.location.origin),
        q.data.username
      )
    : null;
  if (redirect) return <Navigate to={redirect} replace />;
  return (
    <Async q={q}>
      {(u) => {
        const mine = me?.username === u.username;
        if (tab === "cosmetics") {
          return <Navigate to={mine ? "/settings/appearance#cosmetics" : userUrl(u.username)} replace />;
        }
        const locked = u.locked && !mine;
        const details = [u.realname, u.pronouns].filter(Boolean).join(" · ");
        const since = t("user.scrobblingSince", { date: date(u.registeredAt) });
        return (
          <div
            className="profile-theme"
            data-cos-motion={u.showCosmetics !== false ? "on" : "off"}
            data-now-playing={u.nowPlaying ? "on" : "off"}
            data-scrobble-fx={u.cosmetics?.find((c) => c.slot === "scrobble_fx")?.id}
            data-profile-accent={u.profileAccent ? "custom" : undefined}
            style={profileAccentStyle(u)}
          >
            <ProfileShellTheme user={u} name={name} />
            <ProfileCosmetics user={u} nowPlaying={!!u.nowPlaying} />
            <Hero
              tabs={<Tabs items={profileTabs(u, base, locked)} />}
              banner={u.banner}
              art={
                <CosmeticAvatar name={u.username} size={180} appearance={u} nowPlaying={!!u.nowPlaying}>
                  <Art image={u.image} kind="user" />
                </CosmeticAvatar>
              }
              kicker={u.followsYou ? t("user.followsYou") : t("user.listener")}
              title={
                <span className="hero-name">
                  <Username user={u} />
                  <UserLabels name={u.username} all large />
                </span>
              }
              sub={
                <>
                  {details && `${details} · `}
                  {u.country && (
                    <>
                      <CountryLabel country={u.country} />
                      {" · "}
                    </>
                  )}
                  {since}
                </>
              }
              stats={<ProfileStats u={u} base={base} locked={locked} overview={tab === "overview"} />}
              actions={<ProfileActions u={u} mine={mine} onChange={q.reload} />}
            />
            <div className="wrap page">
              {u.blocked && (
                <p className="notice">
                  {tx("user.blockedNotice", { name: <Username user={u} /> })}{" "}
                  <Button kind="link" type="button" onClick={() => setBlock(u.username, false).then(q.reload)}>
                    {t("user.unblock")}
                  </Button>
                </p>
              )}
              {u.suspended && (mine || me?.admin) && (
                <p className="notice">
                  {mine ? t("user.suspendedSelf") : tx("user.suspendedOther", { name: <Username user={u} /> })}
                </p>
              )}
              <Pane>
                {tab === "journal" && <Journal name={u.username} mine={mine} />}
                {tab === "journal-post" && <JournalPost name={u.username} id={Number(p.post)} mine={mine} />}
                {tab === "journal-new" &&
                  (mine ? (
                    <JournalEditor name={u.username} />
                  ) : (
                    <Empty>{tx("user.onlyOwnerWrite", { name: <Username user={u} /> })}</Empty>
                  ))}
                {tab === "journal-edit" &&
                  (mine ? (
                    <JournalEditor key={`${u.username}:${p.post}`} name={u.username} id={Number(p.post)} />
                  ) : (
                    <Empty>{tx("user.onlyOwnerEdit", { name: <Username user={u} /> })}</Empty>
                  ))}
                {tab === "overview" && <Overview u={u} mine={mine} locked={locked} />}
                {locked && LISTENING_TABS.includes(tab) && (
                  <Empty>{tx("user.listeningPrivate", { name: <Username user={u} /> })}</Empty>
                )}
                {tab === "library" && !locked && <Library name={u.username} mine={mine} />}
                {tab === "library-artist" && !locked && <LibraryArtist name={u.username} artist={dec(p.artist)} />}
                {tab === "report" && !locked && (
                  <Report
                    name={u.username}
                    type={
                      p.type === "stats" || p.type === "blasts" || p.type === "compare" ? p.type : reportType(p.type)
                    }
                  />
                )}
                {tab === "following" && (
                  <People
                    list="following"
                    name={name}
                    empty={tx("user.notFollowingAnyone", { name: <Username user={u} /> })}
                  />
                )}
                {tab === "followers" && <People list="followers" name={name} empty={t("user.noFollowers")} />}
                {tab === "loved" && !locked && <Loved name={u.username} />}
                {tab === "obsessions" && <Obsessions name={u.username} mine={mine} />}
                {tab === "playlists" && <Playlists name={u.username} mine={mine} />}
                {tab === "events" && <UserEvents name={u.username} />}
                {tab === "neighbours" && !locked && <Neighbours name={u.username} />}
                {tab === "tags" && <UserTags name={u.username} />}
                {tab === "shoutbox" && <Shoutbox type="user" id={u.id} />}
              </Pane>
              <FeedLinks name={u.username} hidden={u.hidden || u.locked} locked={u.locked} />
            </div>
          </div>
        );
      }}
    </Async>
  );
}

function ProfileMenu({ u, onChange }: { u: Profile; onChange: () => void }) {
  const { me } = useAuth();
  const [reporting, setReporting] = useState(false);

  const done = () => {
    invalidateAll();
    onChange();
  };
  const toggleBlock = () => setBlock(u.username, !u.blocked).then(done);
  const toggleSuspend = () =>
    api<SuspendResult>("/mod/suspend", { body: { username: u.username, suspended: !u.suspended } }).then(done);

  return (
    <>
      <MoreMenu label={t("user.moreActions", { name: u.username })} link={shortUserUrl(u.id)}>
        {me && (
          <DropdownMenuItem label={u.blocked ? t("user.unblockUser") : t("user.blockUser")} onClick={toggleBlock} />
        )}
        {me && <DropdownMenuItem label={t("user.reportProfile")} onClick={() => setReporting(true)} />}
        {me?.admin && (
          <DropdownMenuItem
            label={u.suspended ? t("user.liftSuspension") : t("user.suspendFromPosting")}
            onClick={toggleSuspend}
          />
        )}
      </MoreMenu>
      <ReportButton type="user" id={u.id} open={reporting} onClose={() => setReporting(false)} />
    </>
  );
}

function UserEvents({ name }: { name: string }) {
  const q = useApi<UserEventList>(`/user/events${qs({ name })}`);
  return (
    <Async q={q}>
      {(d) =>
        d.items.length ? (
          <EventList items={d.items} />
        ) : (
          <Empty>
            {t("user.noEvents")}{" "}
            <Link to="/events">
              {t("user.findEvents")} <RightIcon />
            </Link>
          </Empty>
        )
      }
    </Async>
  );
}

function Overview({ u, mine, locked }: { u: Profile; mine: boolean; locked: boolean }) {
  if (!locked) return <OpenOverview u={u} mine={mine} />;
  return (
    <div className="cols">
      <div className="main">
        <Section title={t("user.listening")}>
          <Empty>{tx("user.listeningPrivate", { name: <Username user={u} /> })}</Empty>
        </Section>
        <Section title={t("user.wall")} more={`${userUrl(u.username)}/wall`} moreLabel={t("user.wholeWall")}>
          <Shoutbox type="user" id={u.id} limit={5} />
        </Section>
      </div>
      <aside className="side">
        <About u={u} />
        <Suspense fallback={null}>
          <ProfileSidebarDetails name={u.username} locked />
        </Suspense>
      </aside>
    </div>
  );
}

function About({ u }: { u: Profile }) {
  const links = useMemo(
    () =>
      u.links?.length ? (
        <ul className="list-none m-0 p-0 grid [overflow-wrap:anywhere]">
          {u.links.map((link, i) => (
            <li key={i}>
              <a
                className="inline-flex items-center gap-2"
                href={link.url}
                rel="nofollow noopener noreferrer"
                target="_blank"
              >
                <ProfileLinkIcon url={link.url} />
                {link.label || link.url.replace(/^https?:\/\//, "")}
              </a>
            </li>
          ))}
        </ul>
      ) : null,
    [u.links]
  );
  if (!u.about && !u.links?.length) return null;
  return (
    <Section title={t("user.about")}>
      <div className="profile-about">
        <Markdown text={u.about} images typography />
        {links}
      </div>
    </Section>
  );
}

function ProfileSidebarDetails({ name, locked }: { name: string; locked?: boolean }) {
  const details = useProfileDetails(name, true);
  if (!details) return null;
  return (
    <>
      {!locked && details.taste && <Compatibility taste={details.taste} />}
      <Earworm name={name} obsession={details.obsession} />
    </>
  );
}

function Earworm({ name, obsession: o }: { name: string; obsession: ProfileDetails["obsession"] }) {
  if (!o) return null;
  return (
    <Section title={t("user.currentEarworm")} more={`${userUrl(name)}/earworms`} moreLabel={t("user.all")}>
      <div className="obsession">
        <Link to={trackUrl(o.artist, o.title)} tabIndex={-1} aria-hidden="true">
          <Art image={o.image} />
        </Link>
        <div>
          <Link className="strong" to={trackUrl(o.artist, o.title)}>
            {o.title}
          </Link>
          <Link className="muted" to={artistUrl(o.artist)}>
            {o.artist}
          </Link>
          {o.comment && <p className="small">“{o.comment}”</p>}
        </div>
      </div>
    </Section>
  );
}

function tasteLabel(label: TasteLabel) {
  const labels: Record<TasteLabel, string> = {
    Super: t("user.tasteSuper"),
    "Very High": t("user.tasteVeryHigh"),
    High: t("user.tasteHigh"),
    Medium: t("user.tasteMedium"),
    Low: t("user.tasteLow"),
    "Very Low": t("user.tasteVeryLow"),
  };
  return labels[label];
}

function Compatibility({ taste }: { taste: NonNullable<ProfileDetails["taste"]> }) {
  return (
    <Section title={t("user.yourCompatibility")}>
      <div className="taste">
        <div className="taste-bar">
          <span style={{ width: `${Math.min(100, Math.max(4, taste.score * 100))}%` }} />
        </div>
        <b>{tasteLabel(taste.label)}</b>
      </div>
      {taste.artists.length > 0 ? (
        <p className="small">
          {tx("user.bothListenTo", {
            artists: taste.artists.map((a, i) => (
              <span key={a.name}>
                {i > 0 && ", "}
                <Link to={artistUrl(a.name)}>{a.name}</Link>
              </span>
            )),
          })}
        </p>
      ) : (
        <p className="muted small">{t("user.noArtistsInCommon")}</p>
      )}
    </Section>
  );
}

const renderScrobbleMenu = (row: RecentTrack) => <ScrobbleMenu row={row} />;

function RecentTracks({ d, u, mine }: { d: UserRecent; u: Profile; mine: boolean }) {
  if ("hidden" in d) return <Empty>{tx("user.recentPrivate", { name: <Username user={u} /> })}</Empty>;
  if (d.items.length || d.nowPlaying)
    return (
      <TrackList items={d.items} nowPlaying={d.nowPlaying} time timeActions={mine ? renderScrobbleMenu : undefined} />
    );
  if (!mine) return <Empty>{t("user.noScrobbles")}</Empty>;
  return (
    <Empty>
      {tx("user.nothingScrobbled", {
        manual: <Link to="/scrobble">{t("user.scrobbleManuallyLink")}</Link>,
        settings: (
          <Link to="/settings/applications">
            {t("user.settingsLink")}
            <Arrow say=", " />
            {t("user.applicationsLink")}
          </Link>
        ),
      })}
    </Empty>
  );
}

function OverviewRecent({ u, mine }: { u: Profile; mine: boolean }) {
  const q = useApi<UserRecent>(`/user/recent${qs({ name: u.username, limit: 10 })}`);
  return <Async q={q}>{(d) => <RecentTracks d={d} u={u} mine={mine} />}</Async>;
}

function OverviewTopGrid({ path, kind }: { path: string; kind: "artist" | "album" }) {
  const q = useApi<UserTop<TopArtist | TopAlbum>>(path);
  return (
    <Async q={q}>
      {(d) => (
        <Grid kind={kind} cols={4} items={d.items} sub={(item) => t("user.scrobbleCount", { count: item.playcount })} />
      )}
    </Async>
  );
}

function OverviewTopTracks({ path }: { path: string }) {
  const q = useApi<UserTop<TopTrack>>(path);
  return <Async q={q}>{(d) => <TrackList items={d.items} rank={1} count="playcount" />}</Async>;
}

function OpenOverview({ u, mine }: { u: Profile; mine: boolean }) {
  const base = userUrl(u.username);
  const [sp] = useSearchParams();
  const range = useRange("7day");
  const top = (kind: "artists" | "albums" | "tracks") =>
    `/user/top${qs({ name: u.username, kind, ...range, limit: kind === "tracks" ? 10 : 8 })}`;
  const library = (kind: string) =>
    `${base}/library/${kind}${qs({ period: range.period, from: sp.get("from"), to: sp.get("to") })}`;
  return (
    <div className="cols">
      <div className="main">
        <Section title={t("user.recentTracks")} more={`${base}/library`} moreLabel={t("user.moreTracks")}>
          <Suspense fallback={<Spinner />}>
            <OverviewRecent u={u} mine={mine} />
          </Suspense>
        </Section>
        <div className="toolbar">
          <h2>{t("user.topMusic")}</h2>
          <DateRange def="7day" />
        </div>
        <Section sub title={t("music.artists")} more={library("artists")}>
          <Suspense fallback={<Spinner />}>
            <OverviewTopGrid path={top("artists")} kind="artist" />
          </Suspense>
        </Section>
        <Section sub title={t("music.albums")} more={library("albums")}>
          <Suspense fallback={<Spinner />}>
            <OverviewTopGrid path={top("albums")} kind="album" />
          </Suspense>
        </Section>
        <Section sub title={t("music.tracks")} more={library("tracks")}>
          <Suspense fallback={<Spinner />}>
            <OverviewTopTracks path={top("tracks")} />
          </Suspense>
        </Section>
        <Section title={t("user.wall")} more={`${base}/wall`} moreLabel={t("user.wholeWall")}>
          <Suspense fallback={<Spinner />}>
            <Shoutbox type="user" id={u.id} limit={5} />
          </Suspense>
        </Section>
      </div>
      <aside className="side">
        <About u={u} />
        <Suspense fallback={null}>
          <ProfileSidebarDetails name={u.username} />
        </Suspense>
        <Section title={t("user.library")}>
          <ul className="plain">
            <li>
              <Link to={`${base}/library/artists`}>{t("user.artistCount", { count: u.artistCount })}</Link>
            </li>
            <li>
              <Link to={`${base}/library/albums`}>{t("user.albumCount", { count: u.albumCount })}</Link>
            </li>
            <li>
              <Link to={`${base}/library/tracks`}>{t("user.trackCount", { count: u.trackCount })}</Link>
            </li>
            <li>
              <Link to={`${base}/listening-report/week`}>{t("user.weeklyReport")}</Link>
            </li>
            <li>
              <Link to={`${base}/listening-report/month`}>{t("user.monthlyReport")}</Link>
            </li>
            <li>
              <Link to={`${base}/listening-report/year`}>{t("user.yearlyReport")}</Link>
            </li>
            <li>
              <Link to={`${base}/listening-report/all`}>{t("user.allTimeReport")}</Link>
            </li>
          </ul>
        </Section>
      </aside>
    </div>
  );
}
