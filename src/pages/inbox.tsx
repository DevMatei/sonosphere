import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { ago, api, qs, useApi, useAuth, useTitle } from "../lib";
import type { Notifications, NotificationsRead } from "../../shared/notifications";
import { Async, Avatar, Empty, Pager } from "../ui/base";
import { NoticeText } from "../ui/notice";
import { t } from "../i18n";
import { updateUnreadCounts } from "../unread";

export function Inbox() {
  const [sp] = useSearchParams();
  const page = Number(sp.get("page")) || 1;
  const q = useApi<Notifications>(`/notifications${qs({ page })}`);
  const { me } = useAuth();
  const userId = me?.id;
  useTitle(t("messages.inbox"));

  useEffect(() => {
    const unread = q.data?.items.filter((n) => !n.read).map((n) => n.id) ?? [];
    if (!unread.length || userId === undefined) return;
    const id = userId;

    const controller = new AbortController();
    const { signal } = controller;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function acknowledge(retriesLeft: number) {
      try {
        const result = await api<NotificationsRead>("/notifications/read", { body: { ids: unread }, signal });
        if (!signal.aborted) updateUnreadCounts(id, { unread: result.unread });
      } catch (error) {
        if (signal.aborted || !retriesLeft) return;
        const status = (error as { status?: number }).status;
        if (status && status < 500 && status !== 408 && status !== 429) return;
        retry = setTimeout(() => void acknowledge(retriesLeft - 1), 1000 * (3 - retriesLeft));
        return;
      }
    }

    void acknowledge(2);
    return () => {
      clearTimeout(retry);
      controller.abort();
    };
  }, [q.data, userId]);

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("messages.inbox")}</h1>
      <Async q={q}>
        {(d) =>
          d.items.length ? (
            <>
              <ul className="feed">
                {d.items.map((n) => (
                  <li key={n.id} className={n.read ? "" : "unread"}>
                    {n.actor.username ? (
                      <Avatar user={{ username: n.actor.username, image: n.actor.image }} />
                    ) : (
                      <span className="avatar" />
                    )}
                    <div className="grow">
                      {!n.read && <span className="sr-only">{t("messages.unreadNotice")}: </span>}
                      <NoticeText n={n} me={me!.username} />
                    </div>
                    <span className="muted small nowrap">{ago(n.createdAt)}</span>
                  </li>
                ))}
              </ul>
              <Pager total={d.total} limit={d.limit} />
            </>
          ) : (
            <Empty>{t("messages.inboxEmpty")}</Empty>
          )
        }
      </Async>
    </div>
  );
}
