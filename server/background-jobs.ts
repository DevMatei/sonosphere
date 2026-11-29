type Job = () => Promise<unknown>;
type Jobs = {
  tidy: Job;
  corrections: Job;
  expirePlaying: Job;
  deliver: Job;
  report: (error: unknown) => void;
};

const g = globalThis as { __spinStopBackgroundJobs?: () => void };

export function stopBackgroundJobs() {
  g.__spinStopBackgroundJobs?.();
  delete g.__spinStopBackgroundJobs;
}

export function startBackgroundJobs({ tidy, corrections, expirePlaying, deliver, report }: Jobs) {
  stopBackgroundJobs();
  const runTidy = () => {
    corrections().catch(report);
    tidy().catch(report);
  };
  const first = setTimeout(runTidy, 60_000);
  const housekeeping = setInterval(runTidy, 600_000);
  const playing = setInterval(() => expirePlaying().catch(report), 30_000);
  const mail = setInterval(() => deliver().catch(report), 30_000);
  g.__spinStopBackgroundJobs = () => {
    clearTimeout(first);
    clearInterval(housekeeping);
    clearInterval(playing);
    clearInterval(mail);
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
