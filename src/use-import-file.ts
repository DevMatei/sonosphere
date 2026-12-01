import { useEffect, useRef } from "react";
import {
  IMPORT_WORKER_PATH,
  type CsvOptions,
  type ImportWorkerReply,
  type ImportWorkerRequest,
} from "../shared/import-worker";
import { locale, t } from "./i18n";

const PARSE_DEADLINE = 120_000;
const CHUNK_DEADLINE = 30_000;

export class ImportReadError extends Error {
  constructor() {
    super(t("player.importReadFailed"));
  }
}

function openWorker() {
  let worker: Worker;
  try {
    worker = new Worker(IMPORT_WORKER_PATH, { type: "module" });
  } catch {
    throw new ImportReadError();
  }
  let pending: ((result: ImportWorkerReply | Error) => void) | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const complete = (result: ImportWorkerReply | Error) => {
    clearTimeout(deadline);
    const finish = pending;
    pending = undefined;
    finish?.(result);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    worker.terminate();
    complete(new ImportReadError());
  };
  worker.onmessage = (event: MessageEvent<ImportWorkerReply>) => complete(event.data);
  worker.onerror = worker.onmessageerror = close;

  const request = (message: ImportWorkerRequest) =>
    new Promise<ImportWorkerReply>((resolve, reject) => {
      if (closed || pending) return reject(new ImportReadError());
      pending = (result) => (result instanceof Error ? reject(result) : resolve(result));
      deadline = setTimeout(close, "file" in message ? PARSE_DEADLINE : CHUNK_DEADLINE);
      try {
        worker.postMessage(message);
      } catch {
        close();
      }
    });

  return { request, close };
}

export function useImportFile() {
  const current = useRef<ReturnType<typeof openWorker> | null>(null);
  const pending = useRef<ReturnType<typeof openWorker> | null>(null);
  const clear = () => {
    current.current?.close();
    pending.current?.close();
    current.current = null;
    pending.current = null;
  };
  useEffect(() => clear, []);

  const read = async (file: File, csv?: CsvOptions) => {
    if (!csv) clear();
    const worker = openWorker();
    pending.current?.close();
    pending.current = worker;
    try {
      const result = await worker.request({ file: file.slice(), name: file.name, locale: locale(), csv });
      if ("error" in result) throw new Error(result.error);
      if (!("preview" in result) || pending.current !== worker) throw new ImportReadError();
      current.current?.close();
      current.current = worker;
      return result.preview;
    } finally {
      if (pending.current === worker) pending.current = null;
      if (current.current !== worker) worker.close();
    }
  };
  const chunk = async (n: number) => {
    const worker = current.current;
    try {
      const result = await worker?.request({ chunk: n });
      if (result && "rows" in result) return result.rows;
      throw new ImportReadError();
    } catch (error) {
      if (current.current === worker) clear();
      throw error;
    }
  };
  return { read, chunk, clear };
}
