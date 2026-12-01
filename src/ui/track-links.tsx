import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { useEffect, useState } from "react";
import type { TrackLinksLookup } from "../../shared/catalog";
import { t } from "../i18n";
import { ExternalIcon } from "../icons";
import { api, qs } from "../lib";
import { BrandIcon } from "./profile-link-icon";

const services = [
  ["spotify", "Spotify", "spotify", "#1ed760"],
  ["appleMusic", "Apple Music", "apple", "#fa243c"],
  ["tidal", "TIDAL", "tidal", undefined],
  ["youtube", "YouTube", "youtube", "#ff0033"],
] as const;

// Finished answers only; a pending one is asked again while the menu is open.
const found = new Map<string, TrackLinksLookup>();

export function OpenIn({ artist, title }: { artist: string; title: string }) {
  const key = JSON.stringify([artist, title]);
  return <TrackLinksMenu key={key} cacheKey={key} artist={artist} title={title} />;
}

function TrackLinksMenu({ cacheKey, artist, title }: { cacheKey: string; artist: string; title: string }) {
  const [result, setResult] = useState<TrackLinksLookup | null>(found.get(cacheKey) ?? null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || found.has(cacheKey)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 12_000;
    setFailed(false);
    async function load() {
      try {
        const links = await api<TrackLinksLookup>(`/track/links${qs({ artist, track: title })}`);
        if (!active) return;
        setResult(links);
        if (!links.pending) {
          found.set(cacheKey, links);
          return;
        }
        if (Date.now() < deadline) {
          timer = setTimeout(load, 750);
          return;
        }
      } catch {
        if (!active) return;
      }
      setFailed(true);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cacheKey, artist, title, open, retry]);
  const external = { target: "_blank", rel: "noopener noreferrer" } as const;
  const listed = result ? services.filter(([key]) => result[key]) : [];
  const button = {
    label: t("music.openIn"),
    variant: "secondary",
    className: "btn ghost sq",
    children: <ExternalIcon />,
  } as const;
  return (
    <DropdownMenu
      placement="below"
      alignment="start"
      hasChevron={false}
      menuWidth={200}
      button={button}
      onOpenChange={setOpen}
    >
      {listed.map(([key, name, brand, color]) => (
        <DropdownMenuItem
          key={key}
          icon={<BrandIcon brand={brand} color={color} />}
          label={name}
          href={result?.[key]}
          {...external}
        />
      ))}
      {failed ? (
        <DropdownMenuItem label={t("music.tryAgain")} hasCloseOnSelect={false} onClick={() => setRetry(retry + 1)} />
      ) : (
        (!result || result.pending) && <DropdownMenuItem label={t("music.findingLinks")} isDisabled />
      )}
      {result && !result.pending && !listed.length && <DropdownMenuItem label={t("music.noLinks")} isDisabled />}
      {(failed || (result && !result.pending)) && !result?.youtube && (
        <DropdownMenuItem
          icon={<BrandIcon brand="youtube" color="#ff0033" />}
          label={t("music.searchYouTube")}
          href={`https://www.youtube.com/results${qs({ search_query: `${artist} ${title}` })}`}
          {...external}
        />
      )}
    </DropdownMenu>
  );
}
