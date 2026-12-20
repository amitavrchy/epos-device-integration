export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  ts: string;
  level: LogLevel;
  scope: string;
  msg: string;
  [key: string]: unknown;
}

/** Minimal structured JSON logger (one JSON object per line on stdout/stderr). */
export class Logger {
  constructor(
    private readonly scope: string,
    private readonly minLevel: LogLevel = (process.env.LOG_LEVEL as LogLevel) || 'info',
    private readonly sink: (line: string, level: LogLevel) => void = defaultSink,
  ) {}

  child(scope: string): Logger {
    return new Logger(this.scope + ':' + scope, this.minLevel, this.sink);
  }

  debug(msg: string, fields: Record<string, unknown> = {}): void { this.write('debug', msg, fields); }
  info(msg: string, fields: Record<string, unknown> = {}): void { this.write('info', msg, fields); }
  warn(msg: string, fields: Record<string, unknown> = {}): void { this.write('warn', msg, fields); }
  error(msg: string, fields: Record<string, unknown> = {}): void { this.write('error', msg, fields); }

  private write(level: LogLevel, msg: string, fields: Record<string, unknown>): void {
    if (LEVELS[level] < (LEVELS[this.minLevel] ?? 20)) return;
    const rec: LogRecord = { ts: new Date().toISOString(), level, scope: this.scope, msg, ...fields };
    this.sink(JSON.stringify(rec), level);
  }
}

function defaultSink(line: string, level: LogLevel): void {
  if (process.env.LOG_SILENT === '1') return;
  if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

export const rootLogger = new Logger('device-bridge');
