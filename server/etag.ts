/** Weak validator: it is cheap to compute and only promises semantic equivalence. */
export const weakEtag = (body: string) => `W/"${body.length.toString(36)}-${Bun.hash(body).toString(36)}"`;

export function ifNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((tag) => {
    const value = tag.trim();
    return value === "*" || value === etag;
  });
}
