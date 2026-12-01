import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Input } from "../../kit";
import { api, mergeProfile, useAuth } from "../../lib";
import { t } from "../../i18n";
import { errorText, useAction } from "../../ui/base";
import { PasswordToConfirm } from "../../ui/totp";
import type { ProfileEdit, ProfileSaved } from "../../../shared/account";

export function useSaveProfile(options?: { immediate?: boolean }) {
  const { me, setMe } = useAuth();
  const act = useAction(options);
  const save = (body: ProfileEdit) =>
    act.run(async () => {
      const r = await api<ProfileSaved>("/me", { method: "PATCH", body });
      setMe(mergeProfile(me, r.user));
      return t("settings.saved");
    });
  return { act, save };
}

const PATCH_DELAY = 500;

/** Collects rapid setting changes into one PATCH, then saves shortly after the last change. */
export function useQueuedProfileSave() {
  const { setMe } = useAuth();
  const [note, setNote] = useState<ReactNode>(null);
  const pending = useRef<Partial<ProfileEdit>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef(false);

  const flush = async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (saving.current) return;
    const body = pending.current;
    if (!Object.keys(body).length) return;
    pending.current = {};
    saving.current = true;
    try {
      const r = await api<ProfileSaved>("/me", { method: "PATCH", body });
      setMe((current) => (current && current.id === r.user.id ? { ...current, ...r.user } : current));
      setNote(
        <p className="form-ok" role="status">
          {t("settings.saved")}
        </p>
      );
    } catch (e) {
      setNote(
        <p className="form-error" role="alert">
          {errorText(e)}
        </p>
      );
    } finally {
      saving.current = false;
      if (Object.keys(pending.current).length) void flush();
    }
  };

  const queue = (patch: Partial<ProfileEdit>) => {
    pending.current = { ...pending.current, ...patch };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), PATCH_DELAY);
  };

  useEffect(() => {
    const flushHidden = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    document.addEventListener("visibilitychange", flushHidden);
    return () => {
      document.removeEventListener("visibilitychange", flushHidden);
      void flush();
    };
  }, []);

  return { note, queue };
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
