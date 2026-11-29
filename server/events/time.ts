import tzLookup from "@photostructure/tz-lookup";

export function zoneAt(lat: number | null, lon: number | null): string | null {
  if (lat === null || lon === null) return null;
  try {
    return tzLookup(lat, lon);
  } catch {
    return null;
  }
}
