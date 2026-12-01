import codeSvg from "@phosphor-icons/core/bold/code-bold.svg" with { type: "text" };
import imageSvg from "@phosphor-icons/core/bold/image-bold.svg" with { type: "text" };
import linkSimpleSvg from "@phosphor-icons/core/bold/link-simple-bold.svg" with { type: "text" };
import listBulletsSvg from "@phosphor-icons/core/bold/list-bullets-bold.svg" with { type: "text" };
import listNumbersSvg from "@phosphor-icons/core/bold/list-numbers-bold.svg" with { type: "text" };
import quotesSvg from "@phosphor-icons/core/bold/quotes-bold.svg" with { type: "text" };
import textBSvg from "@phosphor-icons/core/bold/text-b-bold.svg" with { type: "text" };
import textHTwoSvg from "@phosphor-icons/core/bold/text-h-two-bold.svg" with { type: "text" };
import textItalicSvg from "@phosphor-icons/core/bold/text-italic-bold.svg" with { type: "text" };
import textStrikethroughSvg from "@phosphor-icons/core/bold/text-strikethrough-bold.svg" with { type: "text" };
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { api, num } from "./lib";
import { t, type MessageKey } from "./i18n";
import type { ImageSaved } from "../shared/images";
import { inline, line, type Inline } from "./md-parse";
import { phosphorIcon } from "./phosphor-icon";

const Code = phosphorIcon(codeSvg);
const Image = phosphorIcon(imageSvg);
const LinkSimple = phosphorIcon(linkSimpleSvg);
const ListBullets = phosphorIcon(listBulletsSvg);
const ListNumbers = phosphorIcon(listNumbersSvg);
const Quotes = phosphorIcon(quotesSvg);
const TextB = phosphorIcon(textBSvg);
const TextHTwo = phosphorIcon(textHTwoSvg);
const TextItalic = phosphorIcon(textItalicSvg);
const TextStrikethrough = phosphorIcon(textStrikethroughSvg);

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ESCAPES[c]);
const mark = (s: string) => `<span class="md-mark">${esc(s)}</span>`;

function paint(list: Inline[]): string {
  return list
    .map((n) => {
      switch (n.t) {
        case "text":
          return esc(n.s);
        case "code":
          return `${mark("`")}<code>${esc(n.s)}</code>${mark("`")}`;
        case "link":
          return `${mark("[")}<span class="md-link">${paint(n.kids)}</span>${mark(`](${n.url})`)}`;
        case "auto":
          return `<span class="md-link">${esc(n.url)}</span>`;
        default: {
          const tag = n.t === "b" ? "strong" : n.t === "i" ? "em" : n.t;
          return `${mark(n.mark)}<${tag}>${paint(n.kids)}</${tag}>${mark(n.mark)}`;
        }
      }
    })
    .join("");
}

/** The source text, untouched, with spans around what the markup means. Its textContent is always the source. */
function highlight(text: string): string {
  const rows = text.split("\n").map((s) => {
    const l = line(s);
    if (l.kind === "blank") return esc(s);
    if (l.kind === "p") return paint(inline(s));
    const cls = l.kind === "h" ? `md-h md-h${l.level}` : `md-${l.kind}`;
    return `<span class="${cls}">${mark(l.mark)}${paint(inline(l.text))}</span>`;
  });
  return rows.join("\n") + "<br>";
}

type Sel = [number, number];
/** One undo/redo step. A burst of typing is merged into one. */
type Snap = { text: string; sel: Sel; at: number; typed: boolean };

function getSel(el: HTMLElement): Sel | null {
  const s = window.getSelection();
  if (!s || !s.rangeCount || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return null;
  const at = (node: Node, off: number) => {
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, off);
    return r.toString().length;
  };
  const a = at(s.anchorNode!, s.anchorOffset);
  const b = at(s.focusNode!, s.focusOffset);
  return [Math.min(a, b), Math.max(a, b)];
}

function setSel(el: HTMLElement, [a, b]: Sel, backward = false) {
  const find = (off: number): [Node, number] => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    let last: Node | null = null;
    let left = off;
    while ((n = w.nextNode())) {
      const len = n.nodeValue!.length;
      if (left <= len) return [n, left];
      left -= len;
      last = n;
    }
    return last ? [last, last.nodeValue!.length] : [el, 0];
  };
  const [start, startOffset] = find(a);
  const [end, endOffset] = a === b ? [start, startOffset] : find(b);
  const selection = window.getSelection();
  if (backward) selection?.setBaseAndExtent(end, endOffset, start, startOffset);
  else selection?.setBaseAndExtent(start, startOffset, end, endOffset);
}

type Edit = (text: string, sel: Sel) => { text: string; sel: Sel };

