type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /secret|token|password|api[_-]?key|private[_-]?key|authorization|cookie|credential|session/i;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 500) return `${value.slice(0, 500)}...[truncated]`;
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

function writeLog(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  const configured = (process.env.LOG_LEVEL ?? 'info').toLowerCase() as LogLevel;
  const minRank = LEVEL_RANK[configured] ?? LEVEL_RANK.info;
  if (LEVEL_RANK[level] < minRank) return;

  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(meta ? { meta: sanitizeValue(meta) } : {}),
  });

  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    // Use console.warn/error allowed by eslint or stdout directly for info/debug
    process.stdout.write(`${payload}\n`);
  }
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>) => writeLog('debug', message, meta),
  info: (message: string, meta?: Record<string, unknown>) => writeLog('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => writeLog('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => writeLog('error', message, meta),
};
