import { t, tx } from "../../i18n";
import { Arrow } from "../../icons";
import { Button } from "../../kit";
import { Rise } from "./parts";

export default function Hello({ username, onNext }: { username?: string; onNext: () => void }) {
  return (
    <>
      <Rise i={0}>
        <h1 className="ob-title">
          {tx("onboarding.welcomeTitle", { name: <span className="ob-name">{username}</span> })}
        </h1>
      </Rise>
      <Rise i={1}>
        <p className="ob-lede">{t("onboarding.welcomeBody")}</p>
      </Rise>
      <Rise i={2} className="ob-actions">
        <Button kind="btn inverse ob-go" type="button" onClick={onNext}>
          {t("onboarding.getStarted")} <Arrow />
        </Button>
      </Rise>
    </>
  );
}
