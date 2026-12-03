export const NEW_RELEASE = "newRelease";

export type NewRelease = {
  id: number;
  title: string;
  artist: string;
  image: string | null;
  releaseDate: string;
  releaseType: string | null;
};
/** `listened` is false until the viewer has any scrobbles, which is when the import prompt shows instead. */
export type NewReleases = { recent: NewRelease[]; upcoming: NewRelease[]; listened: boolean };
export type NewReleaseNotice = { albumId: number; title: string; artist: string };
