export const PLAYBACK_SOURCES = ["youtube", "music", "spotify"] as const;
export type PlaybackSource = (typeof PLAYBACK_SOURCES)[number];

export const isPlaybackSource = (v: unknown): v is PlaybackSource =>
  typeof v === "string" && (PLAYBACK_SOURCES as readonly string[]).includes(v);

/** Every source once, in the listener's order, with any they haven't placed after. */
export const parsePlaybackOrder = (saved: string): PlaybackSource[] => [
  ...new Set([...saved.split(",").filter(isPlaybackSource), ...PLAYBACK_SOURCES]),
];
