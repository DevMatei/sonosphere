import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, TITLES, useAuth, useTitle } from "../lib";
import type { Ok } from "../../shared/auth";
import { t, tx } from "../i18n";

export function VerifyPage() {
  const [approvalPending, setApprovalPending] = useState(false);
  const [sp] = useSearchParams();
  const token = sp.get("token") || "";
  const { me, refresh } = useAuth();
  const [state, setState] = useState<"working" | "done" | string>(token ? "working" : t("auth.verifyMissingCode"));
  useTitle(TITLES.verify);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    api<Ok & { approvalPending: boolean }>("/auth/verify", { body: { token } }).then(
      (result) => {
        setApprovalPending(result.approvalPending);
        setState("done");
        refresh();
      },
      (e) => setState(e instanceof Error ? e.message : String(e))
    );
  }, [token]);

  const failed = state !== "working" && state !== "done";
  let status = "";
  if (state === "working") status = t("auth.confirming");
  else if (state === "done") status = approvalPending ? t("auth.emailChangeApproved") : t("auth.emailConfirmed");
  let body = null;
  if (state === "done") {
    body = <p>{me ? <Link to="/">{t("auth.goHome")}</Link> : <Link to="/login">{t("auth.logIn")}</Link>}</p>;
  } else if (failed) {
    body = (
      <>
        <p className="form-error" role="alert">
          {state}
        </p>
        <p>
          {me ? (
            tx("auth.sendNewLink", {
              link: <Link to="/settings/account">{t("auth.accountSettingsLink")}</Link>,
            })
          ) : (
            <Link to="/login">{t("auth.logIn")}</Link>
          )}
        </p>
      </>
    );
  }

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("auth.confirmEmailTitle")}</h1>
      <div className="card form">
        <p role="status" hidden={failed}>
          {status}
        </p>
        {body}
      </div>
    </div>
  );
}
