import { t } from "../../i18n";
import { LibraryIcon, StarIcon } from "../../icons";
import { Card, Rise } from "./parts";

export default function Origin({ choose }: { choose: (route: "import" | "new") => void }) {
  return (
    <>
      <Rise i={0}>
        <h2 className="ob-title">{t("onboarding.playedBefore")}</h2>
      </Rise>
      <div className="ob-choices">
        <Rise i={1}>
          <Card
            icon={
              <span className="ob-card-icon">
                <LibraryIcon />
              </span>
            }
            title={t("onboarding.historyTitle")}
            sub={t("onboarding.historyBody")}
            onClick={() => choose("import")}
          />
        </Rise>
        <Rise i={2}>
          <Card
            icon={
              <span className="ob-card-icon">
                <StarIcon />
              </span>
            }
            title={t("onboarding.newTitle")}
            sub={t("onboarding.newBody")}
            onClick={() => choose("new")}
          />
        </Rise>
      </div>
    </>
  );
}
