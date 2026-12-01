# Conversation mute

Mute is private to the viewer. `POST /api/dm/thread/:id/mute` and `POST /api/dm/group/:id/mute` take `{ "muted": true }` or `{ "muted": false }`. The response and the viewer-only `dm-mute` WebSocket event carry the new state and aggregate DM counts. Direct threads store the setting per participant; groups store it on the membership, so rejoining starts unmuted.

Muted conversations still receive messages and updates, stay in their normal inbox or request list, and keep their row-level unread counts and read markers. They are excluded from aggregate DM and request badges, in-app popups, immediate DM email, and unread email digests. Unmuting includes any messages still unread in the aggregate counts again.

- **Search (#26):** Keep muted conversations and messages eligible for the same results as unmuted ones. `DmThread.muted` and `DmGroup.muted` are viewer-specific presentation state.
- **Browser notifications (#29):** Skip notification creation when `dm.thread.muted` or `dm-group.muted` is true. Group events also omit `toast` for muted viewers. Continue processing muted events for the inbox and conversation view; a `dm-mute` event is a preference update, not a new message.
