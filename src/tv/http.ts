import { TvError } from './errors.js';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const TV_ORIGIN = 'https://www.tradingview.com';

export interface Credentials {
  sessionid: string;
  sessionidSign?: string;
}

export type QueryValue = string | number | boolean | null | undefined | Array<string | number>;

export interface RequestInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, QueryValue>;
  /** JSON body. */
  json?: unknown;
  /** application/x-www-form-urlencoded body. */
  form?: Record<string, string | number | boolean | null | undefined>;
  /** multipart/form-data body. */
  multipart?: Record<string, string | number | boolean | Blob | null | undefined>;
  /** Raw body. */
  body?: string;
  headers?: Record<string, string>;
  /** Send the account cookies. */
  credentials?: Credentials | null;
  redirect?: 'follow' | 'manual';
  timeoutMs?: number;
  /** Do not throw on 4xx (the caller inspects the status). 5xx always throws. */
  allowErrorStatus?: boolean;
}

export interface Response<T = any> {
  status: number;
  url: string;
  headers: Headers;
  text: string;
  data: T;
}

export type FetchLike = (input: string, init?: globalThis.RequestInit) => Promise<globalThis.Response>;

function buildUrl(url: string, query?: Record<string, QueryValue>): URL {
  const target = new URL(url);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) target.searchParams.append(key, String(item));
    } else {
      target.searchParams.set(key, String(value));
    }
  }
  return target;
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function getSetCookies(headers: Headers): string[] {
  const withGetter = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetter.getSetCookie === 'function') return withGetter.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

export function cookieFromSetCookie(headers: Headers, name: string): string | undefined {
  for (const line of getSetCookies(headers)) {
    const match = new RegExp(`(?:^|[;\\s])${name}=([^;]*)`).exec(line);
    if (match) return match[1];
  }
  return undefined;
}

/** Hosts whose Django views check a CSRF token on writes. */
const CSRF_HOSTS = /(^|\.)tradingview\.com$/i;

/**
 * Thin HTTP client for TradingView endpoints: cookies, CSRF, browser-like
 * headers, timeouts and consistent errors.
 */
export class HttpClient {
  #csrfToken: string | undefined;
  #csrfPromise: Promise<string | undefined> | undefined;

  constructor(
    private readonly fetchImpl: FetchLike = globalThis.fetch.bind(globalThis),
    private readonly defaultTimeoutMs = 20_000,
  ) {}

  /** Fetches (once) a csrftoken cookie, needed for some www.tradingview.com POSTs. */
  async csrfToken(): Promise<string | undefined> {
    if (this.#csrfToken) return this.#csrfToken;
    this.#csrfPromise ??= (async () => {
      try {
        const response = await this.fetchImpl(`${TV_ORIGIN}/accounts/signin/`, {
          method: 'GET',
          headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
          redirect: 'manual',
          signal: AbortSignal.timeout(this.defaultTimeoutMs),
        });
        await response.text().catch(() => '');
        this.#csrfToken = cookieFromSetCookie(response.headers, 'csrftoken');
      } catch {
        this.#csrfToken = undefined;
      }
      return this.#csrfToken;
    })().finally(() => {
      this.#csrfPromise = undefined;
    });
    return this.#csrfPromise;
  }

  async request<T = any>(url: string, init: RequestInit = {}): Promise<Response<T>> {
    const target = buildUrl(url, init.query);
    let body: globalThis.RequestInit['body'];
    const headers: Record<string, string> = {
      'user-agent': USER_AGENT,
      accept: 'application/json, text/plain, */*',
      'accept-language': 'en-US,en;q=0.9',
      origin: TV_ORIGIN,
      referer: `${TV_ORIGIN}/`,
    };

    if (init.json !== undefined) {
      body = JSON.stringify(init.json);
      headers['content-type'] = 'application/json';
    } else if (init.form) {
      const form = new URLSearchParams();
      for (const [key, value] of Object.entries(init.form)) {
        if (value !== undefined && value !== null) form.set(key, String(value));
      }
      body = form.toString();
      headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    } else if (init.multipart) {
      const form = new FormData();
      for (const [key, value] of Object.entries(init.multipart)) {
        if (value === undefined || value === null) continue;
        if (value instanceof Blob) form.append(key, value, key === 'content' ? 'blob' : key);
        else form.append(key, String(value));
      }
      body = form;
    } else if (init.body !== undefined) {
      body = init.body;
    }

    const method = init.method ?? (body === undefined ? 'GET' : 'POST');
    const cookies: string[] = [];
    if (init.credentials?.sessionid) {
      cookies.push(`sessionid=${init.credentials.sessionid}`);
      if (init.credentials.sessionidSign) cookies.push(`sessionid_sign=${init.credentials.sessionidSign}`);
    }
    if (method !== 'GET' && CSRF_HOSTS.test(target.hostname) && target.hostname.startsWith('www.')) {
      const csrf = await this.csrfToken();
      if (csrf) {
        cookies.push(`csrftoken=${csrf}`);
        headers['x-csrftoken'] = csrf;
      }
      headers['x-requested-with'] = 'XMLHttpRequest';
    }
    if (cookies.length) headers.cookie = cookies.join('; ');
    Object.assign(headers, init.headers);

    const timeoutMs = init.timeoutMs ?? this.defaultTimeoutMs;
    let response: globalThis.Response;
    let text: string;
    try {
      response = await this.fetchImpl(target.toString(), {
        method,
        headers,
        body,
        redirect: init.redirect ?? 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new TvError('TIMEOUT', `${target.host} did not answer within ${timeoutMs} ms`);
      }
      throw new TvError('HTTP_ERROR', `Request to ${target.host} failed: ${(error as Error)?.message ?? error}`, {
        cause: error,
      });
    }

    const data = parseJson(text) as T;
    if (response.status >= 500) {
      throw new TvError('UPSTREAM_ERROR', `${target.host}${target.pathname} answered HTTP ${response.status}`, {
        status: response.status,
        details: text.slice(0, 500),
      });
    }
    if (response.status >= 400 && !init.allowErrorStatus) {
      const detail = describeBody(data, text);
      const code = response.status === 401 || response.status === 403
        ? 'AUTH_ERROR'
        : response.status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR';
      throw new TvError(code, `${target.host}${target.pathname} answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`, {
        status: response.status,
        details: data ?? text.slice(0, 500),
      });
    }
    return { status: response.status, url: target.toString(), headers: response.headers, text, data };
  }
}

/** Extracts a short human readable error from a TradingView error body. */
export function describeBody(data: unknown, text = ''): string {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of ['detail', 'error', 'errmsg', 'message', 'reason', 'code']) {
      const value = record[key];
      if (typeof value === 'string' && value) return value.slice(0, 300);
      if (value && typeof value === 'object') return JSON.stringify(value).slice(0, 300);
    }
    return JSON.stringify(data).slice(0, 300);
  }
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}
