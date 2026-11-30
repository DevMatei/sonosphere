export type Inline =
  | { t: "text"; s: string }
  | { t: "code"; s: string }
  | { t: "b" | "i" | "u" | "s"; mark: string; kids: Inline[] }
  | { t: "link"; kids: Inline[]; url: string }
  | { t: "auto"; url: string };

// Groups: 1 code, 2 bold, 3 underline, 4 strike, 5 italic *, 6 italic _, 7+8 link text and url, 9 bare url.
export const BARE_URL = /https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"*_~]/;
const INLINE = new RegExp(
  /(`[^`\n]+`)|\*\*([^\n]+?)\*\*(?!\*)|__([^\n]+?)__(?!_)|~~([^\n]+?)~~|\*(?=\S)([^*\n]+?)(?<=\S)\*|(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|/
    .source + `(${BARE_URL.source})`,
  "g"
);

const matchers: RegExp[] = [];

export function inline(s: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  const re = (matchers[depth] ??= new RegExp(INLINE.source, "g"));
  re.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ t: "text", s: s.slice(last, m.index) });
    if (m[1]) out.push({ t: "code", s: m[1].slice(1, -1) });
    else if (m[2] !== undefined) out.push({ t: "b", mark: "**", kids: inline(m[2], depth + 1) });
    else if (m[3] !== undefined) out.push({ t: "u", mark: "__", kids: inline(m[3], depth + 1) });
    else if (m[4] !== undefined) out.push({ t: "s", mark: "~~", kids: inline(m[4], depth + 1) });
    else if (m[5] !== undefined) out.push({ t: "i", mark: "*", kids: inline(m[5], depth + 1) });
    else if (m[6] !== undefined) out.push({ t: "i", mark: "_", kids: inline(m[6], depth + 1) });
    else if (m[7] !== undefined) out.push({ t: "link", kids: inline(m[7], depth + 1), url: m[8] });
    else out.push({ t: "auto", url: m[9] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", s: s.slice(last) });
  return out;
}

type Line =
  | { kind: "h"; level: number; mark: string; text: string }
  | { kind: "quote" | "ul" | "ol"; mark: string; text: string }
  | { kind: "p"; text: string }
  | { kind: "blank" };

export function line(s: string): Line {
  let m: RegExpExecArray | null;
  if (!s.trim()) return { kind: "blank" };
  if ((m = /^(#{1,3}\s+)(.*)$/.exec(s))) return { kind: "h", level: m[1].trim().length, mark: m[1], text: m[2] };
  if ((m = /^(>\s?)(.*)$/.exec(s))) return { kind: "quote", mark: m[1], text: m[2] };
  if ((m = /^(\s*[-*•]\s+)(.*)$/.exec(s))) return { kind: "ul", mark: m[1], text: m[2] };
  if ((m = /^(\s*\d{1,3}[.)]\s+)(.*)$/.exec(s))) return { kind: "ol", mark: m[1], text: m[2] };
  return { kind: "p", text: s };
}
