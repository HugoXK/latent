/**
 * #205 AC4: the log level comes from `LATENT_LOG_LEVEL`, and the fields that
 * carry user content or credentials are redacted before pino writes them.
 *
 * Redaction is by key, not by value: a censored value cannot be recovered from
 * a log, and matching `Bearer …` would only catch the shape we happened to
 * think of.
 */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Anything with `write`, so a test can collect lines without pino's types. */
export interface LogSink {
  write(chunk: string): void;
}

/** An unrecognised value is a startup error, not a silent fallback to info. */
export function resolveLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined || raw === "") return "info";
  if (!(LOG_LEVELS as readonly string[]).includes(raw)) {
    throw new Error(
      `LATENT_LOG_LEVEL must be one of: ${LOG_LEVELS.join(", ")} (received "${raw}")`,
    );
  }
  return raw as LogLevel;
}

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-api-key']",
  "headers.authorization",
  "headers.cookie",
  "authorization",
  "apiKey",
  "api_key",
  "content",
  "body",
  "fragment",
  "prompt",
  "*.authorization",
  "*.apiKey",
  "*.api_key",
  "*.content",
  "*.body",
  "*.fragment",
  "*.prompt",
];

export interface LoggerOptions {
  level: LogLevel;
  redact: { paths: string[]; censor: string };
  stream?: LogSink;
}

export function loggerOptions(level: LogLevel, stream?: LogSink): LoggerOptions {
  return {
    level,
    redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    ...(stream === undefined ? {} : { stream }),
  };
}
