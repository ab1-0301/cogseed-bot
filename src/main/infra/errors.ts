export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function toErrorEnvelope(err: unknown) {
  const error = err instanceof AppError
    ? err
    : new AppError('E_INTERNAL', err instanceof Error ? err.message : 'Unexpected failure');
  const { code, message, retryable, details } = error;
  return { ok: false as const, error: { code, message, retryable, ...(details && { details }) } };
}

export function hasErrno(err: unknown, code: string): boolean {
  return err instanceof Error && 'code' in err && err.code === code;
}
