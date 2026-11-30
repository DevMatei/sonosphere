type Job = () => Promise<unknown>;
export type HousekeepingJob = {
  name: string;
  every: number;
  budget: number;
  lane?: string;
  run: Job;
};
type Jobs = {
  housekeeping: HousekeepingJob[];
  corrections: Job;
  expirePlaying: Job;
  digests?: Job;
  deliver: Job;
  report: (error: unknown) => void;
};

const CONCURRENCY = 2;
const FIRST_RUN = 60_000;
const CORRECTIONS = 600_000;
const PLAYING = 30_000;
const MAIL = 30_000;

const g = globalThis as { __spinStopBackgroundJobs?: () => void };

export function stopBackgroundJobs() {
  g.__spinStopBackgroundJobs?.();
  delete g.__spinStopBackgroundJobs;
}

const jittered = (every: number) => Math.round(every * (0.95 + Math.random() * 0.1));

export function startBackgroundJobs({ housekeeping, corrections, expirePlaying, digests, deliver, report }: Jobs) {
  stopBackgroundJobs();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const pending: HousekeepingJob[] = [];
  const lanes = new Set<string>();
  let active = 0;
  let stopped = false;

  const schedule = (job: HousekeepingJob, delay: number) => {
    if (stopped) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      pending.push(job);
      pump();
    }, delay);
    timers.add(timer);
  };

  const run = (job: HousekeepingJob) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active--;
      pump();
    };
    const done = () => {
      release();
      if (job.lane) lanes.delete(job.lane);
      pump();
    };
    const budget = setTimeout(() => {
      timers.delete(budget);
      release();
      if (!stopped) report(new Error(`${job.name} exceeded its ${job.budget} ms budget`));
    }, job.budget);
    timers.add(budget);
    const settled = Promise.resolve()
      .then(job.run)
      .then(
        () => undefined,
        (error) => report(error)
      )
      .finally(() => {
        clearTimeout(budget);
        timers.delete(budget);
        schedule(job, jittered(job.every));
      });
    void settled.then(done, done);
  };

  const pump = () => {
    while (!stopped && active < CONCURRENCY) {
      const index = pending.findIndex((job) => !job.lane || !lanes.has(job.lane));
      if (index === -1) return;
      const job = pending.splice(index, 1)[0]!;
      if (job.lane) lanes.add(job.lane);
      active++;
      run(job);
    }
  };

  for (const job of housekeeping) schedule(job, FIRST_RUN);
  const correctionsTimer = setInterval(() => void corrections().catch(report), CORRECTIONS);
  const playingTimer = setInterval(() => void expirePlaying().catch(report), PLAYING);
  const digestTimer = setInterval(() => void digests?.().catch(report), 60_000);
  const mailTimer = setInterval(() => void deliver().catch(report), MAIL);

  g.__spinStopBackgroundJobs = () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    clearInterval(correctionsTimer);
    clearInterval(playingTimer);
    clearInterval(digestTimer);
    clearInterval(mailTimer);
  };
  corrections().catch(report);
}

export async function drainServer(stop: (force?: boolean) => Promise<void>, release: Job, exit: () => void) {
  const forced = setTimeout(exit, 10_000);
  const drained = setTimeout(() => void stop(true).catch(() => {}), 2000);
  let releaseDeadline: ReturnType<typeof setTimeout> | undefined;
  const freed = Promise.race([
    release().catch(() => {}),
    new Promise((resolve) => {
      releaseDeadline = setTimeout(resolve, 2000);
    }),
  ]);
  try {
    await stop().then(
      () => freed,
      () => {}
    );
  } finally {
    clearTimeout(forced);
    clearTimeout(drained);
    clearTimeout(releaseDeadline);
    exit();
  }
}
