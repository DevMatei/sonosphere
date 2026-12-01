import { Link, useSearchParams } from "react-router-dom";
import type { QuarantinedMirrors } from "../../shared/relay";
import { Button } from "../kit";
import { api, dateTime, num, useApi, useTitle } from "../lib";
import { Async, Empty, Pager, Section, useAction } from "../ui/base";
import { adminUrl, SCROLL, TABLE } from "./common";
import { t } from "./i18n";

export function RelayMirrors() {
  const [params] = useSearchParams();
  const page = params.get("page") || "1";
  const q = useApi<QuarantinedMirrors>(`/admin/relay-mirrors?page=${encodeURIComponent(page)}`);
  const action = useAction({ immediate: true });
  useTitle(t("admin.relayMirrors"));

  function retry(id: number, attempts: number) {
    void action.run(async () => {
      try {
        await api(`/admin/relay-mirrors/${id}/retry`, { body: { attempts } });
        return t("admin.relayRetryQueued");
      } finally {
        q.reload();
      }
    });
  }

  return (
    <Section
      title={t("admin.relayMirrors")}
      aside={
        <Button kind="btn ghost small" disabled={q.loading || action.busy} onClick={q.reload}>
          {t("admin.relayRefresh")}
        </Button>
      }
    >
      <p className="muted small">{t("admin.relayMirrorsHint")}</p>
      {action.note}
      <Async q={q}>
        {({ items, total, limit }) => (
          <>
            {items.length === 0 ? (
              <Empty>{t("admin.relayMirrorsEmpty")}</Empty>
            ) : (
              <div className={SCROLL}>
                <table className={TABLE}>
                  <thead>
                    <tr>
                      <th>{t("admin.relayBatch")}</th>
                      <th>{t("admin.relayAccount")}</th>
                      <th>{t("admin.relayListens")}</th>
                      <th>{t("admin.relayReceived")}</th>
                      <th>{t("admin.relayFailed")}</th>
                      <th>{t("admin.relayAttempts")}</th>
                      <th>{t("admin.relayAction")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => (
                      <tr key={row.id}>
                        <td>{num(row.id)}</td>
                        <td>
                          <Link to={adminUrl(row.username)}>{row.username}</Link>
                        </td>
                        <td>
                          {row.playingNow
                            ? t("admin.relayPlayingNow")
                            : row.listenCount === null
                              ? t("admin.databaseUnknown")
                              : num(row.listenCount)}
                        </td>
                        <td>{dateTime(row.createdAt)}</td>
                        <td>{dateTime(row.failedAt)}</td>
                        <td>{num(row.attempts)}</td>
                        <td>
                          {row.canRetry ? (
                            <Button
                              kind="btn ghost small"
                              disabled={q.loading || action.busy}
                              onClick={() => retry(row.id, row.attempts)}
                            >
                              {t("admin.relayRetry")}
                            </Button>
                          ) : (
                            <span className="muted">{t("admin.relayRetryUnavailable")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pager total={total} limit={limit} />
          </>
        )}
      </Async>
    </Section>
  );
}
