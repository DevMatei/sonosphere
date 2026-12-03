import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { COSMETIC_SLOTS, PIXEL_COSMETIC_NAMES, type CosmeticSlot, type CosmeticsState } from "../../shared/cosmetics";
import type { UserRecent } from "../../shared/users";
import { t, type MessageKey } from "../i18n";
import { api, imageUrl, invalidateProfile, qs, useApi, useAuth } from "../lib";
import { Button } from "../kit";
import { Async, Section, useAction } from "./base";
import { CosmeticIcon } from "./cosmetic-icon";
import { ImageWithFallback } from "./image";
import { TrackList } from "./lists";
import { COSMETIC_COLORS, CosmeticAvatar } from "./cosmetics";
import { ProfileCosmetics } from "./profile-cosmetics";
import { Username } from "./username";

type Equipped = CosmeticsState["equipped"][number];
type View = { equipped: Equipped[]; showCosmetics: boolean };
type Patch = { slot: CosmeticSlot; id: string | null; color?: string } | { showCosmetics: boolean };

const SLOTS = COSMETIC_SLOTS;
const SLOT_LABELS = {
  accessory: "settings.slotAccessory",
  frame: "settings.slotFrame",
  name_fx: "settings.slotNameFx",
  page_fx: "settings.slotPageFx",
  scrobble_fx: "settings.slotScrobbleFx",
} as const satisfies Record<CosmeticSlot, MessageKey>;

/** What the preview should look like once the server accepts the patch. */
function applyPatch(view: View, patch: Patch): View {
  if ("showCosmetics" in patch) return { ...view, showCosmetics: patch.showCosmetics };
  const rest = view.equipped.filter((e) => e.slot !== patch.slot);
  if (!patch.id) return { ...view, equipped: rest };
  const next: Equipped = {
    slot: patch.slot,
    id: patch.id,
    options: patch.color ? { color: patch.color } : {},
  };
  return { ...view, equipped: [...rest, next] };
}

