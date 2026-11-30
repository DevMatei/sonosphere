import { buildImportWorker } from "../scripts/import-worker";
import { IMPORT_WORKER_PATH } from "../shared/import-worker";

export const importWorkerRoutes = {
  [IMPORT_WORKER_PATH]: async () => {
    return new Response(await buildImportWorker(false), {
      headers: { "Content-Type": "text/javascript", "Cache-Control": "no-store" },
    });
  },
};
