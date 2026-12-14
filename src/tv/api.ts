import type { ToolContext } from '../tools/types.js';
import { AUTH_HELP, TvError } from './errors.js';
import { describeBody, type RequestInit, type Response, TV_ORIGIN } from './http.js';

export interface ApiInit extends Omit<RequestInit, 'credentials'> {
  /** `required` throws when signed out, `optional` sends cookies when available, `none` never sends them. */
  auth?: 'required' | 'optional' | 'none';
}

const LOGIN_CODES = new Set(['login_required', 'not_authenticated', 'authentication_failed', 'unauthorized']);

/** Hints for error codes TradingView's www API returns as `{code, detail}`. */
const CODE_HINTS: Record<string, string> = {
  saved_chart_limit_reached: 'Your plan\'s limit of saved chart layouts is reached: delete a layout or upgrade.',
  saved_chart_over_limit: 'This layout is over your plan\'s layout limit and is read-only.',
  count_limit: 'Your plan\'s limit is reached for this kind of item.',
  max_followings_exceed: 'You follow the maximum number of users allowed.',
  feature_disabled: 'TradingView has this feature disabled for your account or plan.',
  too_large: 'The content is too large for TradingView to store.',
  rc_v2_required: 'TradingView asked for a CAPTCHA, which only a browser can solve. Do this action on tradingview.com.',
  rc_fail: 'TradingView\'s CAPTCHA check failed, which only a browser can pass. Do this action on tradingview.com.',
};

/**
 * Calls a www.tradingview.com endpoint with the account cookies and
 * turns TradingView's `{code, detail}` errors into readable TvErrors.
 */
export async function tvApi<T = any>(ctx: ToolContext, path: string, init: ApiInit = {}): Promise<Response<T>> {
  const auth = init.auth ?? 'required';
  const credentials = auth === 'required'
    ? await ctx.session.requireCredentials()
    : auth === 'optional' ? await ctx.session.credentials() : null;
  const url = path.startsWith('http') ? path : `${TV_ORIGIN}${path}`;
  const response = await ctx.http.request<T>(url, { ...init, credentials, allowErrorStatus: true });
  if (response.status >= 400) throw apiError(response, auth);
  const body = response.data as any;
  if (body && typeof body === 'object' && !Array.isArray(body) && typeof body.error === 'string' && body.error) {
    throw new TvError('HTTP_ERROR', `${body.errorTitle ? `${body.errorTitle}: ` : ''}${body.error}`, { details: body });
  }
  return response;
}

/** Shorthand returning only the parsed body (or the text when it is not JSON). */
export async function tvJson<T = any>(ctx: ToolContext, path: string, init: ApiInit = {}): Promise<T> {
  const response = await tvApi<T>(ctx, path, init);
  return (response.data ?? (response.text ? (response.text as unknown as T) : (null as T)));
}

function apiError(response: Response, auth: ApiInit['auth']): TvError {
  const body = response.data as any;
  const code: string | undefined = body && typeof body === 'object' ? body.code ?? body.__code__ : undefined;
  const detail = describeBody(body, response.text);
  const path = new URL(response.url).pathname;
  if ((code && LOGIN_CODES.has(code)) || (response.status === 401) || (response.status === 403 && /csrf/i.test(response.text))) {
    const signedOut = auth !== 'required';
    return new TvError(
      signedOut ? 'AUTH_REQUIRED' : 'AUTH_ERROR',
      signedOut ? AUTH_HELP : `TradingView rejected the saved session (${detail}). Refresh TV_SESSIONID / TV_SESSIONID_SIGN or call tv_login.`,
      { status: response.status, details: body },
    );
  }
  if (code && CODE_HINTS[code]) {
    return new TvError('HTTP_ERROR', `${code}: ${CODE_HINTS[code]}`, { status: response.status, details: body });
  }
  if (body && typeof body === 'object' && (body.rc_v2_required || body.rc_fail)) {
    return new TvError('HTTP_ERROR', CODE_HINTS.rc_v2_required, { status: response.status, details: body });
  }
  const errorCode = response.status === 404 ? 'NOT_FOUND' : response.status === 400 || response.status === 422 ? 'INVALID_ARGUMENT' : response.status === 403 ? 'AUTH_ERROR' : 'HTTP_ERROR';
  return new TvError(errorCode, `${path} answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`, {
    status: response.status,
    details: body ?? response.text.slice(0, 500),
  });
}

/** The chart uid from a layout URL, a "/chart/<uid>/" path or the bare uid. */
export function layoutUid(value: string): string {
  const match = /\/chart\/(?:[^/]+\/)?([A-Za-z0-9]{8})(?:[-/]|$)/.exec(value);
  if (match) return match[1];
  const bare = value.trim();
  if (!/^[A-Za-z0-9]{6,12}$/.test(bare)) {
    throw new TvError('INVALID_ARGUMENT', `"${value}" is not a chart layout id or URL (expected e.g. "AbCd1234" or https://www.tradingview.com/chart/AbCd1234/).`);
  }
  return bare;
}

/** The publication uuid from an idea/script URL ("…/chart/AAPL/nHyBLRUD-title/", "…/script/AbCd1234-name/") or the bare uuid. */
export function publicationUid(value: string): string {
  const match = /\/(?:chart\/[^/]+|script|i)\/([A-Za-z0-9]{8})(?:[-/]|$)/.exec(value);
  if (match) return match[1];
  const bare = value.trim();
  if (!/^[A-Za-z0-9]{8}$/.test(bare)) {
    throw new TvError('INVALID_ARGUMENT', `"${value}" is not an idea/script id or URL (expected the 8-character id, e.g. "nHyBLRUD").`);
  }
  return bare;
}

/** Flattens TradingView's rich-text AST (news stories, idea descriptions, minds) into plain text. */
export function astToText(node: unknown): string {
  const SKIP = new Set(['image', 'news-image', 'twitter', 'chart', 'disclaimer', 'story-ref', 'story-refs', 'idea_link']);
  const BLOCK = new Set(['p', 'pre', 'quote', 'list', 'table', 'h1', 'h2', 'h3', 'h4', 'paragraph']);
  const walk = (n: any): string => {
    if (n === null || n === undefined) return '';
    if (typeof n === 'string') return n;
    if (Array.isArray(n)) return n.map(walk).join('');
    if (typeof n !== 'object') return String(n);
    if (SKIP.has(n.type)) return '';
    if (n.type === 'symbol') return n.params?.text ?? n.params?.symbol ?? '';
    if (n.type === 'url' || n.type === 'link') return n.params?.linkText ?? n.params?.url ?? walk(n.children);
    if (n.type === 'br') return '\n';
    const inner = walk(n.children ?? []);
    if (n.type === '*' || n.type === 'li') return `- ${inner.trim()}\n`;
    if (n.type === 'tr') return `${inner}\n`;
    if (n.type === 'td' || n.type === 'th') return `${inner} | `;
    return BLOCK.has(n.type) ? `${inner.trim()}\n\n` : inner;
  };
  return walk(node).replace(/\n{3,}/g, '\n\n').trim();
}
