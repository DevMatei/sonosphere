export type RelayDelivery = { queued: number; retrying: number; quarantined: number };

export type QuarantinedMirror = {
  id: number;
  username: string;
  createdAt: number;
  failedAt: number;
  attempts: number;
  listenCount: number | null;
  playingNow: boolean;
  canRetry: boolean;
};

export type QuarantinedMirrors = { items: QuarantinedMirror[]; total: number; limit: number };
