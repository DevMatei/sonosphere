export function contentEtag(body: ArrayBuffer | Uint8Array, type: string): string {
  const hash = new Bun.CryptoHasher("sha256").update(type).update("\0").update(body);
  return `"${hash.digest("hex")}"`;
}

export function revalidate(req: Request, body: BodyInit, etag: string, headers: Record<string, string>): Response {
  const condition = req.headers.get("If-None-Match");
  const tags = condition?.match(/(?:W\/)?"[!#-~\x80-\xff]*"/g);
  const validator = etag.replace(/^W\//, "");
  const matches = condition === "*" || tags?.some((tag) => tag.replace(/^W\//, "") === validator);
  const responseHeaders = { ...headers, ETag: etag };
  if (req.method === "GET" || req.method === "HEAD") {
    if (matches) return new Response(null, { status: 304, headers: responseHeaders });
  }
  return new Response(req.method === "HEAD" ? null : body, { headers: responseHeaders });
}
