import { memo, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { readSettings, writeSettings, validSide, presets, type Form } from "../../charts/maker-settings";
import { periodOptions, titleOptions } from "../../charts/constants";
import { settingsLines } from "../../charts/options";
import { t } from "../../i18n";
import { ChevDownIcon } from "../../icons";
import { Button, Input, Select } from "../../kit";
import { api, copyText, TITLES, useAuth, useTitle } from "../../lib";
import { DatePicker } from "../../datepicker";
import { dayStart, Section } from "../../ui/base";
import { CHART_MAX_SIDE, type ChartReply, type ChartRequest } from "../../../shared/charts";

type Chart = { url: string; name: string; width: number; height: number; count: number; description: string };

function shortage(reply: Exclude<ChartReply, { status: "Ok" }>, req: ChartRequest): string {
  const params = {
    amount: reply.amount,
    needed: req.width * req.height,
    extra: reply.extra,
    size: `${req.width}x${req.height}`,
  };
  return {
    Hidden: t("music.chartHidden"),
    NothingDrawn: t("music.chartNothingDrawn"),
    NotEnough: t("music.chartNotEnough", params),
    NotEnoughReleaseYear: t("music.chartNotEnoughYear", params),
    NotEnoughReleaseDecade: t("music.chartNotEnoughDecade", params),
    NotEnoughNonSingles: t("music.chartNotEnoughNonSingles", params),
  }[reply.status];
}

function describe(reply: Extract<ChartReply<Blob>, { status: "Ok" }>): string {
  return reply.names
    .map(({ artist, album }, index) =>
      album
        ? t("music.chartDescAlbum", { rank: index + 1, album, artist })
        : t("music.chartDescArtist", { rank: index + 1, artist })
    )
    .join("");
}

async function decodeChart(response: Response): Promise<ChartReply<Blob>> {
  const type = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (type === "multipart/form-data") {
    const form = await response.formData();
    const metadata = form.get("chart");
    const image = form.get("image");
    if (typeof metadata !== "string" || !(image instanceof Blob) || image.type !== "image/jpeg")
      throw new Error("Invalid chart data");
    return { ...JSON.parse(metadata), image };
  }
  if (type !== "application/json") throw new Error("Invalid chart data");
  const reply: ChartReply = await response.json();
  if (reply.status !== "Ok") return reply;
  const image = await fetch(`data:image/jpeg;base64,${reply.image}`);
  return { ...reply, image: await image.blob() };
}

function gridSize(value: string) {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(CHART_MAX_SIDE, Math.max(1, n)) : 1;
}

function Fold({ title, open, children }: { title: string; open: boolean; children: ReactNode }) {
  const [initial] = useState(open);
  return (
    <details className="chart-fold" open={initial}>
      <summary>
        {title}
        <ChevDownIcon />
      </summary>
      {children}
    </details>
  );
}

const ChartPlaceholder = memo(function ChartPlaceholder({ cols, rows }: { cols: number; rows: number }) {
  return (
    <div className="cm-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} aria-hidden>
      {Array.from({ length: cols * rows }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
});

export function ChartMaker() {
  const location = useLocation();
  const navigate = useNavigate();
  const { me } = useAuth();
  const [copyStatus, setCopyStatus] = useState("");
  const params = new URLSearchParams(location.search);
  const form = (location.state?.chartDraft as Form | undefined) ?? readSettings(params, me?.username);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [chart, setChart] = useState<Chart | null>(null);
  const request = useRef<AbortController | null>(null);
  useTitle(TITLES.chartMaker);

  useEffect(() => {
    if (!chart) return;
    return () => URL.revokeObjectURL(chart.url);
  }, [chart]);
  useEffect(() => () => request.current?.abort(), []);

  function settingsUrl(next: Form) {
    const query = writeSettings(params, next).toString();
    return { pathname: location.pathname, search: `?${query}`, hash: location.hash };
  }

  function update(next: Form, replace = true) {
    setCopyStatus("");
    // An incomplete size stays editable without replacing the last valid URL size.
    const previous = readSettings(params);
    const url = settingsUrl({
      ...next,
      width: validSide(next.width) ? next.width : previous.width,
      height: validSide(next.height) ? next.height : previous.height,
    });
    navigate(url, {
      replace,
      preventScrollReset: true,
      state: validSide(next.width) && validSide(next.height) ? null : { chartDraft: next },
    });
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) => update({ ...form, [key]: value });

  async function share() {
    const destination = settingsUrl(form);
    if (destination.search !== location.search) navigate(destination, { replace: true, preventScrollReset: true });
    const url = new URL(window.location.href);
    url.search = destination.search;
    setCopyStatus(t((await copyText(url.href)) ? "music.chartLinkCopied" : "music.chartLinkCopyFailed"));
  }

  const fail = (message: string) => {
    setChart(null);
    setError(true);
    setStatus(message);
  };

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (request.current) return;
    const width = Number(form.width);
    const height = Number(form.height);
    if (!form.username.trim()) return fail(t("music.chartEnterUsername"));
    if (!validSide(form.width) || !validSide(form.height)) {
      return fail(t("music.chartWholeNumbers"));
    }

    const custom = form.period === "custom";
    const req: ChartRequest = {
      username: form.username.trim(),
      kind: form.kind,
      period: form.period === "custom" ? "all" : form.period,
      from: custom ? (dayStart(form.fromDay) ?? null) : null,
      to: custom ? (dayStart(form.toDay, true) ?? null) : null,
      width,
      height,
      titles: form.titles,
      skip: form.skip,
      rainbow: form.rainbow,
      sfw: form.sfw,
      hideSingles: form.hideSingles,
      releaseFilter: form.releaseFilter,
      artist: form.filteredArtist,
      genres: form.genres
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean),
      censorArtists: form.censorArtists,
      censorAlbums: form.censorAlbums,
    };

    setBusy(true);
    setError(false);
    setStatus(t("music.chartDrawing"));
    const controller = new AbortController();
    request.current = controller;
    try {
      const reply = await api<ChartReply<Blob>>("/charts", {
        body: req,
        headers: { Accept: "multipart/form-data" },
        signal: controller.signal,
        decode: decodeChart,
      });
      if (controller.signal.aborted) return;
      if (reply.status !== "Ok") return fail(shortage(reply, req));
      const span = custom ? [form.fromDay, form.toDay].filter(Boolean).join("_") : "";
      const description = describe(reply);
      setLines(settingsLines(req));
      setChart({
        url: URL.createObjectURL(reply.image),
        name: `${req.kind === "artists" ? "artist" : "album"}-chart-${width}w-${height}h-${span || req.period}-${req.username}.jpg`,
        width: reply.width,
        height: reply.height,
        count: reply.drawn,
        description,
      });
      setStatus(t("music.chartDone", { count: reply.drawn, width: reply.width, height: reply.height }));
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause instanceof Error ? cause.message : t("music.chartFailed"));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }

  function download() {
    if (!chart) return;
    const link = document.createElement("a");
    link.href = chart.url;
    link.download = chart.name;
    link.click();
  }

  const cols = gridSize(form.width);
  const rows = gridSize(form.height);

  return (
    <div className="wrap page">
      <h1 className="page-title">{t("music.chartMaker")}</h1>
      <form className="chart-maker" onSubmit={generate}>
        <div className="cm-bar">
          <label className="cm-user">
            {t("music.chartUsername")}
            <Input value={form.username} onChange={(e) => set("username", e.target.value)} maxLength={64} required />
          </label>
          <label>
            {t("music.chartType")}
            <Select
              label={t("music.chartType")}
              value={form.kind}
              onChange={(v) => set("kind", v as Form["kind"])}
              options={[
                ["albums", t("music.albums")],
                ["artists", t("music.artists")],
              ]}
            />
          </label>
          <label>
            {t("music.chartPeriod")}
            <Select
              label={t("music.chartPeriod")}
              value={form.period}
              onChange={(v) => set("period", v as Form["period"])}
              options={periodOptions()}
            />
          </label>
          <label className="cm-num">
            {t("music.chartColumns")}
            <Input
              type="number"
              min="1"
              max={CHART_MAX_SIDE}
              value={form.width}
              onChange={(e) => set("width", e.target.value)}
            />
          </label>
          <label className="cm-num">
            {t("music.chartRows")}
            <Input
              type="number"
              min="1"
              max={CHART_MAX_SIDE}
              value={form.height}
              onChange={(e) => set("height", e.target.value)}
            />
          </label>
          <label>
            {t("music.chartTitles")}
            <Select
              label={t("music.chartTitles")}
              value={form.titles}
              onChange={(v) => set("titles", v as Form["titles"])}
              options={titleOptions()}
            />
          </label>
          <Button kind="btn" type="submit" loading={busy} disabled={busy}>
            {t("music.chartMake")}
          </Button>
          {form.period === "custom" && (
            <span className="daterange cm-dates">
              <label>
                {t("user.from")}{" "}
                <DatePicker
                  compact
                  label={t("user.from")}
                  placeholder={t("user.anyDate")}
                  value={form.fromDay}
                  onChange={(v) => set("fromDay", v)}
                  max={form.toDay || "now"}
                />
              </label>
              <label>
                {t("user.toLower")}{" "}
                <DatePicker
                  compact
                  label={t("user.to")}
                  placeholder={t("user.anyDate")}
                  value={form.toDay}
                  onChange={(v) => set("toDay", v)}
                  min={form.fromDay || undefined}
                  max="now"
                />
              </label>
            </span>
          )}
        </div>

        <div className="cm-body">
          <div className="cm-stage">
            {status && (
              <p className={error ? "form-error" : "text-site-muted"} role={error ? "alert" : "status"}>
                {status}
              </p>
            )}
            <div className="cm-canvas">
              {chart ? (
                <img src={chart.url} width={chart.width} height={chart.height} alt={t("music.chartGenerated")} />
              ) : (
                <ChartPlaceholder cols={cols} rows={rows} />
              )}
            </div>
            {!chart && <p className="text-site-muted">{t("music.chartPlaceholder")}</p>}
            {chart && (
              <div className="cm-meta">
                <p>{t("music.chartSize", { count: chart.count, width: chart.width, height: chart.height })}</p>
                {lines.length > 0 && (
                  <ul>
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
                <details>
                  <summary>{t("music.chartImageDescription")}</summary>
                  <p className="[overflow-wrap:anywhere]">{chart.description}</p>
                </details>
              </div>
            )}
          </div>

          <aside className="cm-side">
            <label>
              {t("music.chartPreset")}
              <Select
                label={t("music.chartPreset")}
                value=""
                options={[
                  ["", t("music.chartChoosePreset")],
                  ...presets.map(({ id, label }): [string, string] => [id, t(label)]),
                ]}
                onChange={(id) => {
                  const preset = presets.find((item) => item.id === id);
                  if (preset) update({ ...preset.form, username: form.username }, false);
                }}
              />
            </label>
            <div className="grid gap-2">
              <Button
                type="button"
                kind="btn ghost"
                onClick={share}
                disabled={!validSide(form.width) || !validSide(form.height)}
              >
                {t("music.chartCopyLink")}
              </Button>
              {copyStatus && (
                <p className="text-site-muted" role="status">
                  {copyStatus}
                </p>
              )}
            </div>
            <Button type="button" kind="btn ghost" onClick={download} disabled={busy || !chart}>
              {t("music.chartDownload")}
            </Button>
            <Section title={t("music.chartOptions")} sub>
              <div className="grid gap-3">
                <label className="check">
                  <Input type="checkbox" checked={form.skip} onChange={(e) => set("skip", e.target.checked)} />{" "}
                  {t("music.chartSkipNoArt")}
                </label>
                <label className="check">
                  <Input type="checkbox" checked={form.rainbow} onChange={(e) => set("rainbow", e.target.checked)} />{" "}
                  {t("music.chartRainbow")}
                </label>
                <label className="check">
                  <Input type="checkbox" checked={form.sfw} onChange={(e) => set("sfw", e.target.checked)} />{" "}
                  {t("music.chartSkipNsfw")}
                </label>
                <label className="check">
                  <Input
                    type="checkbox"
                    checked={form.hideSingles}
                    onChange={(e) => set("hideSingles", e.target.checked)}
                  />{" "}
                  {t("music.chartHideSingles")}
                </label>
              </div>
            </Section>
            <Fold title={t("music.chartFilters")} open={!!(form.releaseFilter || form.filteredArtist || form.genres)}>
              <div className="grid gap-3">
                <label>
                  {t("music.chartReleaseFilter")}
                  <Input
                    value={form.releaseFilter}
                    onChange={(e) => set("releaseFilter", e.target.value)}
                    placeholder={t("music.chartReleasePlaceholder")}
                  />
                </label>
                <label>
                  {t("music.chartArtist")}
                  <Input value={form.filteredArtist} onChange={(e) => set("filteredArtist", e.target.value)} />
                </label>
                <label>
                  {t("music.chartGenres")}
                  <Input
                    value={form.genres}
                    onChange={(e) => set("genres", e.target.value)}
                    placeholder={t("music.chartGenresPlaceholder")}
                  />
                </label>
              </div>
            </Fold>
            <Fold title={t("music.chartCensorList")} open={!!(form.censorArtists || form.censorAlbums)}>
              <div className="grid gap-3">
                <label>
                  {t("music.chartCensorArtists")}
                  <Input value={form.censorArtists} onChange={(e) => set("censorArtists", e.target.value)} />
                </label>
                <label>
                  {t("music.chartCensorAlbums")}
                  <Input value={form.censorAlbums} onChange={(e) => set("censorAlbums", e.target.value)} />
                </label>
                <p className="text-site-muted text-[13px]">{t("music.chartCensorHint")}</p>
              </div>
            </Fold>
          </aside>
        </div>
      </form>
    </div>
  );
}
