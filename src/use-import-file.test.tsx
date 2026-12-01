import { beforeEach, expect, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IMPORT_WORKER_PATH, type ImportWorkerReply } from "../shared/import-worker";
import { t } from "./i18n";
import { useImportFile } from "./use-import-file";

type Hook = ReturnType<typeof useImportFile>;
type Post = (worker: FakeWorker, message: unknown) => void;

class FakeWorker {
  static last: FakeWorker | undefined;
  static onPost: Post | undefined;
  static constructError: Error | undefined;

  readonly path: string;
  readonly options: WorkerOptions | undefined;
  readonly posted: unknown[] = [];
  onmessage: ((event: MessageEvent<ImportWorkerReply>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;

  constructor(path: string, options?: WorkerOptions) {
    if (FakeWorker.constructError) throw FakeWorker.constructError;
    this.path = path;
    this.options = options;
    FakeWorker.last = this;
  }

  postMessage(message: unknown) {
    this.posted.push(message);
    FakeWorker.onPost?.(this, message);
  }

  terminate() {
    this.terminated = true;
  }

  reply(data: ImportWorkerReply) {
    this.onmessage?.({ data } as MessageEvent<ImportWorkerReply>);
  }
}

let hook: Hook | undefined;

function Probe(): ReactElement | null {
  hook = useImportFile();
  return null;
}

function mount() {
  renderToStaticMarkup(<Probe />);
  return hook!;
}

function file(name = "history.json") {
  return new File(["[]"], name);
}

beforeEach(() => {
  FakeWorker.last = undefined;
  FakeWorker.onPost = undefined;
  FakeWorker.constructError = undefined;
  hook = undefined;
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
});

test("reads a file in a module worker and returns its preview", async () => {
  const preview = { kind: "scrobbles" as const, total: 2, sample: [] };
  FakeWorker.onPost = (worker) => worker.reply({ preview });
  const api = mount();
  expect(await api.read(file())).toEqual(preview);

  const worker = FakeWorker.last!;
  expect(worker.path).toBe(IMPORT_WORKER_PATH);
  expect(worker.options).toEqual({ type: "module" });
  const message = worker.posted[0] as { file: Blob; name: string; locale: string };
  expect(message.name).toBe("history.json");
  expect(message.locale).toBe("en");
  expect(message.file).toBeInstanceOf(Blob);
});

test("requests later chunks through the same worker", async () => {
  FakeWorker.onPost = (worker, message) => {
    if (typeof message === "object" && message && "chunk" in message) {
      worker.reply({ rows: [{ artist: "A", track: "T", album: "" }] });
    } else {
      worker.reply({ preview: { kind: "scrobbles", total: 1, sample: [] } });
    }
  };
  const api = mount();
  await api.read(file());
  const worker = FakeWorker.last!;

  expect(await api.chunk(3)).toEqual([{ artist: "A", track: "T", album: "" }]);
  expect(worker.posted.at(-1)).toEqual({ chunk: 3 });
  expect(worker.terminated).toBe(false);

  api.clear();
  expect(worker.terminated).toBe(true);
});

test("keeps the applied preview's chunks after a CSV correction fails", async () => {
  const api = mount();
  FakeWorker.onPost = (worker) => worker.reply({ preview: { kind: "scrobbles", total: 1, sample: [] } });
  const source = file("history.csv");
  await api.read(source);
  const initial = FakeWorker.last!;

  FakeWorker.onPost = (worker) => worker.reply({ error: "Unable to parse" });
  await expect(
    api.read(source, { header: true, mapping: { artist: 0, album: -1, track: 1, timestamp: 2 }, offset: "+00:00" })
  ).rejects.toThrow("Unable to parse");
  expect(initial.terminated).toBe(false);
  expect(FakeWorker.last?.terminated).toBe(true);

  const rows = [{ artist: "A", track: "T", album: "" }];
  FakeWorker.onPost = (worker) => worker.reply({ rows });
  expect(await api.chunk(0)).toEqual(rows);
});

test("a malformed reply ends the read and removes the worker", async () => {
  FakeWorker.onPost = (worker) => worker.reply({ rows: [] });
  const api = mount();
  await expect(api.read(file())).rejects.toThrow(t("player.importReadFailed"));
  expect(FakeWorker.last?.terminated).toBe(true);
  await expect(api.chunk(0)).rejects.toThrow(t("player.importReadFailed"));
});

test("a worker error rejects the pending read", async () => {
  FakeWorker.onPost = (worker) => worker.onerror?.();
  const api = mount();
  await expect(api.read(file())).rejects.toThrow(t("player.importReadFailed"));
  expect(FakeWorker.last?.terminated).toBe(true);
});

test("an error message from the worker is passed through", async () => {
  FakeWorker.onPost = (worker) => worker.reply({ error: "Unreadable export" });
  const api = mount();
  await expect(api.read(file())).rejects.toThrow("Unreadable export");
  expect(FakeWorker.last?.terminated).toBe(true);
});

test("a worker that cannot start fails the read", async () => {
  FakeWorker.constructError = new Error("workers are blocked");
  const api = mount();
  await expect(api.read(file())).rejects.toThrow(t("player.importReadFailed"));
});

test("a failed postMessage closes the worker", async () => {
  const api = mount();
  FakeWorker.last = undefined;
  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: class extends FakeWorker {
      postMessage() {
        throw new Error("cannot post");
      }
    },
  });
  await expect(api.read(file())).rejects.toThrow(t("player.importReadFailed"));
  expect((FakeWorker.last as FakeWorker | undefined)?.terminated).toBe(true);
});

test("chunk requests without a read fail fast", async () => {
  const api = mount();
  await expect(api.chunk(0)).rejects.toThrow(t("player.importReadFailed"));
});

test("silent workers time out while parsing or reading chunks and can be replaced", async () => {
  const delays: number[] = [];
  const timer = setTimeout;
  const shorten = (callback: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (typeof callback !== "function") throw new TypeError("Expected timer callback");
    const run = () => callback(...args);
    if (ms !== 120_000 && ms !== 30_000) return timer(run, ms);
    delays.push(ms);
    return timer(run, 0);
  };
  const fake = spyOn(globalThis, "setTimeout").mockImplementation(shorten as unknown as typeof setTimeout);
  try {
    const api = mount();
    await expect(api.read(file())).rejects.toThrow(t("player.importReadFailed"));
    expect(FakeWorker.last?.terminated).toBe(true);
    const preview = { kind: "scrobbles" as const, total: 1, sample: [] };
    FakeWorker.onPost = (worker, message) => {
      if (message && typeof message === "object" && "file" in message) worker.reply({ preview });
    };
    expect(await api.read(file())).toEqual(preview);
    await expect(api.chunk(0)).rejects.toThrow(t("player.importReadFailed"));
    expect(FakeWorker.last?.terminated).toBe(true);
    expect(delays).toEqual([120_000, 120_000, 30_000]);
  } finally {
    fake.mockRestore();
  }
});
