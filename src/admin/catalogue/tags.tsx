import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, SearchField, Select } from "../../kit";
import { api, num, qs, tagUrl, useApi } from "../../lib";
import { Async, Empty, Pager } from "../../ui/base";
import { FILTERBAR, SCROLL, SEARCH, TABLE, useConfirm, useFlash, useQuery } from "../common";
import { t } from "../i18n";
import type { AdminTagList, TagDeleted } from "../../../shared/admin-content";

export function Tags() {
  const [sp, set] = useQuery();
  const term = sp.get("q") || "";
  const sort = sp.get("sort") || "uses";
  const page = sp.get("page") || "";
  const [text, setText] = useState(term);
  const [modal, ask] = useConfirm();
  const flash = useFlash();
  const q = useApi<AdminTagList>(`/admin/tags${qs({ q: term, sort: sort === "uses" ? "" : sort, page })}`);
  const search = (e: FormEvent) => {
    e.preventDefault();
    set({ q: text.trim() });
  };
  const askDelete = (g: { id: number; name: string; uses: number }) =>
    ask({
      title: t("admin.deleteTagTitle", { name: g.name }),
      action: t("admin.deleteTag"),
      danger: true,
      body: <p>{t("admin.deleteTagBody", { count: g.uses })}</p>,
      run: (note) =>
        api<TagDeleted>("/admin/tags/delete", { body: { id: g.id, note } }).then(() => {
          q.reload();
          flash.set({ ok: true, text: t("admin.deletedName", { name: g.name }) });
        }),
    });
  return (
    <>
      {modal}
      <div className={FILTERBAR}>
        <form className={SEARCH} onSubmit={search}>
          <SearchField value={text} onChange={setText} placeholder={t("admin.searchTags")} clearable />
        </form>
        <Select
          label={t("admin.sort")}
          value={sort}
          onChange={(v) => set({ sort: v === "uses" ? "" : v })}
          options={[
            ["uses", t("admin.mostUsed")],
            ["name", t("admin.aToZ")],
          ]}
        />
      </div>
      {flash.note}
      <Async q={q}>
        {(d) => (
          <>
            {d.items.length === 0 ? (
              <Empty>{t("admin.noTagsMatch")}</Empty>
            ) : (
              <div className={SCROLL}>
                <table className={TABLE}>
                  <thead>
                    <tr>
                      <th>{t("admin.colTag")}</th>
                      <th className="num">{t("admin.colUses")}</th>
                      <th className="num">{t("admin.colByListeners")}</th>
                      <th className="num">{t("admin.colImported")}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((g) => (
                      <tr key={g.id}>
                        <td>
                          <Link className="strong" to={tagUrl(g.name)}>
                            {g.name}
                          </Link>
                        </td>
                        <td className="num">{num(g.uses)}</td>
                        <td className="num">{num(g.users)}</td>
                        <td className="num">{num(g.imported ?? 0)}</td>
                        <td className="right">
                          <Button kind="link small" type="button" onClick={() => askDelete(g)}>
                            {t("admin.delete")}
                          </Button>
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
    </>
  );
}
