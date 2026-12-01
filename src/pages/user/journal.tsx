import { PlusIcon, LeftIcon } from "../../icons";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Input } from "../../kit";
import { Markdown, MdEditor, plainMd } from "../../md";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ago,
  api,
  date,
  dateTime,
  invalidateAll,
  journalTitle,
  qs,
  TITLES,
  useApi,
  userUrl,
  useTitle,
} from "../../lib";
import { t } from "../../i18n";
import { logger } from "../../../shared/log";
import { Async, Avatar, Empty, Pager, Section, useAction } from "../../ui/base";
import { UserLabels } from "../../ui/user-labels";
import { Username } from "../../ui/username";
import { ReportButton, Shoutbox } from "../../ui/shoutbox";
import type {
  JournalDeleted,
  JournalList,
  JournalPost as JournalPostData,
  JournalSaved,
} from "../../../shared/journals";

export function Journal({ name, mine }: { name: string; mine: boolean }) {
  const [sp] = useSearchParams();
  const page = Number(sp.get("page")) || 1;
  const base = `${userUrl(name)}/journal`;
  const q = useApi<JournalList>(`/user/journal${qs({ name, page })}`);
  const empty = mine ? t("user.journalEmptyMine") : t("user.journalEmpty", { name });
  return (
    <div className="narrow-col">
      {mine && (
        <div className="toolbar">
          <h2>{t("user.yourJournal")}</h2>
          <Button kind="btn" href={`${base}/new`}>
            <PlusIcon /> {t("user.writePost")}
          </Button>
        </div>
      )}
      <Async q={q}>
        {(d) =>
          d.items.length ? (
            <>
              <ul className="journal-list">
                {d.items.map((j) => (
                  <li key={j.id}>
                    <h3>
                      <Link to={`${base}/${j.id}`}>{j.title}</Link>
                    </h3>
                    <p className="muted small">
                      {date(j.createdAt)} · {t("user.commentCount", { count: j.comments })}
                    </p>
                    <p className="prose">{plainMd(j.excerpt)}</p>
                  </li>
                ))}
              </ul>
              <Pager total={d.total} limit={d.limit} />
            </>
          ) : (
            <Empty>{empty}</Empty>
          )
        }
      </Async>
    </div>
  );
}

export function JournalPost({ name, id, mine }: { name: string; id: number; mine: boolean }) {
  const q = useApi<JournalPostData>(`/journal/${id}`);
  const title = q.data ? journalTitle(q.data.title, q.data.author.username) : null;
  useTitle(q.error?.status === 404 ? TITLES.notFound : title);
  const nav = useNavigate();
  const base = `${userUrl(name)}/journal`;
  const [confirm, setConfirm] = useState(false);
  const act = useAction();

  const remove = () =>
    act.run(async () => {
      await api<JournalDeleted>(`/journal/${id}`, { method: "DELETE" });
      invalidateAll();
      nav(base);
    });

  let deleteControls;
  if (confirm) {
    deleteControls = (
      <>
        <Button kind="btn danger small" type="button" loading={act.busy} onClick={remove}>
          {t("user.deleteThisPost")}
        </Button>
        <Button kind="link small" type="button" onClick={() => setConfirm(false)}>
          {t("user.keepIt")}
        </Button>
      </>
    );
  } else {
    deleteControls = (
      <Button kind="btn ghost small" type="button" onClick={() => setConfirm(true)}>
        {t("user.delete")}
      </Button>
    );
  }

  return (
    <Async q={q}>
      {(j) => (
        <article className="narrow-col journal-post">
          <p>
            <Link to={base}>
              <LeftIcon /> {t("user.nameJournal", { name })}
            </Link>
          </p>
          <h1 className="page-title">{j.title}</h1>
          <p className="muted small journal-by">
            <Avatar user={j.author} size={28} />{" "}
            <Link to={userUrl(j.author.username)}>
              <Username user={j.author} />
            </Link>{" "}
            <UserLabels name={j.author.username} /> · <span title={dateTime(j.createdAt)}>{date(j.createdAt)}</span>
            {j.updatedAt > j.createdAt + 60 && <> · {t("user.editedAgo", { ago: ago(j.updatedAt) })}</>}
          </p>
          <Markdown text={j.body} />
          <div className="row">
            {mine ? (
              <>
                <Button kind="btn ghost small" href={`${base}/${id}/edit`}>
                  {t("user.edit")}
                </Button>
                {deleteControls}
              </>
            ) : (
              <ReportButton type="journal" id={id} label={t("user.reportThisPost")} />
            )}
          </div>
          {act.note}
          <Section title={t("user.commentsTitle", { count: j.comments })}>
            <Shoutbox type="journal" id={id} word="comment" />
          </Section>
        </article>
      )}
    </Async>
  );
}

