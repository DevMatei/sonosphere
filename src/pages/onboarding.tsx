import onboardingCss from "./onboarding.css" with { type: "text" };
import { lazy, Suspense, useLayoutEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { t } from "../i18n";
import { TITLES, useAuth, useTitle } from "../lib";
import { Stage, type Step } from "./onboarding/parts";
import { Sky, System } from "./onboarding/system";

const Hello = lazy(() => import("./onboarding/hello"));
const Origin = lazy(() => import("./onboarding/origin"));
const ImportStep = lazy(() => import("./onboarding/import-step"));
const Scrobble = lazy(() => import("./onboarding/scrobble"));
const Connect = lazy(() => import("./onboarding/connect"));
const Done = lazy(() => import("./onboarding/done"));

function useHeaderBottom() {
  const [top, setTop] = useState(58);
  useLayoutEffect(() => {
    const header = document.querySelector(".site-header");
    if (!header) return;
    const measure = () => setTop(header.getBoundingClientRect().bottom);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(header);
    const root = document.documentElement;
    root.style.overflow = "hidden";
    root.style.scrollbarGutter = "auto";
    return () => {
      watch.disconnect();
      root.style.overflow = "";
      root.style.scrollbarGutter = "";
    };
  }, []);
  return top;
}

const ORDER: Record<"import" | "new", Step[]> = {
  import: ["hello", "origin", "import", "connect", "done"],
  new: ["hello", "origin", "scrobble", "connect", "done"],
};

export function Onboarding() {
  const { me } = useAuth();
  useTitle(TITLES.welcome);
  const top = useHeaderBottom();
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>(params.get("step") === "connect" ? "connect" : "hello");
  const [route, setRoute] = useState<"import" | "new">("new");
  const [leaving, setLeaving] = useState(false);
  const order = ORDER[route];

  const go = (next: Step) => {
    if (leaving) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStep(next);
      return;
    }
    setLeaving(true);
    window.setTimeout(() => {
      setStep(next);
      setLeaving(false);
    }, 360);
  };

  const choose = (r: "import" | "new") => {
    setRoute(r);
    go(r === "import" ? "import" : "scrobble");
  };

  const [importing, setImporting] = useState(false);
  const startImport = () => {
    setImporting(true);
    go("connect");
  };

  let content: ReactNode;
  switch (step) {
    case "hello":
      content = <Hello username={me?.username} onNext={() => go("origin")} />;
      break;
    case "origin":
      content = <Origin choose={choose} />;
      break;
    case "scrobble":
      content = <Scrobble onNext={() => go("connect")} />;
      break;
    case "connect":
      content = <Connect onNext={() => go("done")} />;
      break;
    case "done":
      content = <Done username={me?.username} importing={importing} />;
      break;
  }

  const at = order.indexOf(step);
  return (
    <div className="ob" data-step={step} style={{ top }}>
      <style href="onboarding" precedence="route">
        {onboardingCss}
      </style>
      <Sky />
      <System step={step} />
      {step !== "import" && (
        <Suspense
          key={step}
          fallback={
            <Stage leaving={leaving}>
              <p role="status">{t("common.loading")}</p>
            </Stage>
          }
        >
          <Stage leaving={leaving}>{content}</Stage>
        </Suspense>
      )}
      {(step === "import" || importing) && (
        <Suspense
          fallback={
            <Stage leaving={leaving}>
              <p role="status">{t("common.loading")}</p>
            </Stage>
          }
        >
          <ImportStep
            visible={step === "import"}
            leaving={leaving}
            onStart={startImport}
            onNext={() => go("connect")}
          />
        </Suspense>
      )}
      <nav
        className="ob-progress"
        role="progressbar"
        aria-label={`${t("onboarding.progress")}: ${at + 1}/${order.length}`}
        aria-valuemin={1}
        aria-valuemax={order.length}
        aria-valuenow={at + 1}
      >
        {order.map((s, i) => (
          <span key={s} aria-hidden="true" className={i === at ? "on" : i < at ? "past" : ""} />
        ))}
      </nav>
      {step !== "done" && (
        <Link className="ob-skip" to="/">
          {t("onboarding.skip")}
        </Link>
      )}
    </div>
  );
}
