import { useEffect, useRef, useState, type FormEvent } from "react";
import { DM_SEARCH_MAX, type DmSearchHit, type DmSearchPage } from "../../../shared/dm";
import { t } from "../../i18n";
import { Button, Input, Modal } from "../../kit";
import { api, dateTime, useLive } from "../../lib";
import { errorText } from "../../ui/base";

export function ConversationSearch({
  path,
  who,
  onJump,
  onClose,
}: {
  path: string;
  who: (id: number) => string;
  onJump: (id: number, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
}) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<(DmSearchPage & { query: string; before?: number }) | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const deleted = useRef(new Set<number>());
  useEffect(() => () => request.current?.abort(), []);

  useLive((event) => {
    const direct = event.t === "dm-deleted" && path === `/dm/thread/${event.threadId}`;
    const group = event.t === "dm-group-deleted" && path === `/dm/group/${event.groupId}`;
    if (!direct && !group) return;
    deleted.current.add(event.id);
    setResult((page) => page && { ...page, hits: page.hits.filter((hit) => hit.id !== event.id) });
  });

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const search = (query: string, before?: number) =>
    run(async (signal) => {
      const params = new URLSearchParams({ q: query });
      if (before) params.set("before", String(before));
      const page = await api<DmSearchPage>(`${path}/search?${params}`, { signal });
      if (signal.aborted) return;
      setResult((current) => ({
        query,
        hits: [...(before && current ? current.hits : []), ...page.hits].filter((hit) => !deleted.current.has(hit.id)),
        more: page.more,
        before: page.hits.at(-1)?.id,
      }));
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && input.trim()) {
      setResult(null);
      void search(input.trim());
    }
  };

  const jump = (hit: DmSearchHit) =>
    run(async (signal) => {
      await onJump(hit.id, signal);
      if (!signal.aborted) onClose();
    });

  return (
    <Modal title={t("messages.searchConversation")} onClose={onClose}>
      <div className="dm-search">
        <form onSubmit={submit}>
          <Input
            aria-label={t("messages.searchMessages")}
            placeholder={t("messages.searchMessages")}
            type="search"
            value={input}
            maxLength={DM_SEARCH_MAX}
            onChange={(event) => setInput(event.target.value)}
          />
          <Button kind="btn" disabled={busy || !input.trim()}>
            {t("common.search")}
          </Button>
        </form>
        {busy && (
          <p role="status" className="muted small">
            {t("messages.loading")}
          </p>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {result && !result.hits.length && (
          <p role="status" className="muted">
            {t("messages.noMatchingMessages")}
          </p>
        )}
        {!!result?.hits.length && (
          <ul className="dm-search-results">
            {result.hits.map((hit) => (
              <li key={hit.id}>
                <button type="button" disabled={busy} onClick={() => jump(hit)}>
                  <span className="muted small">
                    {hit.name ?? who(hit.from)} · {dateTime(hit.at)}
                  </span>
                  <span className="dm-search-body">{hit.body}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {result?.more && (
          <Button
            kind="btn ghost small"
            type="button"
            disabled={busy}
            onClick={() => search(result.query, result.before)}
          >
            {t("messages.moreSearchResults")}
          </Button>
        )}
      </div>
    </Modal>
  );
}
