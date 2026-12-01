import { useState } from "react";
import { CheckIcon } from "../icons";
import { Button, Input } from "../kit";
import { api, useApi } from "../lib";
import { Async, Section, useAction } from "../ui/base";
import {
  COSMETIC_SLOTS,
  PIXEL_COSMETIC_NAMES,
  type CosmeticSlot,
  type Cosmetic,
  type CosmeticsState,
} from "../../shared/cosmetics";
import { t as siteT } from "../i18n";
import { CosmeticIcon } from "../ui/cosmetic-icon";
import type { AdminKey } from "./common";
import { t } from "./i18n";

const SLOT_LABELS: Record<CosmeticSlot, AdminKey> = {
  accessory: "admin.slotAccessory",
  frame: "admin.slotFrame",
  name_fx: "admin.slotNameFx",
  page_fx: "admin.slotPageFx",
  scrobble_fx: "admin.slotScrobbleFx",
};

function cosmeticName(cosmetic: Cosmetic) {
  const key = PIXEL_COSMETIC_NAMES.get(cosmetic.id);
  return key ? siteT(key) : cosmetic.name;
}

type Result = {
  catalog: Cosmetic[];
  user: { id: number; username: string };
  state: CosmeticsState;
};
export function CosmeticsAdmin({ name }: { name: string }) {
  const [note, setNote] = useState("");
  const q = useApi<Result>(`/admin/cosmetics?name=${encodeURIComponent(name)}`);
  const act = useAction({ immediate: true });
  const [draft, setDraft] = useState<{ base: Result | null; ids: string[] }>();
  const ownedIds = q.data?.state.owned.map((c) => c.id) ?? [];
  const ids = draft && draft.base === q.data ? draft.ids : ownedIds;
  const selected = new Set(ids);
  const owned = new Set(ownedIds);
  const grants = ids.filter((id) => !owned.has(id)).length;
  const revokes = ownedIds.filter((id) => !selected.has(id)).length;
  const equippedRevokes = q.data?.state.equipped.filter((item) => owned.has(item.id) && !selected.has(item.id));
  const setIds = (ids: string[]) => setDraft({ base: q.data, ids });
  const apply = () =>
    act.run(async () => {
      await api("/admin/cosmetics", {
        body: {
          username: name,
          ids,
          action: "apply",
          note,
        },
      });
      q.reload();
      return t("admin.cosmeticsUpdated");
    });
  return (
    <Section title={t("admin.cosmetics")}>
      <Async q={q}>
        {(d) => (
          <div className="form">
            <div className="row">
              <Button
                kind="btn ghost"
                type="button"
                disabled={act.busy || d.catalog.every((c) => selected.has(c.id))}
                onClick={() => setIds(d.catalog.map((c) => c.id))}
              >
                {t("admin.selectAll")}
              </Button>
              <Button kind="btn ghost" type="button" disabled={act.busy || !ids.length} onClick={() => setIds([])}>
                {t("admin.deselectAll")}
              </Button>
            </div>
            <div className="w-full min-w-0 grid gap-5">
              {COSMETIC_SLOTS.map((slot) => (
                <fieldset key={slot} className="m-0 min-w-0 border-0 p-0">
                  <legend className="mb-2 p-0 font-semibold text-site-ink">{t(SLOT_LABELS[slot])}</legend>
                  <div className="cos-catalog w-full">
                    {d.catalog
                      .filter((c) => c.slot === slot)
                      .map((c) => (
                        <Button
                          key={c.id}
                          type="button"
                          kind={selected.has(c.id) ? "btn" : "btn ghost"}
                          aria-pressed={selected.has(c.id)}
                          disabled={act.busy}
                          onClick={() => setIds(selected.has(c.id) ? ids.filter((id) => id !== c.id) : [...ids, c.id])}
                        >
                          <CosmeticIcon item={c} />
                          {selected.has(c.id) && <CheckIcon />}
                          {cosmeticName(c)}
                        </Button>
                      ))}
                  </div>
                </fieldset>
              ))}
            </div>
            <label>
              {t("admin.note")}
              <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </label>
            <div role="status" aria-atomic="true">
              <p>{t("admin.cosmeticsPendingChanges", { grants, revokes })}</p>
              {!!equippedRevokes?.length && (
                <p className="text-site-bad">{t("admin.cosmeticsUnequipWarning", { count: equippedRevokes.length })}</p>
              )}
            </div>
            <div className="row">
              <Button kind="btn" type="button" disabled={act.busy || (!grants && !revokes)} onClick={apply}>
                {t("admin.apply")}
              </Button>
            </div>
            {act.note}
          </div>
        )}
      </Async>
    </Section>
  );
}