/** Wraps the selection in a marker, or unwraps it if it already is. */
const wrap =
  (m: string, placeholder: MessageKey, close = m): Edit =>
  (text, [a, b]) => {
    if (text.slice(a - m.length, a) === m && text.slice(b, b + close.length) === close) {
      return {
        text: text.slice(0, a - m.length) + text.slice(a, b) + text.slice(b + close.length),
        sel: [a - m.length, b - m.length],
      };
    }
    const inner = text.slice(a, b) || t(placeholder);
    return {
      text: text.slice(0, a) + m + inner + close + text.slice(b),
      sel: [a + m.length, a + m.length + inner.length],
    };
  };

const ANY_PREFIX = /^(#{1,3}\s+|>\s?|\s*[-*•]\s+|\s*\d{1,3}[.)]\s+)/;

/** Puts a prefix on every selected line, or takes it off if they all have it. */
const prefix =
  (make: (i: number) => string, test: RegExp): Edit =>
  (t, [a, b]) => {
    const from = t.lastIndexOf("\n", a - 1) + 1;
    const end = t.indexOf("\n", b);
    const to = end < 0 ? t.length : end;
    const rows = t.slice(from, to).split("\n");
    const on = rows.every((r) => test.test(r));
    const next = rows.map((r, i) => (on ? r.replace(test, "") : make(i) + r.replace(ANY_PREFIX, ""))).join("\n");
    if (rows.length > 1) return { text: t.slice(0, from) + next + t.slice(to), sel: [from, from + next.length] };
    const shift = next.length - (to - from);
    return { text: t.slice(0, from) + next + t.slice(to), sel: [Math.max(from, a + shift), Math.max(from, b + shift)] };
  };

const insertLink: Edit = (text, [a, b]) => {
  const inner = text.slice(a, b) || t("common.mdLinkText");
  const url = "https://";
  const caret = a + inner.length + 3 + url.length;
  return { text: `${text.slice(0, a)}[${inner}](${url})${text.slice(b)}`, sel: [caret, caret] };
};

const IMAGE_TOOL = {
  name: "common.mdImage" as MessageKey,
  keys: undefined,
  Icon: Image,
  edit: ((text, [a, b]) => {
    const alt = text.slice(a, b) || t("common.mdImageDescription");
    const inserted = `![${alt}](https://)`;
    return {
      text: text.slice(0, a) + inserted + text.slice(b),
      sel: [a + inserted.length - 1, a + inserted.length - 1],
    };
  }) as Edit,
};

const TOOLS: { name: MessageKey; keys?: string; Icon: ReturnType<typeof phosphorIcon>; edit: Edit }[] = [
  { name: "common.mdBold", keys: "b", Icon: TextB, edit: wrap("**", "common.mdBoldText") },
  { name: "common.mdItalic", keys: "i", Icon: TextItalic, edit: wrap("*", "common.mdItalicText") },
  { name: "common.mdStrikethrough", Icon: TextStrikethrough, edit: wrap("~~", "common.mdStruckText") },
  { name: "common.mdCode", keys: "e", Icon: Code, edit: wrap("`", "common.mdCodeText") },
  { name: "common.mdLink", keys: "k", Icon: LinkSimple, edit: insertLink },
  { name: "common.mdHeading", Icon: TextHTwo, edit: prefix(() => "## ", /^#{1,3}\s+/) },
  { name: "common.mdQuote", Icon: Quotes, edit: prefix(() => "> ", /^>\s?/) },
  { name: "common.mdBulletedList", Icon: ListBullets, edit: prefix(() => "- ", /^\s*[-*•]\s+/) },
  { name: "common.mdNumberedList", Icon: ListNumbers, edit: prefix((i) => `${i + 1}. `, /^\s*\d{1,3}[.)]\s+/) },
];

/** Highlighted element selector to the toolbar button it lights up. */
const ON: [string, MessageKey][] = [
  ["strong", "common.mdBold"],
  ["em", "common.mdItalic"],
  ["s, del", "common.mdStrikethrough"],
  ["code", "common.mdCode"],
  [".md-link", "common.mdLink"],
  [".md-h", "common.mdHeading"],
  [".md-quote", "common.mdQuote"],
  [".md-ul", "common.mdBulletedList"],
  [".md-ol", "common.mdNumberedList"],
];

const modLabel = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : t("common.mdCtrl"));

// Enter inside a list carries the bullet on; Enter on an empty bullet ends the list.
const newlineEdit: Edit = (t, [a, b]) => {
  const from = t.lastIndexOf("\n", a - 1) + 1;
  const row = t.slice(from, a);
  const m = /^(\s*)(?:([-*•])|(\d{1,3})([.)]))(\s+)(.*)$/.exec(row) || /^()(>)()()(\s?)(.*)$/.exec(row);
  if (m && a === b) {
    if (!m[6]) return { text: t.slice(0, from) + t.slice(a), sel: [from, from] };
    const bullet = m[3] ? Number(m[3]) + 1 + m[4] : m[2];
    const next = `${m[1]}${bullet}${m[5] || " "}`;
    return { text: `${t.slice(0, a)}\n${next}${t.slice(b)}`, sel: [a + 1 + next.length, a + 1 + next.length] };
  }
  return { text: `${t.slice(0, a)}\n${t.slice(b)}`, sel: [a + 1, a + 1] };
};

