import { ChevronIcon, LeftIcon, RightIcon } from "../../icons";
import { useEffect, useState, type FormEvent } from "react";
import { t } from "../../i18n";
import { Button, SearchField } from "../../kit";
import { useNavigate, useSearchParams } from "react-router-dom";
import { qs, searchTitle, useApi, useParam, useTitle } from "../../lib";
import { Async, Empty, Section } from "../../ui/base";
import { Grid, TrackList, UserList } from "../../ui/lists";
import { TagChips } from "../../ui/tags";
import type { SearchResults } from "../../../shared/search";
import { TopTabs } from "./shared";

const types = () => [
  ["all", t("music.topResults")],
  ["artists", t("music.artists")],
  ["albums", t("music.albums")],
  ["tracks", t("music.tracks")],
  ["tags", t("music.tags")],
  ["users", t("music.listeners")],
];

const noMusic = (d: SearchResults) => !d.artists.length && !d.albums.length && !d.tracks.length;

function SearchForm({ term, className }: { term: string; className: string }) {
  const nav = useNavigate();
  const [draft, setDraft] = useState(term);
  useEffect(() => setDraft(term), [term]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const query = draft.trim();
    if (query) nav(`/search?q=${encodeURIComponent(query)}`);
  };

  return (
    <form className={className} onSubmit={submit} role="search">
      <SearchField
        clearable
        value={draft}
        onChange={setDraft}
        label={t("music.searchHeading")}
        placeholder={t("music.searchPlaceholder")}
        autoFocus={!term}
      />
    </form>
  );
}

export function SearchPage() {
  const [sp] = useSearchParams();
  const term = sp.get("q") || "";
  const [type, setType] = useParam("type", "all");
  const page = type === "all" ? 1 : Number(sp.get("page")) || 1;
  const q = useApi<SearchResults>(term ? `/search${qs({ q: term, type, page })}` : null);
  useTitle(searchTitle(term));

  if (!term) {
    return (
      <div className="wrap page">
        <h1 className="page-title center">{t("music.searchHeading")}</h1>
        <div className="max-w-[640px] mx-auto">
          <SearchForm term={term} className="max-w-[720px] mb-6" />
        </div>
      </div>
    );
  }

  const results = (d: SearchResults) => {
    const allType = type === "all";
    const more = (k: keyof NonNullable<SearchResults["more"]>, label: string) => {
      if (!allType || !d.more?.[k]) return null;
      return (
        <p className="more-link">
          <Button kind="link" onClick={() => setType(k)}>
            {label} <ChevronIcon />
          </Button>
        </p>
      );
    };
    const social = !allType || noMusic(d);
    return (
      <>
        {[d.artists, d.albums, d.tracks, d.tags, d.users].every((x) => !x.length) && (
          <Empty>{allType ? t("music.noMusicFound", { term }) : t("music.noResultsFound", { term })}</Empty>
        )}
        {d.artists.length > 0 && (
          <Section title={t("music.artists")}>
            <Grid flush kind="artist" items={d.artists} />
            {more("artists", t("music.moreArtists"))}
          </Section>
        )}
        {d.albums.length > 0 && (
          <Section title={t("music.albums")}>
            <Grid flush kind="album" items={d.albums} />
            {more("albums", t("music.moreAlbums"))}
          </Section>
        )}
        {d.tracks.length > 0 && (
          <Section title={t("music.tracks")}>
            <TrackList items={d.tracks} showDuration />
            {more("tracks", t("music.moreTracks"))}
          </Section>
        )}
        {social && d.tags.length > 0 && (
          <Section title={t("music.tags")}>
            <TagChips tags={d.tags} />
          </Section>
        )}
        {social && d.users.length > 0 && (
          <Section title={t("music.listeners")}>
            <UserList items={d.users} />
          </Section>
        )}
        {!allType && (
          <div className="pager">
            <PagerSimple page={page} more={Object.values(d.more ?? {}).some(Boolean)} />
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <div className="wrap">
        <h1 className="page-title mt-7 mb-2">{t("music.searchResultsFor", { term })}</h1>
      </div>
      <TopTabs>
        {types().map(([k, l]) => (
          <Button key={k} kind={k === type ? "active" : ""} aria-pressed={k === type} onClick={() => setType(k)}>
            {l}
          </Button>
        ))}
      </TopTabs>
      <div className="wrap search-page">
        <div className="cols">
          <div className="main">
            <SearchForm term={term} className="mb-7" />
            <Async q={q}>{results}</Async>
          </div>
          <aside className="side">
            {type === "all" && q.data && !noMusic(q.data) && q.data.tags.length > 0 && (
              <Section title={t("music.tags")}>
                <TagChips tags={q.data.tags} />
              </Section>
            )}
            {type === "all" && q.data && !noMusic(q.data) && q.data.users.length > 0 && (
              <Section title={t("music.listeners")}>
                <UserList items={q.data.users.slice(0, 5)} avatar={40} />
              </Section>
            )}
            <Section title={t("music.cantFindIt")}>
              <p className="muted">{t("music.catalogueGrowsTracks")}</p>
              <Button kind="btn ghost" href="/scrobble">
                {t("music.scrobbleTrack")}
              </Button>
            </Section>
          </aside>
        </div>
      </div>
    </>
  );
}

function PagerSimple({ page, more }: { page: number; more: boolean }) {
  const [, setPage] = useParam("page", "1");
  return (
    <>
      <Button disabled={page <= 1} onClick={() => setPage(String(page - 1))}>
        <LeftIcon /> {t("music.previous")}
      </Button>
      <Button disabled={!more} onClick={() => setPage(String(page + 1))}>
        {t("music.next")} <RightIcon />
      </Button>
    </>
  );
}
