import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, Input, useConfirm } from "../../kit";
import { api, date, mergeProfile, useApi, useAuth, type Ok } from "../../lib";
import { t } from "../../i18n";
import { oauthError, OAuthMark, oauthStart } from "../../ui/oauth";
import { Section, useAction } from "../../ui/base";
import { SessionSettings } from "../../ui/sessions";
import { TotpSettings } from "../../ui/totp";
import { UsernameSettings } from "../../ui/username-settings";
import type { Logins } from "../../../shared/auth";
import type { ProfileSaved } from "../../../shared/account";
import { ConfirmField } from "./shared";

// The OAuth round trip reports back in ?oauth= (a problem) or ?linked=.
function SignInMethods() {
  const { me } = useAuth();
  const q = useApi<Logins>("/me/logins");
  const act = useAction();
  const [sp, setSp] = useSearchParams();
  const error = oauthError(sp.get("oauth"));
  const linked = sp.get("linked");
  if (q.data?.providers.length === 0 && !error && !linked) return null;
  const connectedCount = q.data?.providers.filter((p) => p.connected).length ?? 0;
  const lastWayIn = !me!.hasPassword && connectedCount === 1;

  const disconnect = (id: string) =>
    act.run(async () => {
      await api<Ok>("/me/logins/unlink", { body: { provider: id } });
      setSp({}, { replace: true });
      q.reload();
    });

  return (
    <Section title={t("settings.signInMethods")}>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {linked && !error && <p className="form-ok">{t("settings.linkedOk")}</p>}
      {q.error && (
        <div role="alert">
          <p className="form-error">{q.error.message}</p>
          <Button type="button" kind="btn ghost small" onClick={q.reload}>
            {t("settings.tryAgain")}
          </Button>
        </div>
      )}
      <ul className="plain">
        {q.data?.providers.map((p) => (
          <li key={p.id} className="row between">
            <span className="oauth-row">
              <span className={`oauth-chip oauth-${p.id}`}>
                <OAuthMark id={p.id} />
              </span>
              <b>{p.label}</b>{" "}
              <span className="muted small">
                {p.connected
                  ? t("settings.loginConnectedSince", {
                      name: p.connected.name || t("settings.loginConnected"),
                      date: date(p.connected.since),
                    })
                  : t("settings.loginNotConnected")}
              </span>
            </span>
            {p.connected ? (
              <Button
                kind="btn ghost small"
                disabled={lastWayIn}
                aria-describedby={lastWayIn ? "login-password-prerequisite" : undefined}
                onClick={() => disconnect(p.id)}
              >
                {t("settings.disconnect")}
              </Button>
            ) : (
              <Button kind="btn ghost small" href={oauthStart(p.id, "link")}>
                {t("settings.connect")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {lastWayIn && (
        <p id="login-password-prerequisite" className="muted small">
          <a href="#account-password">{t("settings.setPasswordFirst")}</a>
        </p>
      )}
      {act.note}
    </Section>
  );
}

export function AccountSettings() {
  const { me, setMe, refresh } = useAuth();
  const nav = useNavigate();
  const [emailDraft, setEmailDraft] = useState<string | null>(null);
  const email = emailDraft ?? me!.email;
  const [pw, setPw] = useState({ current: "", next: "" });
  const [del, setDel] = useState("");
  const resend = useAction();
  const emailAct = useAction();
  const pwAct = useAction();
  const delAct = useAction();
  const c = useConfirm();

  const resendLink = () =>
    resend.run(async () => {
      await api<Ok>("/me/verify", { body: {} });
      return t("settings.verifyResent", { email: me!.email });
    });

  const submitEmail = (e: FormEvent) => {
    e.preventDefault();
    emailAct.run(async () => {
      if (email.trim().toLowerCase() === me!.email) return t("settings.emailSame");
      const u = (await api<ProfileSaved>("/me", { method: "PATCH", body: { email } })).user;
      setMe(mergeProfile(me, u));
      setEmailDraft(null);
      return t("settings.emailApproveFirst", { email: u.pendingEmail ?? email });
    });
  };

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    pwAct.run(async () => {
      const had = me!.hasPassword;
      await api<Ok>("/me/password", { body: pw });
      setPw({ current: "", next: "" });
      if (!had) {
        await refresh();
        return t("settings.passwordSet");
      }
      return t("settings.passwordChanged");
    });
  };

  const submitDelete = (e: FormEvent) => {
    e.preventDefault();
    c.ask({
      title: t("settings.deleteAccountConfirmTitle"),
      body: t("settings.deleteAccountConfirmBody"),
      action: t("settings.deleteMyAccount"),
      danger: true,
      run: () =>
        delAct.run(async () => {
          await api<Ok>("/me/delete", { body: { password: del } });
          setMe(null);
          nav("/");
        }),
    });
  };

  return (
    <>
      {c.dialog}
      <UsernameSettings />
      <Section title={t("settings.email")}>
        <form className="form" onSubmit={submitEmail}>
          <p className="muted small">
            {me!.emailVerified ? (
              t("settings.emailConfirmed", { email: me!.email })
            ) : (
              <>
                {t("settings.emailNotConfirmed", { email: me!.email })}{" "}
                <Button
                  kind="link small"
                  type="button"
                  onClick={resendLink}
                  loading={resend.busy}
                  disabled={resend.busy}
                >
                  {t("settings.sendLinkAgain")}
                </Button>
              </>
            )}
            {me!.pendingEmail && <> {t("settings.emailPending", { email: me!.pendingEmail })}</>}
          </p>
          {resend.note}
          <label>
            {t("settings.emailAddress")}
            <Input type="email" value={email} onChange={(e) => setEmailDraft(e.target.value)} required />
          </label>
          {emailAct.note}
          <Button kind="btn" loading={emailAct.busy}>
            {t("settings.updateEmail")}
          </Button>
        </form>
      </Section>
      <Section title={t("settings.password")}>
        <form className="form" onSubmit={submitPassword}>
          {!me!.hasPassword && <p className="muted small">{t("settings.noPasswordHint")}</p>}
          {me!.hasPassword && (
            <label>
              {t("settings.currentPassword")}
              <Input
                type="password"
                value={pw.current}
                onChange={(e) => setPw({ ...pw, current: e.target.value })}
                required
                autoComplete="current-password"
              />
            </label>
          )}
          <label>
            {t("settings.newPassword")}
            <Input
              id="account-password"
              type="password"
              value={pw.next}
              onChange={(e) => setPw({ ...pw, next: e.target.value })}
              required
              minLength={8}
              autoComplete="new-password"
            />
          </label>
          {pwAct.note}
          <Button kind="btn" loading={pwAct.busy}>
            {me!.hasPassword ? t("settings.changePassword") : t("settings.setPassword")}
          </Button>
        </form>
      </Section>
      <SignInMethods />
      <TotpSettings />
      <SessionSettings />
      <Section title={t("settings.deleteAccount")}>
        <form className="form" onSubmit={submitDelete}>
          <p>{t("settings.deleteAccountHint")}</p>
          <ConfirmField value={del} onChange={setDel} />
          {delAct.note}
          <Button kind="btn danger" loading={delAct.busy} disabled={!me!.hasPassword}>
            {t("settings.deleteMyAccount")}
          </Button>
        </form>
      </Section>
    </>
  );
}
