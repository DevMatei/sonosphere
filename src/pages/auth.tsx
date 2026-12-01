import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { Button, Input } from "../kit";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, qs, TITLES, useApi, useAuth, useTitle } from "../lib";
import { useAction } from "../ui/base";
import { safeNext, type AuthConfig, type OAuthCreated, type OAuthPending } from "../../shared/auth";
import { oauthError as oauthErrorText, OAuthButtons } from "../ui/oauth";
import { t, tx } from "../i18n";
import { TotpChallenge } from "../ui/totp";
import { useTurnstile } from "../ui/turnstile";
import type { LoginResult } from "../../shared/totp";
import { fitsUsername } from "../../shared/users";

function Agreement() {
  return (
    <p className="muted small">
      {tx("auth.agreement", {
        terms: (
          <Link to="/terms" target="_blank">
            {t("auth.termsLink")}
          </Link>
        ),
        privacy: (
          <Link to="/privacy" target="_blank">
            {t("auth.privacyLink")}
          </Link>
        ),
      })}
    </p>
  );
}

export function AuthPage({ mode }: { mode: "login" | "join" }) {
  const { me, setMe } = useAuth();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const next = safeNext(sp.get("next"));
  const [f, setF] = useState({ username: "", email: "", password: "" });
  const [twoFactor, setTwoFactor] = useState(sp.get("twoFactor") === "1");
  const act = useAction();
  const robot = useTurnstile(mode === "login" ? "login" : "signup");
  const config = useApi<AuthConfig>("/auth/config").data;
  const oauthError = oauthErrorText(sp.get("oauth"));
  const login = mode === "login";
  const rulesId = useId();
  useTitle(login ? TITLES.login : TITLES.join);
  if (me) return <Navigate to={next} replace />;

  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      if (!login && !fitsUsername(f.username)) throw new Error(t("auth.usernameRules"));
      const turnstile = await robot.check();
      const r = await api<LoginResult>(`/auth/${login ? "login" : "signup"}`, { body: { ...f, turnstile, next } });
      if ("twoFactor" in r) {
        setF({ ...f, password: "" });
        setTwoFactor(true);
        return;
      }
      setMe(r.user);
      nav(login || next !== "/" ? next : "/welcome");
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
      <h1 className="page-title">{login ? t("auth.logIn") : t("auth.joinSonosphere")}</h1>
      <form className="form card" onSubmit={submit}>
        {oauthError && (
          <p className="form-error" role="alert">
            {oauthError}
          </p>
        )}
        <OAuthButtons providers={config?.oauth ?? []} next={next} />
        <label>
          {login ? t("auth.usernameOrEmail") : t("auth.username")}
          <Input
            aria-label={login ? t("auth.usernameOrEmail") : t("auth.username")}
            value={f.username}
            onChange={set("username")}
            autoComplete="username"
            required
            autoFocus
            maxLength={login ? 200 : 15}
            aria-describedby={login ? undefined : rulesId}
          />
        </label>
        {!login && (
          <p id={rulesId} className="muted small">
            {t("auth.usernameRules")}
          </p>
        )}
        {!login && (
          <label>
            {t("auth.email")}
            <Input
              aria-label={t("auth.email")}
              type="email"
              value={f.email}
              onChange={set("email")}
              autoComplete="email"
              required
            />
          </label>
        )}
        <label>
          {t("auth.password")}
          <Input
            aria-label={t("auth.password")}
            type="password"
            value={f.password}
            onChange={set("password")}
            autoComplete={login ? "current-password" : "new-password"}
            required
            minLength={login ? undefined : 8}
          />
        </label>
        {robot.view}
        {!login && <Agreement />}
        {act.note}
        <Button kind="btn" loading={act.busy}>
          {login ? t("auth.logIn") : t("auth.createAccount")}
        </Button>
      </form>
      {login ? (
        <>
          <p>
            <Link to="/forgot">{t("auth.forgotPassword")}</Link>
          </p>
          <p>
            {tx("auth.newHere", {
              link: <Link to={`/join${qs({ next: sp.get("next") })}`}>{t("auth.createAnAccount")}</Link>,
            })}
          </p>
        </>
      ) : (
        <p>
          {tx("auth.haveAccount", {
            link: <Link to={`/login${qs({ next: sp.get("next") })}`}>{t("auth.logIn")}</Link>,
          })}
        </p>
      )}
    </div>
  );
}

export function OAuthJoinPage() {
  const { me, setMe } = useAuth();
  const nav = useNavigate();
  const q = useApi<OAuthPending>("/auth/oauth/pending");
  const [name, setName] = useState<string | null>(null);
  const act = useAction();
  useTitle(TITLES.join);
  if (me) return <Navigate to="/" replace />;
  const username = name ?? q.data?.username ?? "";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api<OAuthCreated>("/auth/oauth/complete", { body: { username } });
      setMe(r.user);
      nav(r.next === "/" ? "/welcome" : r.next);
    });
  };

  let body = null;
  if (q.error) {
    body = (
      <div className="card form">
        <p className="form-error" role="alert">
          {q.error.message}
        </p>
        <p>
          <Link to="/join">{t("auth.backToJoin")}</Link>
        </p>
      </div>
    );
  } else if (q.data) {
    body = (
      <form className="form card" onSubmit={submit}>
        <p>{tx("auth.oauthSigningUp", { provider: q.data.provider, email: <strong>{q.data.email}</strong> })}</p>
        <label>
          {t("auth.username")}
          <Input
            value={username}
            onChange={(e) => setName(e.target.value)}
            autoComplete="username"
            required
            autoFocus
            maxLength={15}
          />
        </label>
        <p className="muted small">{t("auth.oauthUsernameHint")}</p>
        <Agreement />
        {act.note}
        <Button kind="btn" loading={act.busy}>
          {t("auth.createAccount")}
        </Button>
      </form>
    );
  }

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("auth.joinSonosphere")}</h1>
      {body}
    </div>
  );
}
