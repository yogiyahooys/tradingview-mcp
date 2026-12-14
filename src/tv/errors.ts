export type TvErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_ERROR'
  | 'HTTP_ERROR'
  | 'NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'READ_ONLY';

/** An error with a code and a message written for the person (or model) reading it. */
export class TvError extends Error {
  readonly code: TvErrorCode;
  readonly status?: number;
  readonly details?: unknown;

  constructor(code: TvErrorCode, message: string, options: { status?: number; details?: unknown; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'TvError';
    this.code = code;
    this.status = options.status;
    this.details = options.details;
  }
}

export const AUTH_HELP =
  'This tool needs a signed-in TradingView account. Set the TV_SESSIONID and TV_SESSIONID_SIGN '
  + 'environment variables on the server (values of the "sessionid" and "sessionid_sign" cookies of '
  + 'tradingview.com), or call tv_set_session / tv_login first. See README > "Connect your TradingView account".';

/** Turns any thrown value into a readable one-line message. */
export function describeError(error: unknown): string {
  if (error instanceof TvError) {
    const status = error.status ? ` (HTTP ${error.status})` : '';
    return `${error.code}${status}: ${error.message}`;
  }
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return `${String((error as { code: unknown }).code)}: ${String((error as { message: unknown }).message)}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
