// Scrobble writers share this lock; the recommendation watermark takes it exclusively before reading MAX(id).
export const SCROBBLE_CHANGE_LOCK = 727005;
