import { useEffect, useState } from "react";
import { Button, Input, Select } from "../../kit";
import { ago, api, num, qs, useApi } from "../../lib";
import { Async, Empty } from "../../ui/base";
import { CHECK, FILTERBAR, PICKED_ROW, SCROLL, TABLE, useConfirm, useFlash, useQuery, type AdminKey } from "../common";
import { t } from "../i18n";
import type { OrphanList, OrphansDeleted } from "../../../shared/admin-content";

const ORPHANS_NOTE: Record<string, AdminKey> = {
  artist: "admin.orphansNoteArtist",
  album: "admin.orphansNoteAlbum",
  track: "admin.orphansNoteTrack",
};
const ORPHAN_COUNT: Record<string, AdminKey> = {
  artist: "admin.orphanedArtists",
  album: "admin.orphanedAlbums",
  track: "admin.orphanedTracks",
};
const DELETE_KIND: Record<string, AdminKey> = {
  artist: "admin.deleteArtists",
  album: "admin.deleteAlbums",
  track: "admin.deleteTracks",
};
const DELETE_SELECTED: Record<string, AdminKey> = {
  artist: "admin.deleteSelectedArtists",
  album: "admin.deleteSelectedAlbums",
  track: "admin.deleteSelectedTracks",
};

export function Orphans() {
  const [sp, set] = useQuery();
  const kind = sp.get("kind") || "track";
  const imported = sp.get("imported") || "";
  const q = useApi<OrphanList>(`/admin/catalogue/orphans${qs({ kind, imported })}`);
  const [modal, ask] = useConfirm();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const flash = useFlash();
  useEffect(() => setPicked(new Set()), [kind, imported]);
  const deletePicked = async (note: string) => {
    const r = await api<OrphansDeleted>("/admin/catalogue/orphans/delete", { body: { kind, ids: [...picked], note } });
    setPicked(new Set());
    q.reload();
    const text = r.skipped
      ? t("admin.orphansDeletedSkipped", { deleted: num(r.deleted), skipped: num(r.skipped) })
      : t("admin.orphansDeleted", { deleted: num(r.deleted) });
    flash.set({ ok: true, text });
  };
  const askDelete = () =>
    ask({
      title: t(DELETE_KIND[kind], { count: picked.size }),
      action: t("admin.delete"),
      danger: true,
      body: <p>{t(DELETE_SELECTED[kind])}</p>,
      run: deletePicked,
    });
  const togglePick = (id: number, on: boolean) => {
    const n = new Set(picked);
    if (on) n.add(id);
    else n.delete(id);
    setPicked(n);
  };
  return (
    <>
      {modal}
      <div className={FILTERBAR}>
        <Select
          label={t("admin.kind")}
          value={kind}
          onChange={(v) => set({ kind: v === "track" ? "" : v })}
          options={[
            ["track", t("admin.kindTracks")],
            ["album", t("admin.kindAlbums")],
            ["artist", t("admin.kindArtists")],
          ]}
        />
        <label className={CHECK}>
          <Input
            type="checkbox"
            checked={imported === "1"}
            onChange={(e) => set({ imported: e.target.checked ? "1" : "" })}
          />{" "}
          {t("admin.includeImported")}
        </label>
      </div>
      <p className="muted small">{t(ORPHANS_NOTE[kind])}</p>
      {flash.note}
      <Async q={q}>
        {(d) => {
          const all = picked.size === d.items.length;
          const toggleAll = () => setPicked(new Set(all ? [] : d.items.map((x) => x.id)));
          return (
            <>
              <div className="bulk-bar">
                <b>{t(ORPHAN_COUNT[kind], { count: d.total })}</b>
                {d.total > d.items.length && (
                  <span className="muted small">{t("admin.showingNewest", { count: d.items.length })}</span>
                )}
                {d.items.length > 0 && (
                  <Button kind="link small" type="button" onClick={toggleAll}>
                    {all ? t("admin.selectNone") : t("admin.selectAll")}
                  </Button>
                )}
                {picked.size > 0 && (
                  <Button kind="btn danger small" type="button" onClick={askDelete}>
                    {t("admin.deleteSelected", { count: picked.size })}
                  </Button>
                )}
              </div>
              {d.items.length === 0 ? (
                <Empty>{t("admin.nothingToClean")}</Empty>
              ) : (
                <div className={SCROLL}>
                  <table className={TABLE}>
                    <tbody>
                      {d.items.map((x) => (
                        <tr key={x.id} className={picked.has(x.id) ? PICKED_ROW : ""}>
                          <td className="w-7">
                            <Input
                              type="checkbox"
                              aria-label={t("admin.selectItem", { name: x.name })}
                              checked={picked.has(x.id)}
                              onChange={(e) => togglePick(x.id, e.target.checked)}
                            />
                          </td>
                          <td>
                            <b>{x.name}</b>
                            {x.artist && <span className="muted"> {t("admin.byName", { name: x.artist })}</span>}
                          </td>
                          <td className="num muted small">
                            {x.basePlaycount ? t("admin.importedPlays", { count: x.basePlaycount }) : ""}
                          </td>
                          <td className="nowrap muted small">{t("admin.addedAgo", { ago: ago(x.createdAt) })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          );
        }}
      </Async>
    </>
  );
}
