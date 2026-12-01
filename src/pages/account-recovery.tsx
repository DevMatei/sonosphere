import { useState, type FormEvent } from "react";
import { Button, Input } from "../kit";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, TITLES, useAuth, useTitle, type ApiError } from "../lib";
import { useAction } from "../ui/base";
import type { Ok } from "../../shared/auth";
import { t, tx } from "../i18n";
import { TotpChallenge } from "../ui/totp";
import { useTurnstile } from "../ui/turnstile";
import type { LoginResult } from "../../shared/totp";

const focusOnMount = (el: HTMLElement | null) => el?.focus();

export function ForgotPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState("");
  const act = useAction();
  const robot = useTurnstile("forgot");
  useTitle(TITLES.forgot);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const turnstile = await robot.check();
      await api<Ok>("/auth/forgot", { body: { email, turnstile } });
      setSent(email);
    });
  };

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("auth.resetTitle")}</h1>
      {sent ? (
        <div className="card form">
          <h2 tabIndex={-1} ref={focusOnMount}>
            {t("auth.resetSentTitle")}
          </h2>
          <p>{tx("auth.resetSent", { email: <strong>{sent}</strong> })}</p>
          <p className="muted small">{t("auth.resetSpam")}</p>
        </div>
      ) : (
        <form className="form card" onSubmit={submit}>
          <p>{t("auth.resetIntro")}</p>
          <label>
            {t("auth.email")}
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              autoFocus
            />
          </label>
          {robot.view}
          {act.note}
          <Button kind="btn" loading={act.busy}>
            {t("auth.sendResetLink")}
          </Button>
        </form>
      )}
      <p>
        <Link to="/login">{t("auth.backToLogIn")}</Link>
      </p>
    </div>
  );
}

export function ResetPage() {
  const [sp] = useSearchParams();
  const token = sp.get("token") || "";
  const { setMe } = useAuth();
  const nav = useNavigate();
  const [pw, setPw] = useState("");
  const [twoFactor, setTwoFactor] = useState(false);
  const [expired, setExpired] = useState("");
  const act = useAction();
  useTitle(TITLES.reset);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api<LoginResult>("/auth/reset", { body: { token, password: pw } }).catch((e: ApiError) => {
        if (e.status !== 410) throw e;
        setExpired(e.message);
      });
      if (!r) return;
      if ("twoFactor" in r) {
        setPw("");
        setTwoFactor(true);
        return;
      }
      setMe(r.user);
      nav("/");
    });
  };

  if (twoFactor)
    return (
      <div className="wrap page narrow">
        <TotpChallenge
          onLogin={(r) => {
            setMe(r.user);
            nav(r.next);
          }}
        />
      </div>
    );

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("auth.newPasswordTitle")}</h1>
      {expired ? (
        <div className="card form">
          <p className="form-error" role="alert">
            {expired}
          </p>
          <p>
            <Link to="/forgot">{t("auth.requestNewResetLink")}</Link>
          </p>
        </div>
      ) : token ? (
        <form className="form card" onSubmit={submit}>
          <label>
            {t("auth.newPassword")}
            <Input
              type="password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoComplete="new-password"
              required
              minLength={8}
              autoFocus
            />
          </label>
          <p className="muted small">{t("auth.newPasswordHint")}</p>
          {act.note}
          <Button kind="btn" loading={act.busy}>
            {t("auth.savePassword")}
          </Button>
        </form>
      ) : (
        <div className="card form">
          <p>{tx("auth.resetMissingCode", { link: <Link to="/forgot">{t("auth.askForNewOne")}</Link> })}</p>
        </div>
      )}
    </div>
  );
}
