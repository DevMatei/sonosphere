export function contentEtag(body: ArrayBuffer | Uint8Array, type: string): string {
  const hash = new Bun.CryptoHasher("sha256").update(type).update("\0").update(body);
  return `"${hash.digest("hex")}"`;
}

export function notModified(req: Request, etag: string, headers: Record<string, string>): Response | undefined {
  if (req.method !== "GET" && req.method !== "HEAD") return;
  const condition = req.headers.get("If-None-Match");
  const tags = condition?.match(/(?:W\/)?"[!#-~\x80-\xff]*"/g);
  const validator = etag.replace(/^W\//, "");
  const matches = condition === "*" || tags?.some((tag) => tag.replace(/^W\//, "") === validator);
  if (matches) return new Response(null, { status: 304, headers: { ...headers, ETag: etag } });
}

export function revalidate(req: Request, body: BodyInit, etag: string, headers: Record<string, string>): Response {
  return (
    notModified(req, etag, headers) ??
    new Response(req.method === "HEAD" ? null : body, { headers: { ...headers, ETag: etag } })
  );
}

/** Weak validator: it is cheap to compute and only promises semantic equivalence. */
export const weakEtag = (body: string) => `W/"${body.length.toString(36)}-${Bun.hash(body).toString(36)}"`;

export function ifNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((tag) => {
    const value = tag.trim();
    return value === "*" || value === etag;
  });
}
