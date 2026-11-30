import { useEffect, useRef } from "react";
import { IMPORT_WORKER_PATH, type ImportWorkerReply, type ImportWorkerRequest } from "../shared/import-worker";
import { locale, t } from "./i18n";

function openWorker() {
  const readFailed = () => new Error(t("player.importReadFailed"));
  let worker: Worker;
  try {
    worker = new Worker(IMPORT_WORKER_PATH, { type: "module" });
  } catch {
    throw readFailed();
  }
  let pending: ((result: ImportWorkerReply | Error) => void) | undefined;
  let closed = false;
  const complete = (result: ImportWorkerReply | Error) => {
    const finish = pending;
    pending = undefined;
    finish?.(result);
  };
  const close = () => {
    closed = true;
    worker.terminate();
    complete(readFailed());
  };
  worker.onmessage = (event: MessageEvent<ImportWorkerReply>) => complete(event.data);
  worker.onerror = worker.onmessageerror = close;

  const request = (message: ImportWorkerRequest) =>
    new Promise<ImportWorkerReply>((resolve, reject) => {
      if (closed || pending) return reject(readFailed());
      pending = (result) => (result instanceof Error ? reject(result) : resolve(result));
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
  const clear = () => {
    current.current?.close();
    current.current = null;
  };
  useEffect(() => clear, []);

  const read = async (file: File) => {
    clear();
    const worker = openWorker();
    current.current = worker;
    try {
      const result = await worker.request({ file: file.slice(), name: file.name, locale: locale() });
      if ("preview" in result) return result.preview;
      throw new Error("error" in result ? result.error : t("player.importReadFailed"));
    } catch (error) {
      if (current.current === worker) clear();
      throw error;
    }
  };
  const chunk = async (n: number) => {
    const result = await current.current?.request({ chunk: n });
    if (result && "rows" in result) return result.rows;
    throw new Error(t("player.importReadFailed"));
  };
  return { read, chunk, clear };
}
