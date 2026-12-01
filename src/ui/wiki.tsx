import { RightIcon } from "../icons";
import { useState, type FormEvent } from "react";
import { t, tx } from "../i18n";
import { Button } from "../kit";
import { Markdown, MdEditor, plainMd } from "../md";
import { Link } from "react-router-dom";
import { api, date, qs, useApi, useAuth, userUrl, type ApiError } from "../lib";
import { Empty, Async, useAction } from "./base";
import { ReportButton } from "./shoutbox";
import type { ItemType } from "../../shared/catalog";
import type { WikiHistory, WikiRevision, WikiSaved, WikiVersion } from "../../shared/wiki";

export function WikiSummary({
  wiki,
  to,
  flush,
}: {
  wiki: Pick<WikiVersion, "content"> | null;
  to: string;
  flush?: boolean;
}) {
  if (!wiki)
    return (
      <p className="muted">
        {t("music.noWikiYet")}{" "}
        <Link to={to}>
          {t("music.startIt")} <RightIcon />
        </Link>
      </p>
    );
  const plain = plainMd(wiki.content)
    .replace(/\n{2,}/g, "\n\n")
    .trim();
  const short = plain.length > 420;
  const text = short ? plain.slice(0, 420).replace(/\s+\S*$/, "") + "… " : plain + " ";
  return (
    <p className={`max-w-[72ch] leading-[1.6] ${flush ? "m-0" : "mb-[26px]"}`}>
      {text}
      <Link to={to}>
        {short ? t("music.readMore") : t("music.viewWiki")} <RightIcon />
      </Link>
    </p>
  );
}
export function WikiPage({ type, id, title }: { type: ItemType; id: number; title: string }) {
  const { me } = useAuth();
  const q = useApi<WikiHistory>(`/wiki${qs({ type, id })}`);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [base, setBase] = useState(0);
  const [shown, setShown] = useState<number | null>(null);
  const [revision, setRevision] = useState<WikiRevision | null>(null);
  // pages of history beyond the first, newest first
  const [older, setOlder] = useState<WikiHistory | null>(null);
  const act = useAction();
  const more = useAction();
  const view = useAction();
  return (
    <Async q={q}>
      {(first) => {
        const versions = [...first.versions, ...(older?.versions ?? [])];
        const hasMore = (older ?? first).more;
        const showOlder = () =>
          more.run(async () => {
            const page = await api<WikiHistory>(`/wiki${qs({ type, id, before: versions.at(-1)!.version })}`);
            setOlder({ ...page, versions: [...(older?.versions ?? []), ...page.versions] });
          });
        const selected = versions.find((v) => v.version === shown) ?? versions[0];
        const current = selected?.id === revision?.id && revision ? revision : selected;
        const show = (v: WikiHistory["versions"][number]) =>
          view.run(async () => {
            if (v.truncated && revision?.id !== v.id) {
              setRevision(await api<WikiRevision>(`/wiki/revision${qs({ type, id, version: v.version })}`));
            }
            setShown(v.version);
          });
        const save = (e: FormEvent) => {
          e.preventDefault();
          act.run(async () => {
            try {
              await api<WikiSaved>("/wiki", { body: { type, id, content: text, base } });
            } catch (err) {
              // A newer version landed meanwhile: show it in the history, and let a second save replace it knowingly.
              if ((err as ApiError).status === 409) {
                const fresh = await api<WikiHistory>(`/wiki${qs({ type, id })}`);
                setBase(fresh.versions[0]?.version ?? 0);
                setOlder(null);
                q.reload();
              }
              throw err;
            }
            setEditing(false);
            setShown(null);
            setOlder(null);
            q.reload();
          });
        };
        const edit = () => {
          setText(current?.content || "");
          setBase(versions[0]?.version ?? 0);
          setEditing(true);
        };
        return (
          <div className="cols">
            <div className="main">
              {editing ? (
                <form onSubmit={save} className="form">
                  <div className="field-block">
                    <span className="field-label">{t("music.wikiFor", { title })}</span>
                    <MdEditor
                      label={t("music.wikiFor", { title })}
                      rows={14}
                      value={text}
                      onChange={setText}
                      maxLength={20000}
                      autoFocus
                    />
                  </div>
                  {act.note}
                  <div className="row">
                    <Button kind="btn" loading={act.busy}>
                      {t("music.saveVersion", { version: (versions[0]?.version ?? 0) + 1 })}
                    </Button>
                    <Button type="button" kind="btn ghost" onClick={() => setEditing(false)}>
                      {t("music.cancel")}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  {current ? <Markdown text={current.content} /> : <Empty>{t("music.noWikiFor", { title })}</Empty>}
                  {current && (
                    <p className="muted small">
                      {tx("music.wikiVersionLine", {
                        version: current.version,
                        author: current.author ? (
                          <Link to={userUrl(current.author)}>
                            <Username name={current.author} />
                          </Link>
                        ) : (
                          t("music.aDeletedUser")
                        ),
                        date: date(current.createdAt),
                      })}
                      {current.author !== me?.username && (
                        <>
                          {" "}
                          · <ReportButton type="wiki" id={current.id} label={t("music.reportVersion")} />
                        </>
                      )}
                    </p>
                  )}
                  {me ? (
                    (!first.locked || me.role !== "user") && (
                      <div className="mt-5">
                        <Button kind="btn" onClick={edit}>
                          {current ? t("music.editWiki") : t("music.writeWiki")}
                        </Button>
                      </div>
                    )
                  ) : (
                    <p>{tx("music.logInToEditWiki", { login: <Link to="/login">{t("music.logIn")}</Link> })}</p>
                  )}
                </>
              )}
            </div>
            <aside className="side">
              <h3>{t("music.history")}</h3>
              {versions.length ? (
                <ul className="plain">
                  {versions.map((v) => (
                    <li key={v.id}>
                      <Button
                        kind={"link" + (v === selected ? " on" : "")}
                        disabled={view.busy}
                        onClick={() => show(v)}
                      >
                        {t("music.version", { version: v.version })}
                      </Button>{" "}
                      <span className="muted small">
                        {v.author ? <Username name={v.author} /> : t("music.deleted")} · {date(v.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t("music.noVersions")}</p>
              )}
              {hasMore && (
                <Button kind="btn ghost" loading={more.busy} onClick={showOlder}>
                  {t("music.showOlderVersions")}
                </Button>
              )}
              {more.note}
              {view.note}
            </aside>
          </div>
        );
      }}
    </Async>
  );
}
import { Username } from "./username";
