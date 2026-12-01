import type { Paging, PublicUser } from "./users";
import type { TopAlbum, TopTrack } from "./listening";

export type SimilarArtist = { id: number; name: string; image: string | null; match: number; listeners: number };
type SharedArtist = { name: string; image: string | null; weight: number };
export type Neighbour = PublicUser & { match: number; shared: SharedArtist[] };
export type TasteLabel = "Super" | "Very High" | "High" | "Medium" | "Low" | "Very Low";
export type Taste = { score: number; label: TasteLabel; artists: SharedArtist[] };
export type ArtistRecommendationReason =
  | { kind: "similar"; artists: string[] }
  | { kind: "neighbours" }
  | { kind: "taste" };
export type RecommendationReason =
  | ArtistRecommendationReason
  | { kind: "familiarArtist"; artist: string }
  | { kind: "recommendedArtist"; artist: string; reason: ArtistRecommendationReason };
export type RecommendedAlbum = TopAlbum & { reason?: RecommendationReason };
export type RecommendedTrack = TopTrack & { reason?: RecommendationReason };
export type Recommendation = {
  id: number;
  name: string;
  image: string | null;
  listeners: number;
  because: string[];
  tags: string[];
  via: "similar" | "neighbours" | "taste";
  reason?: ArtistRecommendationReason;
};

export type DislikeKind = "artist" | "album" | "track";
export type DismissedRecommendation = {
  kind: DislikeKind;
  id: number;
  name: string | null;
  artist: string;
  at: number;
};
export type DismissedRecommendations = Paging & { items: DismissedRecommendation[]; total: number };
