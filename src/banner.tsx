import { memo, useEffect, useState } from "react";
import { Arrow, CloseIcon } from "./icons";
import { Mark } from "./ui/brand";
import { Button } from "./kit";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, useAuth } from "./lib";
import { t, tx } from "./i18n";
import { logger } from "../shared/log";
import type { SiteInfo } from "../shared/admin";
import { UNVERIFIED_DAYS, type MeResponse, type Ok } from "../shared/auth";

const DISMISSED = "spin.announcement.dismissed";
const IDLE_MS = 6 * 60 * 60_000;
const log = logger("banner");
type Announcement = SiteInfo["announcement"];
let announcement: Announcement = null;
let checkedAt = 0;
let pending: Promise<Announcement> | undefined;
let invalidated = false;
let siteRefreshFailed = false;

function loadAnnouncement(force: boolean) {
  if (pending) {
    invalidated ||= force;
    return pending;
  }
  if (!force && Date.now() - checkedAt < IDLE_MS) return Promise.resolve(announcement);
  pending = (async () => {
    do {
      invalidated = false;
      checkedAt = Date.now();
      try {
        const { announcement: next } = await api<SiteInfo>("/site");
        siteRefreshFailed = false;
        if (next?.id !== announcement?.id || next?.text !== announcement?.text || next?.tone !== announcement?.tone)
          announcement = next;
      } catch (error) {
        if (!siteRefreshFailed) log.debug("could not refresh site banner", { error });
        siteRefreshFailed = true;
      }
    } while (invalidated);
    return announcement;
  })().finally(() => {
    pending = undefined;
  });
  return pending;
}

function readDismissed() {
  try {
    return Number(localStorage.getItem(DISMISSED)) || 0;
  } catch (e) {
    log.debug("could not read dismissed announcement", { error: e });
    return 0;
  }
}

export const SiteBanner = memo(function SiteBanner() {
  const [a, setAnnouncement] = useState(announcement);
  const [hidden, setHidden] = useState<number>(readDismissed);
  useEffect(() => {
    let active = true;
    const load = (force = false) => {
      void loadAnnouncement(force).then((next) => {
        if (active) setAnnouncement(next);
      });
    };
    const recheck = () => {
      if (!document.hidden) load();
    };
    const invalidate = () => load(true);
    load();
    const timer = setInterval(recheck, IDLE_MS);
    window.addEventListener("spin:site", invalidate);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("spin:site", invalidate);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);
  if (!a || hidden === a.id) return null;
  const dismiss = () => {
    setHidden(a.id);
    try {
      localStorage.setItem(DISMISSED, String(a.id));
    } catch (e) {
      log.debug("could not save announcement dismissal", { error: e });
    }
  };
  return (
    <div className={`site-banner ${a.tone}`} role="status">
      <div className="wrap site-banner-in">
        <span>{a.text}</span>
        <Button kind="site-banner-x" type="button" aria-label={t("common.dismissAnnouncement")} onClick={dismiss}>
          <CloseIcon />
        </Button>
      </div>
    </div>
  );
});

const NAGGED = "spin.verify.dismissed";

export const ImpersonationBanner = memo(function ImpersonationBanner() {
  const { me, setMe } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!me?.impersonating) return null;
  const stop = async () => {
    const target = me.username;
    setBusy(true);
    setError("");
    try {
      const r = await api<MeResponse>("/me/stop-impersonating", { body: {} });
      setMe(r.user);
      navigate(`/admin/users/${encodeURIComponent(target)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="site-banner impersonation" role="status">
      <div className="wrap site-banner-in">
        <span>
          {tx("common.actingAs", {
            user: (
              <strong>
                <Username user={me} />
              </strong>
            ),
            by: <Username name={me.impersonating.by} />,
          })}{" "}
          {error && <span role="alert">{error}</span>}
        </span>
        <button type="button" className="banner-link" disabled={busy} onClick={stop}>
          {busy ? t("common.returning") : t("common.returnToAccount")}
        </button>
      </div>
    </div>
  );
});

function readNagged() {
  try {
    return sessionStorage.getItem(NAGGED) === "1";
  } catch (e) {
    log.debug("could not read verification banner dismissal", { error: e });
    return false;
  }
}

export const VerifyBanner = memo(function VerifyBanner() {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const [hidden, setHidden] = useState(readNagged);
  const [note, setNote] = useState("");
  if (!me || me.impersonating || me.emailVerified || hidden || pathname === "/verify") return null;

  const dismiss = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(NAGGED, "1");
    } catch (e) {
      log.debug("could not remember verification banner dismissal", { error: e });
    }
  };
  const left = Math.max(1, Math.ceil((me.registeredAt + UNVERIFIED_DAYS * 86400 - Date.now() / 1000) / 86400));
  const resend = () => {
    setNote(t("common.sending"));
    api<Ok>("/me/verify", { body: {} }).then(
      () => setNote(t("common.sentCheck", { email: me.email })),
      (e) => setNote(e instanceof Error ? e.message : String(e))
    );
  };
  const restrictions = (
    <> {tx("common.verifyRestrictions", { days: <strong>{t("common.days", { count: left })}</strong> })}</>
  );
  return (
    <div className="site-banner warning" role="status">
      <div className="wrap site-banner-in">
        <span>
          {tx("common.verifyPrompt", { email: <strong>{me.email}</strong> })}
          {!me.admin && restrictions}{" "}
          {note || (
            <button type="button" className="banner-link" onClick={resend}>
              {t("common.resendVerification")}
            </button>
          )}
        </span>
        <Button kind="site-banner-x" type="button" aria-label={t("common.hideForNow")} onClick={dismiss}>
          <CloseIcon />
        </Button>
      </div>
    </div>
  );
});
import { Username } from "./ui/username";

const ORBIT_DISMISSED = "spin.orbit.dismissed";

// wrapped season: all of December, plus January for anyone catching up
function orbitYear(now: Date) {
  const month = now.getMonth();
  if (month === 11) return now.getFullYear();
  if (month === 0) return now.getFullYear() - 1;
  return null;
}

function readOrbitDismissed() {
  try {
    return Number(localStorage.getItem(ORBIT_DISMISSED)) || 0;
  } catch (e) {
    log.debug("could not read full orbit banner dismissal", { error: e });
    return 0;
  }
}

export const OrbitBanner = memo(function OrbitBanner() {
  const { me } = useAuth();
  const [hidden, setHidden] = useState<number>(readOrbitDismissed);
  const year = orbitYear(new Date());
  if (!me || me.impersonating || !year || hidden === year) return null;
  const dismiss = () => {
    setHidden(year);
    try {
      localStorage.setItem(ORBIT_DISMISSED, String(year));
    } catch (e) {
      log.debug("could not save full orbit banner dismissal", { error: e });
    }
  };
  return (
    <section className="orbit-banner" aria-label={t("common.userTabFullOrbit")}>
      <div className="wrap orbit-banner-in">
        <Link to={`/user/${encodeURIComponent(me.username)}/full-orbit/${year}`} className="orbit-banner-link">
          <span className="orbit-banner-mark">
            <Mark />
          </span>
          <span className="orbit-banner-text">
            <small>{t("common.orbitBannerKicker")}</small>
            <strong>{t("common.orbitBannerTitle", { year })}</strong>
          </span>
          <span className="orbit-banner-go">
            {t("common.orbitBannerOpen")} <Arrow say="" />
          </span>
        </Link>
        <Button kind="orbit-banner-x" type="button" aria-label={t("common.dismissAnnouncement")} onClick={dismiss}>
          <CloseIcon />
        </Button>
      </div>
    </section>
  );
});
