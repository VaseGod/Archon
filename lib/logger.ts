/**
 * lib/logger.ts
 * Structured JSON logger used across all Archon modules.
 * Format: { ts, level, module, message, meta }
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  module: string;
  message: string;
  meta?: Record<string, unknown>;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function getConfiguredLevel(): LogLevel {
  const raw = process.env['LOG_LEVEL'] ?? 'info';
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return 'info';
}

function emit(level: LogLevel, module: string, message: string, meta?: Record<string, unknown>): void {
  const configured = getConfiguredLevel();
  if (LOG_LEVELS[level] < LOG_LEVELS[configured]) return;

  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    module,
    message,
    ...(meta !== undefined ? { meta } : {}),
  };

  const line = JSON.stringify(entry);
  if (level === 'error' || level === 'warn') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

export function createLogger(module: string): {
  debug: (msg: string, meta?: Record<string, unknown>) => void;
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
} {
  return {
    debug: (msg, meta) => emit('debug', module, msg, meta),
    info: (msg, meta) => emit('info', module, msg, meta),
    warn: (msg, meta) => emit('warn', module, msg, meta),
    error: (msg, meta) => emit('error', module, msg, meta),
  };
}
