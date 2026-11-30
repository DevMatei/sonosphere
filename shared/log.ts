type Level = "debug" | "info" | "warn" | "error";
type Meta = Record<string, unknown>;

const write = (level: Level, scope: string, message: string, meta?: Meta) => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, scope, message, ...meta }, (_key, value) =>
    value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value
  );
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export type Logger = {
  debug: (message: string, meta?: Meta) => void;
  info: (message: string, meta?: Meta) => void;
  warn: (message: string, meta?: Meta) => void;
  error: (message: string, meta?: Meta) => void;
};

export const logger = (scope: string): Logger => ({
  debug: (message, meta) => write("debug", scope, message, meta),
  info: (message, meta) => write("info", scope, message, meta),
  warn: (message, meta) => write("warn", scope, message, meta),
  error: (message, meta) => write("error", scope, message, meta),
});
