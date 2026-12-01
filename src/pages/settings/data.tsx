import { useState, type FormEvent } from "react";
import { Button, useConfirm } from "../../kit";
import { api, useAuth } from "../../lib";
import { t, tx } from "../../i18n";
import { Section, useAction } from "../../ui/base";
import { Username } from "../../ui/username";
import type { ScrobblesCleared } from "../../../shared/account";
import { ConfirmField } from "./shared";

export function DataSettings() {
  const { me } = useAuth();
  const [pw, setPw] = useState("");
  const act = useAction();
  const c = useConfirm();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    c.ask({
      title: me?.impersonating
        ? t("settings.clearConfirmTitleAs", { name: me.username })
        : t("settings.clearConfirmTitle"),
      body: me?.impersonating
        ? t("settings.clearConfirmBodyAs", { name: me.username })
        : t("settings.clearConfirmBody"),
      action: t("settings.deleteAllScrobbles"),
      danger: true,
      run: () =>
        act.run(async () => {
          const r = await api<ScrobblesCleared>("/me/clear-scrobbles", { body: { password: pw } });
          setPw("");
          return t("settings.scrobblesDeleted", { count: r.deleted });
        }),
    });
  };

  return (
    <>
      {c.dialog}
      <Section title={t("settings.importHistory")}>
        <p>{t("settings.importHint")}</p>
        <Button kind="btn" href="/import">
          {t("settings.importHistory")}
        </Button>
      </Section>
      <Section title={t("settings.exportScrobbles")}>
        <p>{t("settings.exportScrobblesHint")}</p>
        <div className="row">
          <Button kind="btn" href="/api/me/export?format=csv" download>
            {t("settings.downloadCsv")}
          </Button>
          <Button kind="btn ghost" href="/api/me/export?format=json" download>
            {t("settings.downloadJson")}
          </Button>
        </div>
      </Section>
      <Section title={t("settings.exportLoved")}>
        <p>{t("settings.exportLovedHint")}</p>
        <div className="row">
          <Button kind="btn" href="/api/me/export?format=csv&what=loved" download>
            {t("settings.downloadCsv")}
          </Button>
          <Button kind="btn ghost" href="/api/me/export?format=json&what=loved" download>
            {t("settings.downloadJson")}
          </Button>
        </div>
      </Section>
      {me && !me.impersonating && (
        <Section title={t("settings.exportAccountArchive")}>
          <p>{t("settings.exportAccountArchiveHint")}</p>
          <Button kind="btn" href="/api/me/archive" download>
            {t("settings.downloadJson")}
          </Button>
        </Section>
      )}
      <Section title={t("settings.clearHistory")}>
        <form className="form" onSubmit={submit}>
          <p>{me?.impersonating ? t("settings.clearHintAs", { name: me.username }) : t("settings.clearHint")}</p>
          {me?.impersonating ? (
            <p className="muted small">{tx("settings.clearImpersonating", { name: <Username user={me} /> })}</p>
          ) : (
            <ConfirmField value={pw} onChange={setPw} />
          )}
          {act.note}
          <Button kind="btn danger" loading={act.busy} disabled={!me?.impersonating && !me?.hasPassword}>
            {t("settings.deleteAllScrobbles")}
          </Button>
        </form>
      </Section>
    </>
  );
}
