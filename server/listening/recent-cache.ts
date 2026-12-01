export const recentTotals = new Map<string, { total: Promise<number>; until: number }>();
export const lifetimeRecentKey = (userId: number) => `lifetime:${userId}`;
