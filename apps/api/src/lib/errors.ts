/**
 * A refusal the caller can act on, with a message that is safe to show. Anything
 * else that is thrown is a server fault: its message may carry query text and file
 * paths, so it belongs in the log and not in a response.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export function getPrismaErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const candidate = error as { code?: unknown };
  return typeof candidate.code === 'string' ? candidate.code : null;
}
