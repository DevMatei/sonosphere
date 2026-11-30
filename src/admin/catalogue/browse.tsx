import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, SearchField, Select } from "../../kit";
import { albumUrl, api, artistUrl, num, qs, trackUrl, useApi } from "../../lib";
import { Async, Empty, Pager } from "../../ui/base";
import { FILTERBAR, SCROLL, SEARCH, TABLE, useConfirm, useFlash, useQuery, type AdminKey } from "../common";
import { t } from "../i18n";
import type { Ok } from "../../../shared/auth";
import type { CatalogueItem, CatalogueSearch } from "../../../shared/admin-content";
import { DetailsDialog, MergeDialog, RenameDialog, TracklistDialog } from "./dialogs";

type KindKeys = Record<string, AdminKey>;
const SEARCH_KIND: KindKeys = {
  artist: "admin.searchArtists",
  album: "admin.searchAlbums",
  track: "admin.searchTracks",
};
const KIND_COUNT: KindKeys = { artist: "admin.artistCount", album: "admin.albumCount", track: "admin.trackCount" };

function itemUrl(kind: string, it: CatalogueItem) {
  if (kind === "artist") return artistUrl(it.name);
  if (kind === "album") return albumUrl(it.artist ?? "", it.name);
  return trackUrl(it.artist ?? "", it.name);
}

export function Browse() {
  const [sp, set] = useQuery();
  const kind = sp.get("kind") || "artist";
  const term = sp.get("q") || "";
  const page = sp.get("page") || "";
  const [text, setText] = useState(term);
  const [rename, setRename] = useState<CatalogueItem | null>(null);
  const [merge, setMerge] = useState<CatalogueItem | null>(null);
  const [editing, setEditing] = useState<CatalogueItem | null>(null);
  const [details, setDetails] = useState<CatalogueItem | null>(null);
  const [modal, ask] = useConfirm();
  const flash = useFlash();
  const q = useApi<CatalogueSearch>(`/admin/catalogue/search${qs({ kind, q: term, page })}`);
  const search = (e: FormEvent) => {
    e.preventDefault();
    set({ q: text.trim() });
  };
  const finished = (msg: string) => {
    q.reload();
    flash.set({ ok: true, text: msg });
  };
  const renamed = (msg: string) => {
    setRename(null);
    finished(msg);
  };
  const merged = (msg: string) => {
    setMerge(null);
    finished(msg);
  };
  const edited = (msg: string) => {
    setEditing(null);
    finished(msg);
  };
  const detailed = (msg: string) => {
    setDetails(null);
    finished(msg);
  };
  const askDelete = (item: CatalogueItem) =>
    ask({
      title: t("admin.deleteAlbumTitle", { name: item.name }),
      action: t("admin.delete"),
      danger: true,
      body: <p>{t("admin.deleteAlbumBody", { count: item.scrobbles })}</p>,
      run: (note) =>
        api<Ok>("/admin/catalogue/album-delete", { body: { id: item.id, note } }).then(() =>
          finished(t("admin.deletedName", { name: item.name }))
        ),
    });
  return (
    <>
      {modal}
      <div className={FILTERBAR}>
        <Select
          label={t("admin.kind")}
          value={kind}
          onChange={(v) => set({ kind: v === "artist" ? "" : v })}
          options={[
            ["artist", t("admin.kindArtists")],
            ["album", t("admin.kindAlbums")],
            ["track", t("admin.kindTracks")],
          ]}
        />
        <form className={SEARCH} onSubmit={search}>
          <SearchField value={text} onChange={setText} placeholder={t(SEARCH_KIND[kind])} clearable />
        </form>
      </div>
      {flash.note}
      <Async q={q}>
        {(d) => (
          <>
            <p className="muted small">{t(KIND_COUNT[kind], { count: d.total })}</p>
            {d.items.length === 0 ? (
              <Empty>{t("admin.nothingMatches")}</Empty>
            ) : (
              <div className={SCROLL}>
                <table className={TABLE}>
                  <thead>
                    <tr>
                      <th>{t("admin.colName")}</th>
                      {kind !== "artist" && <th>{t("admin.colArtist")}</th>}
                      {kind !== "track" && <th className="num">{t("admin.kindTracks")}</th>}
                      {kind === "artist" && <th className="num">{t("admin.kindAlbums")}</th>}
                      <th className="num">{t("admin.colScrobbles")}</th>
                      <th className="num">#</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((it) => (
                      <tr key={it.id}>
                        <td>
                          <Link className="strong" to={itemUrl(kind, it)}>
                            {it.name}
                          </Link>
                        </td>
                        {kind !== "artist" && <td>{it.artist}</td>}
                        {kind !== "track" && <td className="num">{num(it.tracks)}</td>}
                        {kind === "artist" && <td className="num">{num(it.albums)}</td>}
                        <td className="num">{num(it.scrobbles)}</td>
                        <td className="num muted small">{it.id}</td>
                        <td className="nowrap right">
                          <Button kind="link small" type="button" onClick={() => setRename(it)}>
                            {t("admin.rename")}
                          </Button>{" "}
                          <Button kind="link small" type="button" onClick={() => setDetails(it)}>
                            {t("admin.colDetails")}
                          </Button>{" "}
                          <Button kind="link small" type="button" onClick={() => setMerge(it)}>
                            {t("admin.mergeIntoEllipsis")}
                          </Button>
                          {kind === "album" && (
                            <>
                              {" "}
                              <Button kind="link small" type="button" onClick={() => setEditing(it)}>
                                {t("admin.trackList")}
                              </Button>{" "}
                              <Button kind="link small" type="button" onClick={() => askDelete(it)}>
                                {t("admin.delete")}
                              </Button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pager total={d.total} limit={d.limit} />
          </>
        )}
      </Async>
      {rename && <RenameDialog kind={kind} item={rename} close={() => setRename(null)} done={renamed} />}
      {merge && <MergeDialog kind={kind} item={merge} close={() => setMerge(null)} done={merged} />}
      {editing && <TracklistDialog item={editing} close={() => setEditing(null)} done={edited} />}
      {details && <DetailsDialog kind={kind} item={details} close={() => setDetails(null)} done={detailed} />}
    </>
  );
}
