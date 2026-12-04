import pino from 'pino';

export type Logger = pino.Logger;

/**
 * Structured JSON logs. Secrets and document text never go into logs: known secret fields are
 * redacted, and callers log ids and counts, not content.
 */
export function createLogger(name: string): Logger {
  return pino({
    name,
    level: process.env.LOG_LEVEL ?? 'info',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.secret',
        '*.key',
        '*.token',
        '*.text',
        '*.question',
        '*.answer',
      ],
      censor: '[redacted]',
    },
  });
}
