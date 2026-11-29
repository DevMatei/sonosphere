import type { DatabaseSnapshot } from "../../shared/admin";
import { Button } from "../kit";
import { api, num, useApi, useTitle } from "../lib";
import { Async, Empty, Section } from "../ui/base";
import { t } from "./i18n";
import { useFlash } from "./common";

export function DatabaseActivity() {
  const q = useApi<DatabaseSnapshot>("/admin/database-activity");
  const restart = useFlash();
  const title = t("admin.databaseActivity");
  useTitle(title);
  return (
    <Section title={title}>
      <p>{t("admin.databaseActivityHint")}</p>
      <Button kind="btn ghost" onClick={q.reload}>
        {t("admin.databaseRefresh")}
      </Button>
      <Button
        kind="btn danger"
        onClick={() => {
          if (!window.confirm(t("admin.databaseRestartConfirm"))) return;
          void restart.run(async () => {
            await api("/admin/database-restart", { method: "POST", body: {} });
            return t("admin.databaseRestartQueued");
          });
        }}
      >
        {t("admin.databaseRestart")}
      </Button>
      {restart.note}
      <Async q={q}>
        {({ computeQueryId, sessions }) => (
          <>
            <p>{t("admin.databaseQuerySetting", { value: computeQueryId })}</p>
            {sessions.length === 0 ? (
              <Empty>{t("admin.databaseIdle")}</Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>{t("admin.databaseQuery")}</th>
                      <th>{t("admin.databasePid")}</th>
                      <th>{t("admin.databaseBackend")}</th>
                      <th>{t("admin.databaseState")}</th>
                      <th>{t("admin.databaseWait")}</th>
                      <th>{t("admin.databaseBlockers")}</th>
                      <th>{t("admin.databaseQueryAge")}</th>
                      <th>{t("admin.databaseTransactionAge")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((row) => (
                      <tr key={row.pid}>
                        <td>
                          {row.queryId ??
                            (row.fingerprint
                              ? t("admin.databaseFingerprint", { value: row.fingerprint.slice(0, 12) })
                              : t("admin.databaseUnknown"))}
                        </td>
                        <td>{row.pid}</td>
                        <td>
                          {t(row.backendType === "parallel worker" ? "admin.databaseParallel" : "admin.databaseClient")}
                        </td>
                        <td>{row.state}</td>
                        <td>{[row.waitType, row.waitEvent].filter(Boolean).join(": ") || t("admin.databaseNoWait")}</td>
                        <td>{row.blockers.join(", ") || t("admin.databaseNoWait")}</td>
                        <td>{row.querySeconds === null ? t("admin.databaseUnknown") : num(row.querySeconds)}</td>
                        <td>
                          {row.transactionSeconds === null ? t("admin.databaseUnknown") : num(row.transactionSeconds)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Async>
    </Section>
  );
}