type MdEditorProps = {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  maxLength?: number;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
  images?: boolean;
  imageUpload?: "about" | "changelog";
};

/** A plain-text editor that formats as you type: the markup stays visible and editable. Pastes arrive as plain text. */
export default function MdEditor({
  value,
  onChange,
  rows = 10,
  maxLength,
  label,
  placeholder,
  autoFocus,
  images = false,
  imageUpload,
}: MdEditorProps) {
  const uploadInput = useRef<HTMLInputElement>(null);
  const latestValue = useRef(value);
  latestValue.current = value;
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const text = useRef<string | null>(null);
  const composing = useRef(false);
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const undo = useRef<Snap[]>([]);
  const redo = useRef<Snap[]>([]);
  const change = useRef(onChange);
  change.current = onChange;

  // the toolbar formats the caret is sitting in, as a "|"-joined list of tool keys
  const [on, setOn] = useState("");
  const lastOn = useRef("");
  const updateToolbar = useCallback((next: string) => {
    if (next === lastOn.current) return;
    lastOn.current = next;
    setOn(next);
  }, []);
  const scan = useCallback(() => {
    const el = ref.current;
    if (!el || document.activeElement !== el) return;
    const s = window.getSelection();
    if (!s || !s.rangeCount || !el.contains(s.anchorNode)) {
      updateToolbar("");
      return;
    }
    const found = new Set<string>();
    const note = (n: Element) => {
      const hit = ON.find(([sel]) => n.matches(sel));
      if (hit) found.add(hit[1]);
    };
    for (const node of [s.anchorNode, s.focusNode]) {
      // a caret resting on the markers themselves still counts as inside what they wrap
      const m = node?.parentElement?.closest(".md-mark");
      if (m && el.contains(m)) {
        for (const sib of [m.previousElementSibling, m.nextElementSibling]) {
          if (sib && !sib.matches(".md-mark")) note(sib);
        }
      }
      for (let n: Node | null = node; n && n !== el; n = n.parentNode) {
        if (n instanceof Element) note(n);
      }
    }
    updateToolbar([...found].sort().join("|"));
  }, [updateToolbar]);
  useEffect(() => {
    document.addEventListener("selectionchange", scan);
    return () => document.removeEventListener("selectionchange", scan);
  }, [scan]);

  const draw = useCallback(
    (t: string, sel: Sel | null, backward = false) => {
      clearTimeout(highlightTimer.current);
      const el = ref.current!;
      text.current = t;
      el.innerHTML = highlight(t);
      el.dataset.empty = t ? "" : "1";
      if (sel) setSel(el, [Math.min(sel[0], t.length), Math.min(sel[1], t.length)], backward);
      scan();
    },
    [scan]
  );

  useLayoutEffect(() => () => clearTimeout(highlightTimer.current), []);

  const remember = (typed: boolean, sel: Sel) => {
    const top = undo.current.at(-1);
    const now = Date.now();
    if (typed && top?.typed && now - top.at < 600) {
      top.at = now;
      return;
    }
    undo.current.push({ text: text.current ?? "", sel, at: now, typed });
    if (undo.current.length > 200) undo.current.shift();
    redo.current = [];
  };
  const commit = (t: string, sel: Sel, typed: boolean, before: Sel) => {
    if (maxLength && t.length > maxLength) t = t.slice(0, maxLength);
    if (t === text.current) {
      draw(t, sel);
      return;
    }
    remember(typed, before);
    draw(t, sel);
    change.current(t);
  };
  const apply = (edit: Edit) => {
    const el = ref.current!;
    el.focus();
    const sel: Sel = getSel(el) ?? [text.current!.length, text.current!.length];
    const r = edit(text.current ?? "", sel);
    commit(r.text, r.sel, false, sel);
  };
  const insert = (s: string) =>
    apply((t, [a, b]) => ({ text: t.slice(0, a) + s + t.slice(b), sel: [a + s.length, a + s.length] }));

  useLayoutEffect(() => {
    const el = ref.current!;
    try {
      el.contentEditable = "plaintext-only";
    } catch {
      el.contentEditable = "true";
    }
    if (autoFocus) {
      el.focus();
      setSel(el, [value.length, value.length]);
    }
  }, []);
  useLayoutEffect(() => {
    if (value === text.current) return;
    draw(value, document.activeElement === ref.current ? getSel(ref.current!) : null);
  }, [value, draw]);

  const onInput = () => {
    const el = ref.current!;
    if (composing.current) return;
    const sel: Sel = getSel(el) ?? [0, 0];
    const t = el.textContent || "";
    // where the caret was before this keystroke
    const grown = Math.max(t.length - (text.current ?? "").length, 0);
    const before: Sel = [Math.max(0, sel[0] - grown), Math.max(0, sel[1] - grown)];
    if (maxLength && t.length > maxLength) {
      commit(t, sel, true, before);
      return;
    }

    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => {
      const sel = document.activeElement === el ? getSel(el) : null;
      const selection = window.getSelection();
      const backward = selection?.direction === "backward";
      draw(t, sel, backward);
    }, 150);
    if (t === text.current) return;
    remember(true, before);
    text.current = t;
    el.dataset.empty = t ? "" : "1";
    change.current(t);
  };
  const step = (from: typeof undo, to: typeof redo) => {
    const s = from.current.pop();
    if (!s) return;
    to.current.push({ text: text.current ?? "", sel: getSel(ref.current!) ?? [0, 0], at: 0, typed: false });
    draw(s.text, s.sel);
    change.current(s.text);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (e.key === "Enter" && !mod) {
      e.preventDefault();
      apply(newlineEdit);
      return;
    }
    if (!mod || e.altKey) return;
    if (key === "z") {
      e.preventDefault();
      if (e.shiftKey) step(redo, undo);
      else step(undo, redo);
      return;
    }
    if (key === "y") {
      e.preventDefault();
      step(redo, undo);
      return;
    }
    const tool = !e.shiftKey && TOOLS.find((x) => x.keys === key);
    if (tool) {
      e.preventDefault();
      apply(tool.edit);
    }
  };
  const onDrop = (e: DragEvent) => {
    const s = e.dataTransfer.getData("text/plain");
    if (!s) return;
    e.preventDefault();
    insert(s.replace(/\r\n?/g, "\n"));
  };

  const active = new Set(on.split("|"));
  return (
    <div className="md-editor">
      <div className="md-tools" role="toolbar" aria-label={t("common.mdFormatting")}>
        {(images && !imageUpload ? [...TOOLS, IMAGE_TOOL] : TOOLS).map(({ name, keys, Icon, edit }, i) => (
          <button
            key={name}
            type="button"
            className={`md-tool${i === 5 ? " gap" : ""}${active.has(name) ? " on" : ""}`}
            aria-pressed={active.has(name)}
            title={
              keys ? t("common.mdShortcut", { label: t(name), shortcut: modLabel() + keys.toUpperCase() }) : t(name)
            }
            aria-label={t(name)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => apply(edit)}
          >
            <Icon aria-hidden />
          </button>
        ))}
        {imageUpload && (
          <button
            type="button"
            className="md-tool"
            aria-label={t("common.mdUploadImage")}
            title={t("common.mdUploadImage")}
            disabled={uploading}
            onClick={() => uploadInput.current?.click()}
          >
            <Image aria-hidden />
          </button>
        )}
      </div>
      {imageUpload && (
        <input
          ref={uploadInput}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file || uploading) return;
            setUploadError("");
            if (file.size > 8_000_000) {
              setUploadError(t("common.mdImagesUnder8"));
              return;
            }
            setUploading(true);
            try {
              const saved = await api<ImageSaved>(`/image?type=${imageUpload}`, {
                raw: file,
                headers: { "Content-Type": file.type },
              });
              const next = `${latestValue.current}\n\n![${t("common.mdImageDescription")}](/api/image/${saved.image})`;
              if (maxLength && next.length > maxLength) throw new Error(t("common.mdNoRoom"));
              onChange(next);
            } catch (error) {
              setUploadError(error instanceof Error ? error.message : t("common.mdUploadFailed"));
            } finally {
              setUploading(false);
            }
          }}
        />
      )}
      {uploading && (
        <p role="status" className="small muted">
          {t("common.mdUploading")}
        </p>
      )}
      {uploadError && (
        <p role="alert" className="form-error">
          {uploadError}
        </p>
      )}
      <div
        ref={ref}
        className="md-input md"
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        data-placeholder={placeholder || ""}
        spellCheck
        suppressContentEditableWarning
        style={{ minHeight: `calc(${rows} * 1.6em + 22px)` }}
        onInput={onInput}
        onFocus={scan}
        onBlur={() => updateToolbar("")}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          clearTimeout(highlightTimer.current);
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          onInput();
        }}
        onPaste={(e) => {
          e.preventDefault();
          insert(e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
        }}
        onDrop={onDrop}
      />
      {maxLength && value.length > maxLength * 0.9 ? (
        <div className="md-count">
          {num(value.length)} / {num(maxLength)}
        </div>
      ) : null}
    </div>
  );
}
