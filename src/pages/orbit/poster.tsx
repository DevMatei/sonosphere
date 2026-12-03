import { type CSSProperties, useEffect, useState } from "react";
import { t } from "../../i18n";
import { Mark } from "../../ui/brand";
import { listTemplates, renderAll, type Template, wrappedHome } from "./posters";

type Rendered = { url: string; file: File };

export function PosterPanel({ name, year }: { name: string; year: number }) {
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [failed, setFailed] = useState<Record<string, true>>({});
  const [done, setDone] = useState<Record<string, Rendered>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    const urls: string[] = [];
    listTemplates(year)
      .then((list) => {
        if (abort.signal.aborted) return;
        if (!list.length) throw new Error("no templates");
        setTemplates(list);
        setChosen(list[0]!.slug);
        return renderAll({
          user: name,
          year,
          templates: list,
          signal: abort.signal,
          onDone: (tpl, blob) => {
            const url = URL.createObjectURL(blob);
            urls.push(url);
            const file = new File([blob], `sonosphere-${year}-${name}-${tpl.slug}.png`, { type: "image/png" });
            setDone((prev) => ({ ...prev, [tpl.slug]: { url, file } }));
          },
          onFail: (tpl) => setFailed((prev) => ({ ...prev, [tpl.slug]: true })),
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) setUnreachable(true);
      });
    return () => {
      abort.abort();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [name, year]);

  const current = templates?.find((tpl) => tpl.slug === chosen);
  const rendered = chosen ? done[chosen] : undefined;
  const canShare = !!rendered && !!navigator.canShare?.({ files: [rendered.file] });
  const share = () => {
    if (!rendered) return;
    navigator.share({ files: [rendered.file], title: t("user.orbitTitle", { year }) }).catch(() => {});
  };

  return (
    <div className="o-poster-col">
      <div className={`o-stage o-reveal ${current && !rendered ? "loading" : ""}`}>
        {rendered ? (
          <img key={rendered.url} src={rendered.url} alt={t("user.orbitPosterAlt", { name, year })} />
        ) : current ? (
          <img className="ghost" src={current.preview} alt="" referrerPolicy="no-referrer" />
        ) : (
          <Mark />
        )}
      </div>
      <div className="o-poster-side">
        <p className="o-label o-reveal">{t("user.orbitPoster")}</p>
        <h2 className="o-display small o-reveal" style={{ "--d": ".1s" } as CSSProperties}>
          {t("user.orbitMakePoster")}
        </h2>
        {unreachable ? (
          <p className="o-note">{t("user.orbitPosterUnavailable")}</p>
        ) : (
          <div
            className="o-templates o-reveal"
            style={{ "--d": ".2s" } as CSSProperties}
            role="radiogroup"
            aria-label={t("user.orbitPosterStyle")}
          >
            {templates?.map((tpl) => {
              const ready = done[tpl.slug];
              const state = ready ? "" : failed[tpl.slug] ? "failed" : "loading";
              return (
                <button
                  key={tpl.slug}
                  type="button"
                  role="radio"
                  aria-checked={tpl.slug === chosen}
                  aria-label={tpl.name}
                  className={`o-tpl ${state}`}
                  onClick={() => setChosen(tpl.slug)}
                >
                  <img src={ready ? ready.url : tpl.preview} alt="" referrerPolicy="no-referrer" />
                </button>
              );
            })}
          </div>
        )}
        <div className="o-actions o-reveal" style={{ "--d": ".3s" } as CSSProperties}>
          {rendered && canShare && (
            <button type="button" className="o-btn primary" onClick={share}>
              {t("user.orbitShare")}
            </button>
          )}
          {rendered && (
            <a className={`o-btn ${canShare ? "dark" : "primary"}`} href={rendered.url} download={rendered.file.name}>
              {t("user.orbitDownload")}
            </a>
          )}
          <a className="o-btn text" href={wrappedHome(chosen ?? "")} target="_blank" rel="noopener noreferrer">
            {t("user.orbitMakeWrapped")}
          </a>
        </div>
      </div>
    </div>
  );
}
