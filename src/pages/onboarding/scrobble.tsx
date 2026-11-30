import { Suspense, useState } from "react";
import { imageUrl, num, useApi } from "../../lib";
import { ALBUMS_PATH, type Album } from "./system";
import { t } from "../../i18n";
import { Arrow } from "../../icons";
import { Button } from "../../kit";
import { Rise } from "./parts";

function ScrobbleDemo() {
  const { data } = useApi<{ items: Album[] }>(ALBUMS_PATH);
  const [plays, setPlays] = useState(0);
  const items = data?.items ?? [];
  if (!items.length) return null;
  const now = items[plays % items.length];
  return (
    <div className="ob-demo">
      <div className="ob-track">
        {now.image && <img src={imageUrl(now.image, "small")} alt="" />}
        <div className="ob-track-text">
          <span className="ob-eyebrow">{t("onboarding.nowPlaying")}</span>
          <b>{now.title}</b>
          <span className="ob-artist">{now.artist}</span>
          <div className="ob-bar">
            <div className="ob-fill" onAnimationIteration={() => setPlays((p) => p + 1)} />
          </div>
        </div>
      </div>
      <div className="ob-count">
        <b key={plays} className="ob-tick">
          {num(plays)}
        </b>
        <span className="ob-eyebrow">{t("onboarding.scrobbleLabel", { count: plays })}</span>
      </div>
    </div>
  );
}

export default function Scrobble({ onNext }: { onNext: () => void }) {
  return (
    <>
      <Rise i={0}>
        <h2 className="ob-title">{t("onboarding.scrobbleTitle")}</h2>
      </Rise>
      <Rise i={1}>
        <p className="ob-lede">{t("onboarding.scrobbleBody")}</p>
      </Rise>
      <Rise i={2}>
        <Suspense fallback={null}>
          <ScrobbleDemo />
        </Suspense>
      </Rise>
      <Rise i={3} className="ob-actions">
        <Button kind="btn inverse ob-go" type="button" onClick={onNext}>
          {t("onboarding.next")} <Arrow />
        </Button>
      </Rise>
    </>
  );
}
