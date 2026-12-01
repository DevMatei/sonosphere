import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "../kit";
import { useApi } from "../lib";
import type { AuthConfig } from "../../shared/auth";
import { t } from "../i18n";

type Turnstile = {
  render: (el: HTMLElement, o: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};

let script: Promise<Turnstile> | null = null;

const loadTurnstile = () =>
  (script ??= new Promise<Turnstile>((ok, no) => {
    const s = document.createElement("script");
    const fail = (message: string) => {
      script = null;
      s.remove();
      no(new Error(message));
    };
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => {
      const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile;
      if (turnstile) ok(turnstile);
      else fail("no turnstile");
    };
    s.onerror = () => fail("Turnstile did not load");
    document.head.append(s);
  }));

export function useTurnstile(action: string) {
  const { data } = useApi<AuthConfig>("/auth/config");
  const key = data?.turnstile ?? null;
  const [pending, setPending] = useState<{ ok: (token: string) => void; no: (e: Error) => void } | null>(null);

  const check = () => (key ? new Promise<string>((ok, no) => setPending({ ok, no })) : Promise.resolve(""));

  const solved = (token: string) => {
    setPending(null);
    pending?.ok(token);
  };
  const dismissed = () => {
    setPending(null);
    pending?.no(new Error(t("auth.robotRequired")));
  };

  const view =
    key && pending ? <HumanCheck sitekey={key} action={action} onToken={solved} onClose={dismissed} /> : null;

  return { check, view };
}

function HumanCheck({
  sitekey,
  action,
  onToken,
  onClose,
}: {
  sitekey: string;
  action: string;
  onToken: (token: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let gone = false;
    let widget: { t: Turnstile; id: string } | null = null;
    setState("loading");
    loadTurnstile().then(
      (turnstile) => {
        if (gone || !box.current) return;
        const theme = document.documentElement.dataset.theme;
        const id = turnstile.render(box.current, {
          sitekey,
          action,
          size: "flexible",
          theme: theme === "dark" || theme === "light" ? theme : "auto",
          callback: onToken,
          "error-callback": () => setState("failed"),
        });
        widget = { t: turnstile, id };
        setState("ready");
      },
      () => {
        if (!gone) setState("failed");
      }
    );
    return () => {
      gone = true;
      if (widget) widget.t.remove(widget.id);
    };
  }, [attempt]);

  return (
    <Modal title={t("auth.robotRequired")} onClose={onClose} width={380}>
      <div className="turnstile human-check">
        <div ref={box} />
        <p role="status" className="muted small" hidden={state !== "loading"}>
          {state === "loading" ? t("auth.robotLoading") : ""}
        </p>
        {state === "failed" && (
          <>
            <p className="form-error" role="alert">
              {t("auth.robotLoadFailed")}
            </p>
            <Button kind="btn ghost small" type="button" onClick={() => setAttempt(attempt + 1)}>
              {t("common.tryAgain")}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
