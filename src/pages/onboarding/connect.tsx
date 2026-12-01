import { t } from "../../i18n";
import { Arrow, ScrobbleIcon } from "../../icons";
import { Button } from "../../kit";
import { Card, Rise } from "./parts";
import { BrandIcon } from "../../ui/profile-link-icon";

export default function Connect({ onNext }: { onNext: () => void }) {
  return (
    <>
      <Rise i={0}>
        <h2 className="ob-title">{t("onboarding.connectTitle")}</h2>
      </Rise>
      <div className="ob-tiles">
        <Rise i={1}>
          <Card
            icon={
              <span className="ob-card-icon spotify">
                <BrandIcon brand="spotify" />
              </span>
            }
            title="Spotify"
            sub={t("onboarding.spotifyBody")}
            to="/settings/applications?from=onboarding#spotify"
          />
        </Rise>
        <Rise i={2}>
          <Card
            icon={
              <span className="ob-card-icon">
                <ScrobbleIcon />
              </span>
            }
            title={t("onboarding.anyScrobblerTitle")}
            sub={t("onboarding.anyScrobblerBody")}
            to="/settings/applications?from=onboarding#scrobblers"
          />
        </Rise>
      </div>
      <Rise i={3} className="ob-actions">
        <Button kind="btn inverse ob-go" type="button" onClick={onNext}>
          {t("onboarding.finish")} <Arrow />
        </Button>
      </Rise>
    </>
  );
}
