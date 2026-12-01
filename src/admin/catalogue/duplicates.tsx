import { Suspense, useState } from "react";
import { Link } from "react-router-dom";
import type { CatalogueMerged, DuplicateArtist, DuplicateArtistSearch } from "../../../shared/admin-content";
import { Button, SearchField } from "../../kit";
import { api, artistUrl, invalidate, qs, useApi } from "../../lib";
import { Async, Empty } from "../../ui/base";
import { COMPACT_LIST, WIDE_SEARCH, useConfirm, useFlash } from "../common";
import { t } from "../i18n";

const ROW = "flex items-center gap-[10px] py-1.5 flex-wrap";
const searchPath = (term: string) => `/admin/catalogue/artist-search${qs({ q: term })}`;

export function Duplicates() {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [selected, setSelected] = useState<DuplicateArtist[]>([]);
  const [target, setTarget] = useState<number | null>(null);
  const [merged, setMerged] = useState(new Set<number>());
  const [modal, ask] = useConfirm();
  const flash = useFlash();
  const kept = selected.find((artist) => artist.id === target) ?? selected[0];
  const remove = (id: number) => {
    setSelected((artists) => artists.filter((artist) => artist.id !== id));
    setTarget((keep) => (keep === id ? null : keep));
  };
  const toggle = (artist: DuplicateArtist) => {
    if (selected.some(({ id }) => id === artist.id)) remove(artist.id);
    else setSelected((artists) => [...artists, artist]);
  };
  const askMerge = () => {
    if (!kept) return;
    const remaining = selected.filter((artist) => artist.id !== kept.id);
    const count = remaining.length;
    ask({
      title: t("admin.mergeInto", { name: kept.name }),
      action: t("admin.mergeCount", { count }),
      danger: true,
      body: (
        <p>
          {t("admin.mergeArtistsBody", {
            names: remaining.map((artist) => `“${artist.name}”`).join(", "),
            name: kept.name,
          })}
        </p>
      ),
      run: async (note) => {
        while (remaining.length) {
          const source = remaining[0]!.id;
          await api<CatalogueMerged>("/admin/catalogue/merge", {
            body: { kind: "artist", source, target: kept.id, note },
          });
          remaining.shift();
          remove(source);
          setMerged((ids) => new Set(ids).add(source));
        }
        if (term) invalidate(searchPath(term));
        flash.set({ ok: true, text: t("admin.mergedArtistsInto", { count, name: kept.name }) });
      },
    });
  };
  return (
    <>
      {modal}
      <p className="muted">{t("admin.duplicatePickerIntro")}</p>
      {flash.note}
      <form
        className={WIDE_SEARCH}
        onSubmit={(event) => {
          event.preventDefault();
          setTerm(text.trim());
        }}
      >
        <SearchField value={text} onChange={setText} label={t("admin.searchArtists")} />
      </form>
      {term && (
        <Suspense fallback={<p className="muted small">{t("admin.searching")}</p>}>
          <ArtistResults key={term} term={term} selected={selected} merged={merged} toggle={toggle} />
        </Suspense>
      )}
      {kept && (
        <fieldset className="my-3 border border-site-line px-[14px] pb-[14px]">
          <legend>{t("admin.pickArtistToKeep")}</legend>
          <ul className={`${COMPACT_LIST} mb-3`}>
            {selected.map((artist) => (
              <li key={artist.id} className={ROW}>
                <label className={`${ROW} cursor-pointer grow`}>
                  <input
                    className="accent-site-accent"
                    type="radio"
                    name="duplicate-keep"
                    checked={artist.id === kept.id}
                    onChange={() => setTarget(artist.id)}
                  />
                  <ArtistName artist={artist} />
                </label>
                <Button
                  kind="btn ghost small"
                  type="button"
                  aria-label={t("admin.removeSelectedArtist", { name: artist.name })}
                  onClick={() => remove(artist.id)}
                >
                  {t("admin.remove")}
                </Button>
              </li>
            ))}
          </ul>
          <Button kind="btn danger small" type="button" disabled={selected.length < 2} onClick={askMerge}>
            {t("admin.keepMergeOthers", { name: kept.name, count: selected.length - 1 })}
          </Button>
        </fieldset>
      )}
    </>
  );
}

function ArtistName({ artist }: { artist: DuplicateArtist }) {
  return (
    <>
      <span className="grow">
        <b>{artist.name}</b>{" "}
        <Link className="muted small" to={artistUrl(artist.name)}>
          {t("admin.view")}
        </Link>
      </span>
      <span className="muted small">
        #{artist.id} · {t("admin.scrobbleCount", { count: artist.scrobbles })} ·{" "}
        {t("admin.trackCount", { count: artist.tracks })} · {t("admin.albumCount", { count: artist.albums })}
      </span>
    </>
  );
}

type ArtistResultsProps = {
  term: string;
  selected: DuplicateArtist[];
  merged: Set<number>;
  toggle: (artist: DuplicateArtist) => void;
};

function ArtistResults({ term, selected, merged, toggle }: ArtistResultsProps) {
  const q = useApi<DuplicateArtistSearch>(searchPath(term));
  return (
    <Async q={q}>
      {({ items }) => {
        const available = items.filter(({ id }) => !merged.has(id));
        if (!available.length) return <Empty>{t("admin.nothingMatches")}</Empty>;
        return (
          <ul className={`${COMPACT_LIST} max-h-[320px] overflow-auto`}>
            {available.map((artist) => (
              <li key={artist.id}>
                <label className={`${ROW} cursor-pointer grow`}>
                  <input
                    className="accent-site-accent"
                    type="checkbox"
                    checked={selected.some(({ id }) => id === artist.id)}
                    onChange={() => toggle(artist)}
                  />
                  <ArtistName artist={artist} />
                </label>
              </li>
            ))}
          </ul>
        );
      }}
    </Async>
  );
}
