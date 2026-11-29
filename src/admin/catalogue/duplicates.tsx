import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../kit";
import { api, artistUrl, useApi } from "../../lib";
import { Async, Empty } from "../../ui/base";
import { useConfirm, useFlash } from "../common";
import { t } from "../i18n";
import type { CatalogueDuplicates, CatalogueMerged } from "../../../shared/admin-content";

const GROUP = "border border-site-line pt-[10px] px-[14px] pb-[14px]";
const RADIO = "flex items-center gap-[10px] py-1.5 flex-wrap cursor-pointer";

export function Duplicates() {
  const q = useApi<CatalogueDuplicates>("/admin/catalogue/duplicates");
  const [modal, ask] = useConfirm();
  const [target, setTarget] = useState<Record<number, number>>({});
  const flash = useFlash();
  return (
    <>
      {modal}
      <p className="muted">{t("admin.duplicatesIntro")}</p>
      {flash.note}
      <Async q={q}>
        {(d) => {
          if (d.groups.length === 0) return <Empty>{t("admin.noDuplicates")}</Empty>;
          return (
            <div className="grid gap-3">
              {d.groups.map((g, gi) => {
                const keep = target[gi] ?? g[0].id;
                const kept = g.find((a) => a.id === keep)!;
                const rest = g.filter((a) => a.id !== keep);
                const mergeAll = async (note: string) => {
                  let done = 0;
                  for (const a of rest) {
                    await api<CatalogueMerged>("/admin/catalogue/merge", {
                      body: { kind: "artist", source: a.id, target: keep, note },
                    });
                    done++;
                  }
                  q.reload();
                  flash.set({ ok: true, text: t("admin.mergedArtistsInto", { count: done, name: kept.name }) });
                };
                const askMerge = () =>
                  ask({
                    title: t("admin.mergeInto", { name: kept.name }),
                    action: t("admin.mergeCount", { count: rest.length }),
                    danger: true,
                    body: (
                      <p>
                        {t("admin.mergeArtistsBody", {
                          names: rest.map((a) => `“${a.name}”`).join(", "),
                          name: kept.name,
                        })}
                      </p>
                    ),
                    run: mergeAll,
                  });
                return (
                  <div key={g.map((a) => a.id).join("-")} className={GROUP}>
                    <ul className="list-none m-[0_0_10px] p-0">
                      {g.map((a) => (
                        <li key={a.id}>
                          <label className={RADIO}>
                            <input
                              className="accent-site-accent"
                              type="radio"
                              name={`dup-${gi}`}
                              checked={a.id === keep}
                              onChange={() => setTarget({ ...target, [gi]: a.id })}
                            />
                            <span className="grow">
                              <b>{a.name}</b>{" "}
                              <Link className="muted small" to={artistUrl(a.name)}>
                                {t("admin.view")}
                              </Link>
                            </span>
                            <span className="muted small">
                              {t("admin.scrobbleCount", { count: a.scrobbles })} ·{" "}
                              {t("admin.trackCount", { count: a.tracks })} ·{" "}
                              {t("admin.albumCount", { count: a.albums })}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <Button kind="btn ghost small" type="button" onClick={askMerge}>
                      {t("admin.keepMergeOthers", { name: kept.name, count: rest.length })}
                    </Button>
                  </div>
                );
              })}
            </div>
          );
        }}
      </Async>
    </>
  );
}
