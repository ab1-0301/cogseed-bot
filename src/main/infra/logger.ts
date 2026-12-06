import log from 'electron-log/node';

const secretField = /(?:authorization|cookie|password|passwd|secret|api[-_]?key|access[-_]?key|token|credential|private[-_]?key)/i;
const mask = '[redacted]';

function redactText(text: string): string {
  return text
    .replace(/ORKLSEC[12]:[^\s"'<>]+/gi, mask)
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, '$1 [redacted]')
    .replace(/\b(?:sk-|AIza|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]+/g, mask)
    .replace(/([?&][^#\s"'&=]+=)[^&#\s"']*/g, '$1[redacted]')
    .replace(/((?:api[-_]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1[redacted]');
}

export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value instanceof Error) return { name: value.name, message: redactText(value.message) };
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [redactText(key), secretField.test(key) ? mask : redact(field)]));
  }
  return value;
}

export function createLogger(scope: string) {
  const logger = log.scope(scope);
  function write(level: 'info' | 'warn' | 'error' | 'debug', message: string, fields?: Record<string, unknown>) {
    logger[level]({ message: redactText(message), ...(fields && { fields: redact(fields) }) });
  }
  return {
    info: write.bind(null, 'info'), warn: write.bind(null, 'warn'),
    error: write.bind(null, 'error'), debug: write.bind(null, 'debug'),
  };
}
