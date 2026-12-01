export function shoutLink(path: string, shoutId: unknown): string {
  if (typeof shoutId !== "number" || !Number.isSafeInteger(shoutId) || shoutId <= 0) return path;
  return `${path}#shout-${shoutId}`;
}