type Draft = { title: string; body: string };

const log = logger("journal");

// Unsaved work is kept on this device, so a reload or a closed tab doesn't lose a long post.
function readDraft(key: string): Draft | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (
      v &&
      typeof v === "object" &&
      "title" in v &&
      "body" in v &&
      typeof v.title === "string" &&
      typeof v.body === "string"
    )
      return { title: v.title, body: v.body };
  } catch (e) {
    log.debug("could not read journal draft", { key, error: e });
  }
  return null;
}

export function JournalEditor({ name, id }: { name: string; id?: number }) {
  const q = useApi<JournalPostData>(id ? `/journal/${id}` : null);
  const nav = useNavigate();
  const base = `${userUrl(name)}/journal`;
  const draftKey = `spin.journal.draft:${name}:${id ?? "new"}`;
  const [saved, setSaved] = useState<Draft | null>(id ? null : { title: "", body: "" });
  const [f, setF] = useState<Draft | null>(null);
  const [restored, setRestored] = useState(false);
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const draftWriteFailed = useRef(false);
  const act = useAction();
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; write: () => void } | null>(null);
  const flushDraft = useCallback(() => {
    const draft = pending.current;
    if (!draft) return;
    clearTimeout(draft.timer);
    pending.current = null;
    draft.write();
  }, []);

  useEffect(() => {
    if (id && q.data && !saved) setSaved({ title: q.data.title, body: q.data.body });
  }, [q.data]);
  useEffect(() => {
    if (!saved || f) return;
    const draft = readDraft(draftKey);
    const differs = draft && (draft.title !== saved.title || draft.body !== saved.body);
    setRestored(!!differs);
    setF(differs ? draft : saved);
  }, [saved]);
  const dirty = !!f && !!saved && (f.title !== saved.title || f.body !== saved.body);
  useEffect(() => {
    if (!f) return;
    if (pending.current) clearTimeout(pending.current.timer);
    const write = () => {
      try {
        if (dirty) localStorage.setItem(draftKey, JSON.stringify(f));
        else localStorage.removeItem(draftKey);
        draftWriteFailed.current = false;
        setDraftSaveFailed(false);
      } catch (e) {
        setDraftSaveFailed(true);
        if (draftWriteFailed.current) return;
        draftWriteFailed.current = true;
        log.debug("could not save journal draft", { key: draftKey, error: e });
      }
    };
    pending.current = { timer: setTimeout(flushDraft, 500), write };
  }, [dirty, draftKey, f, flushDraft]);
  useEffect(() => {
    window.addEventListener("pagehide", flushDraft);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      flushDraft();
    };
  }, [draftKey, flushDraft]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (id && q.error) return <Empty>{t("user.postMissing")}</Empty>;
  if (!f || !saved) return null;

  const forget = () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    try {
      localStorage.removeItem(draftKey);
    } catch (e) {
      log.debug("could not remove journal draft", { key: draftKey, error: e });
    }
  };
  const discard = () => {
    if (!window.confirm(t("user.confirmDiscardJournalDraft"))) return;
    forget();
    setRestored(false);
    setF(saved);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api<JournalSaved>(id ? `/journal/${id}` : "/journal", { method: id ? "PATCH" : "POST", body: f });
      forget();
      invalidateAll();
      nav(`${base}/${r.id}`);
    });
  };

  return (
    <form
      className="form narrow-col journal-form"
      onSubmit={save}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) flushDraft();
      }}
    >
      <h2>{id ? t("user.editPost") : t("user.newJournalPost")}</h2>
      {restored && (
        <p className="muted small" role="status">
          {t("user.draftRestored")}
        </p>
      )}
      {draftSaveFailed && (
        <p className="state error" role="alert">
          {t("user.draftSaveFailed")}
        </p>
      )}
      <label>
        {t("user.title")}
        <Input
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          maxLength={120}
          required
          autoFocus={!id}
        />
      </label>
      <div className="field-block">
        <span className="field-label">{t("user.post")}</span>
        <MdEditor
          label={t("user.post")}
          rows={16}
          value={f.body}
          onChange={(body) => setF((f) => ({ ...f!, body }))}
          maxLength={20000}
        />
      </div>
      {act.note}
      <div className="row">
        <Button kind="btn" loading={act.busy}>
          {id ? t("user.saveChanges") : t("user.publish")}
        </Button>
        <Button kind="btn ghost" href={id ? `${base}/${id}` : base}>
          {dirty ? t(draftSaveFailed ? "user.leaveWithoutDraft" : "user.keepDraftAndLeave") : t("user.cancel")}
        </Button>
        {dirty && (
          <Button kind="btn danger" type="button" disabled={act.busy} onClick={discard}>
            {t("user.discardJournalDraft")}
          </Button>
        )}
      </div>
    </form>
  );
}
