import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { t } from "../../i18n";
import { Button, Modal, Textarea } from "../../kit";
import { api, qs } from "../../lib";
import { Art, useAction } from "../../ui/base";
import { Suggest } from "../../ui/suggest";
import type { ReportOk } from "../../../shared/reports";
import type { FoundArtist, SearchResults } from "../../../shared/search";

export function ReportDuplicate({ id, name }: { id: number; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuItem label={t("music.reportDuplicate")} onClick={() => setOpen(true)} />
      {/* Outside the menu popover, which owns focus and hides its content when closed. */}
      {open && createPortal(<DuplicateDialog id={id} name={name} close={() => setOpen(false)} />, document.body)}
    </>
  );
}

function DuplicateDialog({ id, name, close }: { id: number; name: string; close: () => void }) {
  const [term, setTerm] = useState("");
  const [other, setOther] = useState<FoundArtist | null>(null);
  const [detail, setDetail] = useState("");
  const [sent, setSent] = useState(false);
  const act = useAction();
  const search = (q: string, signal: AbortSignal) =>
    api<SearchResults>(`/search${qs({ q, type: "artists", limit: 7 })}`, { signal }).then((r) =>
      r.artists.filter((a) => a.id !== id).slice(0, 6)
    );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!other) return;
    act.run(async () => {
      const body = { type: "artist", id, reason: "duplicate", duplicateOf: other.id, detail };
      await api<ReportOk>("/reports", { body });
      setSent(true);
    });
  };
  return (
    <Modal title={t("music.reportDuplicateTitle", { name })} onClose={close}>
      {sent ? (
        <div className="form">
          <p>{t("messages.reportThanks")}</p>
          <Button kind="btn" type="button" onClick={close} autoFocus>
            {t("messages.done")}
          </Button>
        </div>
      ) : (
        <form className="form" onSubmit={submit}>
          <p className="muted small">{t("music.reportDuplicateHint", { name })}</p>
          <label>
            {t("music.sameArtistAs")}
            <Suggest
              label={t("music.sameArtistAs")}
              value={term}
              autoFocus
              onChange={(v) => {
                setTerm(v);
                setOther(null);
              }}
              search={search}
              text={(a) => a.name}
              onPick={(a) => {
                setTerm(a.name);
                setOther(a);
              }}
              row={(a) => (
                <>
                  <Art image={a.image} kind="artist" />
                  <span>
                    <strong>{a.name}</strong>
                    <span>{t("music.listenerCount", { count: a.listeners })}</span>
                  </span>
                </>
              )}
            />
          </label>
          <label>
            {t("messages.additionalDetails")}
            <Textarea
              rows={3}
              placeholder={t("messages.optional")}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              maxLength={1000}
            />
          </label>
          {act.note}
          <Button kind="btn" loading={act.busy} disabled={!other}>
            {t("messages.submitReport")}
          </Button>
        </form>
      )}
    </Modal>
  );
}
