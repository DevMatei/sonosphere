import { fail } from "../http";
import { tryReserveCounters } from "../kv";

const mb = (v: string | undefined, d: number | null) => {
  const n = Number(v);
  return v && n > 0 ? n * 1_000_000 : d;
};
const count = (v: string | undefined) => {
  const n = Number(v);
  return v && n > 0 ? Math.floor(n) : null;
};

export const caps = {
  siteBytes: mb(process.env.STORAGE_MAX_MB, null),
  userBytes: mb(process.env.STORAGE_USER_MB, 250_000_000)!,
  dailyWrites: count(process.env.STORAGE_DAILY_WRITES),
  dailyReads: count(process.env.STORAGE_DAILY_READS),
};

const today = () => new Date().toISOString().slice(0, 10);
// counters outlive their day a little, so a slow clock never reuses one
const DAY = 26 * 3600_000;

type Batch = { day: string; left: number; pending?: Promise<number | null>; retryAt?: number };
type Bucket = { prefix: string; size: number; batch?: Batch };

const reads: Bucket = { prefix: "storage-b", size: 100 };
const writes: Bucket = { prefix: "storage-a", size: 20 };

// An exhausted bucket fails fast for a minute; re-checking every file only adds Valkey round-trips.
const DENIED_RETRY_MS = 60_000;

async function refill(bucket: Bucket, batch: Batch, limit: number, n: number): Promise<number | null> {
  // Keep reservations small relative to low daily limits so idle replicas do not hoard them.
  const size = Math.max(n - batch.left, Math.min(bucket.size, Math.floor(limit / 100)));
  const reserved = await tryReserveCounters([{ key: `${bucket.prefix}:${batch.day}`, ttlMs: DAY, limit }], size);
  batch.pending = undefined;
  if (reserved === null) return null;
  const [count = 0] = reserved;
  batch.left += count;
  if (count > 0) batch.retryAt = undefined;
  return count;
}

async function spend(bucket: Bucket, limit: number, n: number): Promise<Batch | null> {
  if (n > limit) return null;
  for (;;) {
    const day = today();
    const batch = bucket.batch?.day === day ? bucket.batch : (bucket.batch = { day, left: 0 });
    if (batch.retryAt && Date.now() < batch.retryAt) return null;
    if (batch.left >= n) {
      batch.left -= n;
      return batch;
    }

    const reserved = await (batch.pending ??= refill(bucket, batch, limit, n));
    if (reserved === null) return null;
    if (!reserved && batch.left < n && day === today()) {
      batch.retryAt = Date.now() + DENIED_RETRY_MS;
      return null;
    }
  }
}

export async function spendWrites(n: number): Promise<void> {
  if (caps.dailyWrites === null) return;
  if (!(await spend(writes, caps.dailyWrites, n))) {
    fail(503, "pictureUploadsPausedTodayTry");
  }
}

export type Refund = () => void;

const noRefund = () => {};

/** Takes a read already reserved by this process, so repeated files skip the async spend path. */
export function takeRead(): Refund | null {
  if (caps.dailyReads === null) return noRefund;
  const day = today();
  const batch = reads.batch?.day === day ? reads.batch : (reads.batch = { day, left: 0 });
  if (batch.retryAt && Date.now() < batch.retryAt) return null;
  if (batch.left < 1) return null;
  batch.left--;
  return () => {
    batch.left++;
  };
}

/** Returns the refund for a failed storage read, or null when the read is denied. */
export async function spendRead(): Promise<Refund | null> {
  if (caps.dailyReads === null) return noRefund;
  const batch = await spend(reads, caps.dailyReads, 1);
  if (!batch) return null;
  return () => {
    batch.left++;
  };
}
