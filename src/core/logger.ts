/**
 * Logging infrastructure using pino
 */

import pino from 'pino';

/**
 * Log levels
 */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * Serializers for logged errors. pino serializes only the `err` key by
 * default; a bare Error under `error` would otherwise be written as `{}`, with
 * its message and stack lost. Values without a string `message` pass through
 * unchanged; a plain object with one is written with `type` and `stack` added
 * and its own fields (such as `code`) kept.
 */
export const LOG_SERIALIZERS: { err: pino.SerializerFn; error: pino.SerializerFn } = {
  err: pino.stdSerializers.err,
  error: pino.stdSerializers.err,
};

/**
 * Create logger instance
 */
export function createLogger(level: LogLevel = 'info'): pino.Logger {
  // Detect MCP stdio mode
  // When stdout is not a TTY, we're likely in MCP stdio mode
  const isMCPStdio = !process.stdout.isTTY;

  // MCP stdio mode: NO pretty printing, stderr only.
  // Sync writes: with sync: false pino flushes leftover lines on exit, and once
  // the client is gone that flush retries EPIPE forever (sonic-boom 4.x), so the
  // process never exits. Sync mode has no exit flush and stops logging on EPIPE.
  if (isMCPStdio) {
    return pino(
      { level: process.env.LOG_LEVEL || level, serializers: LOG_SERIALIZERS },
      pino.destination({ dest: 2, sync: true })
    );
  }

  // Development/terminal mode: use pretty printing
  return pino(
    {
      level: process.env.LOG_LEVEL || level,
      serializers: LOG_SERIALIZERS,
      transport:
        process.env.NODE_ENV !== 'production'
          ? {
              target: 'pino-pretty',
              options: {
                colorize: true,
                translateTime: 'HH:MM:ss',
                ignore: 'pid,hostname',
                destination: 2, // Explicit stderr for transport
              },
            }
          : undefined,
    }
  );
}

/**
 * Default logger instance
 */
export const logger = createLogger();

/**
 * Create child logger with additional context
 */
export function createChildLogger(bindings: Record<string, unknown>): pino.Logger {
  return logger.child(bindings);
}
