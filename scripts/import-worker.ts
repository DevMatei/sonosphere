export async function buildImportWorker(production: boolean) {
  const { outputs } = await Bun.build({
    entrypoints: ["src/import-worker.ts"],
    target: "browser",
    minify: production,
    define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
  });
  return outputs[0];
}
