import { type ReactNode, useId } from "react";
import { Input } from "../../kit";
import { api, useAuth } from "../../lib";
import { t } from "../../i18n";
import { useAction } from "../../ui/base";
import { PasswordToConfirm } from "../../ui/totp";
import type { ProfileEdit, ProfileSaved } from "../../../shared/account";

export function useSaveProfile(options?: { immediate?: boolean }) {
  const { setMe } = useAuth();
  const act = useAction(options);
  const save = (body: ProfileEdit) =>
    act.run(async () => {
      const r = await api<ProfileSaved>("/me", { method: "PATCH", body });
      setMe(r.user);
      return t("settings.saved");
    });
  return { act, save };
}

export function CheckOption({
  checked,
  disabled,
  onChange,
  title,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  const hintId = useId();
  return (
    <label className="check">
      <Input
        type="checkbox"
        aria-label={title}
        aria-describedby={hintId}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />{" "}
      <span>
        <b>{title}</b>
        <br />
        <span id={hintId} className="muted small">
          {children}
        </span>
      </span>
    </label>
  );
}

export function ConfirmField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { me } = useAuth();
  if (!me!.hasPassword) return <PasswordToConfirm />;
  return (
    <label>
      {t("settings.confirmWithPassword")}
      <Input
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        autoComplete="current-password"
      />
    </label>
  );
}