function Editor({ d, reload }: { d: CosmeticsState; reload: () => unknown }) {
  const { me, refresh } = useAuth();
  const act = useAction();
  const [slot, setSlot] = useState<CosmeticSlot>("accessory");
  const [replay, setReplay] = useState(0);
  const [scrobbling, setScrobbling] = useState<boolean | null>(null);
  const recent = useApi<UserRecent>(`/user/recent${qs({ name: me!.username, limit: 1 })}`);
  const [local, setLocal] = useState<View | null>(null);
  useEffect(() => setLocal(null), [d]);
  const view: View = local ?? {
    equipped: d.equipped,
    showCosmetics: d.showCosmetics,
  };
  const appearance = {
    cosmetics: view.equipped,
    showCosmetics: view.showCosmetics,
  };

  const save = (patch: Patch) => {
    setLocal(applyPatch(view, patch));
    act.run(async () => {
      try {
        await api("/me/cosmetics", { method: "PATCH", body: patch });
        invalidateProfile(me!.username);
        reload();
        refresh();
      } catch (e) {
        setLocal(null);
        throw e;
      }
    });
  };

  const onTabKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = SLOTS[(SLOTS.indexOf(slot) + step + SLOTS.length) % SLOTS.length];
    setSlot(next);
    document.getElementById(`cos-tab-${next}`)?.focus();
  };

  const owned = d.owned.filter((c) => c.slot === slot);
  const current = view.equipped.find((e) => e.slot === slot);
  const nowPlaying = scrobbling ?? view.equipped.some((item) => item.slot === "scrobble_fx");
  const latest = recent.data && !("hidden" in recent.data) ? (recent.data.nowPlaying ?? recent.data.items[0]) : null;

  return (
    <div className="cos-settings">
      <div className="cos-preview-panel">
        <div className="cos-preview profile-theme" key={replay}>
          {me!.banner && <ImageWithFallback className="hero-banner" src={imageUrl(me!.banner)} alt="" />}
          <CosmeticAvatar
            name={me!.username}
            image={me!.image}
            size={88}
            appearance={appearance}
            nowPlaying={nowPlaying}
          />
          <div className="cos-preview-details">
            <div className="hero-name">
              <Username user={{ ...me!, cosmetics: view.equipped }} font={me?.usernameFont ?? "default"} />
            </div>
            {nowPlaying && latest && <TrackList items={[]} nowPlaying={latest} time compact />}
          </div>
          <ProfileCosmetics user={appearance} contained nowPlaying={nowPlaying} />
        </div>
        <div className="cos-preview-controls">
          <Button
            type="button"
            kind="btn ghost small"
            aria-pressed={nowPlaying}
            onClick={() => setScrobbling(!nowPlaying)}
          >
            {t("settings.cosmeticNowScrobbling")}
          </Button>
          <Button
            type="button"
            kind="btn ghost small"
            disabled={!view.showCosmetics || !view.equipped.length}
            onClick={() => setReplay((value) => value + 1)}
          >
            {t("settings.cosmeticReplay")}
          </Button>
        </div>
      </div>

      <div className="cos-master">
        <Button
          type="button"
          kind="btn ghost"
          aria-pressed={view.showCosmetics}
          disabled={act.busy}
          onClick={() => save({ showCosmetics: !view.showCosmetics })}
        >
          {view.showCosmetics ? t("settings.showCosmeticsOn") : t("settings.showCosmeticsOff")}
        </Button>
        <p className="muted small">{t("settings.showCosmeticsHint")}</p>
      </div>

      <div className="cos-slot-picker">
        <nav
          className="tabs sub cos-slot-tabs"
          role="tablist"
          aria-label={t("settings.cosmeticSlots")}
          onKeyDown={onTabKey}
        >
          {SLOTS.map((s) => {
            const count = d.owned.filter((c) => c.slot === s).length;
            return (
              <button
                type="button"
                role="tab"
                id={`cos-tab-${s}`}
                key={s}
                aria-selected={s === slot}
                aria-controls="cos-panel"
                tabIndex={s === slot ? 0 : -1}
                className={s === slot ? "active" : ""}
                data-equipped={view.equipped.some((e) => e.slot === s) ? "" : undefined}
                onClick={() => setSlot(s)}
              >
                <CosmeticIcon item={{ id: "", slot: s }} />
                {t(SLOT_LABELS[s])}
                {count > 0 && <span className="cos-count">{count}</span>}
              </button>
            );
          })}
        </nav>

        <div id="cos-panel" role="tabpanel" aria-labelledby={`cos-tab-${slot}`} className="cos-grid">
          {owned.length === 0 && <p className="muted cos-empty">{t("settings.cosmeticSlotEmpty")}</p>}
          {owned.length > 0 && (
            <div className="cos-item" data-equipped={current ? undefined : ""}>
              <button
                type="button"
                className="cos-item-main"
                aria-pressed={!current}
                disabled={act.busy}
                onClick={() => current && save({ slot, id: null })}
              >
                <span className="cos-item-icon cos-none-icon" aria-hidden="true" />
                <b>{t("settings.none")}</b>
              </button>
            </div>
          )}
          {owned.map((c) => {
            const eq = view.equipped.find((e) => e.id === c.id);
            const nameKey = PIXEL_COSMETIC_NAMES.get(c.id);
            const name = nameKey ? t(nameKey) : c.name;
            const sample: Equipped = { slot: c.slot, id: c.id, options: { color: eq?.options.color ?? c.colors[0] } };
            return (
              <div key={c.id} className="cos-item" data-equipped={eq ? "" : undefined}>
                <button
                  type="button"
                  className="cos-item-main"
                  aria-pressed={!!eq}
                  disabled={act.busy}
                  onClick={() => !eq && save({ slot, id: c.id, color: c.colors[0] })}
                >
                  {c.slot === "accessory" || c.slot === "frame" ? (
                    <CosmeticAvatar
                      name={me!.username}
                      image={me!.image}
                      size={64}
                      appearance={{ cosmetics: [sample], showCosmetics: true }}
                    />
                  ) : (
                    <CosmeticIcon item={c} />
                  )}
                  {c.slot === "name_fx" && (
                    <span className="cos-item-sample hero-name">
                      <Username user={{ ...me!, cosmetics: [sample] }} font={me?.usernameFont ?? "default"} />
                    </span>
                  )}
                  <b>{name}</b>
                </button>
                {eq && c.colors.length > 1 && (
                  <div className="cos-swatches" role="group" aria-label={t("settings.cosmeticColour", { name })}>
                    {c.colors.map((color) => (
                      <button
                        type="button"
                        key={color}
                        className="cos-swatch"
                        style={
                          {
                            "--swatch": COSMETIC_COLORS[color] ?? "#888",
                          } as CSSProperties
                        }
                        aria-label={t(`settings.${color}` as MessageKey)}
                        title={t(`settings.${color}` as MessageKey)}
                        aria-pressed={eq.options.color === color}
                        disabled={act.busy}
                        onClick={() => save({ slot, id: c.id, color })}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {act.note}
    </div>
  );
}

export default function CosmeticsSettings() {
  const q = useApi<CosmeticsState>("/me/cosmetics");
  return (
    <Section title={t("settings.cosmetics")}>
      <Async q={q}>{(d) => <Editor d={d} reload={q.reload} />}</Async>
    </Section>
  );
}
