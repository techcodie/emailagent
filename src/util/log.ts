/**
 * JSON-lines logger. It writes to stderr only, because stdout carries the MCP
 * protocol when this runs as an MCP server. Fields whose names look secret are redacted.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

const SECRET_KEY = /secret|password|passwd|token|api[-_]?key|authorization|smtp[-_]?url|cookie/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[…]';
  if (value instanceof Error) {
    return process.env.DEBUG ? { name: value.name, message: value.message, stack: value.stack } : value.message;
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function write(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (level === 'debug' && !process.env.DEBUG) return;
  if (process.env.OUTREACH_SILENT === '1' && level !== 'error') return;
  const extra = fields ? (redact(fields) as Record<string, unknown>) : {};
  process.stderr.write(`${JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra })}\n`);
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>): void => write('debug', msg, fields),
  info: (msg: string, fields?: Record<string, unknown>): void => write('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>): void => write('warn', msg, fields),
  error: (msg: string, fields?: Record<string, unknown>): void => write('error', msg, fields),
};
