import { t } from "../../i18n";
import { Arrow } from "../../icons";
import { Button } from "../../kit";
import { Rise } from "./parts";
import { userUrl } from "../../lib";

export default function Done({ username, importing }: { username?: string; importing: boolean }) {
  return (
    <>
      <Rise i={0}>
        <h2 className="ob-title">{t("onboarding.doneTitle")}</h2>
      </Rise>
      <Rise i={1}>
        <p className="ob-lede">{importing ? t("onboarding.doneImporting") : t("onboarding.doneFresh")}</p>
      </Rise>
      <Rise i={2} className="ob-actions">
        <Button kind="btn inverse ob-go" href={username ? userUrl(username) : "/"}>
          {t("onboarding.goProfile")} <Arrow />
        </Button>
        <Button kind="btn outline-invert" href="/charts">
          {t("onboarding.exploreCharts")}
        </Button>
      </Rise>
    </>
  );
}
