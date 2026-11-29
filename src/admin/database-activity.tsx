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
        {({ computeQueryId, sessions, statements, statsSince }) => (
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
                          {row.queryId && statements?.some((statement) => statement.queryId === row.queryId) && (
                            <div>
                              <a href={`#query-${row.queryId}`}>{t("admin.databaseStatementStats")}</a>
                            </div>
                          )}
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
            <Section title={t("admin.databaseStatementStats")}>
              {statsSince && <p>{t("admin.databaseStatsSince", { value: statsSince })}</p>}
              {!statements ? (
                <Empty>{t("admin.databaseStatsUnavailable")}</Empty>
              ) : statements.length === 0 ? (
                <Empty>{t("admin.databaseNoStatements")}</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th>{t("admin.databaseQuery")}</th>
                        <th>{t("admin.databaseStatement")}</th>
                        <th>{t("admin.databaseCalls")}</th>
                        <th>{t("admin.databaseTotalMs")}</th>
                        <th>{t("admin.databaseMeanMs")}</th>
                        <th>{t("admin.databaseMaxMs")}</th>
                        <th>{t("admin.databaseReadBlocks")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {statements.map((statement) => (
                        <tr key={statement.queryId} id={`query-${statement.queryId}`}>
                          <td>{statement.queryId}</td>
                          <td>
                            {[statement.operation, statement.tables.join(", ")].filter(Boolean).join(": ") ||
                              t("admin.databaseUnknown")}
                          </td>
                          <td>{num(statement.calls)}</td>
                          <td>{num(Math.round(statement.totalMs))}</td>
                          <td>{num(Math.round(statement.meanMs))}</td>
                          <td>{num(Math.round(statement.maxMs))}</td>
                          <td>{num(statement.readBlocks)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          </>
        )}
      </Async>
    </Section>
  );
}
