import type { Config } from '../config.js';
import type { KeyValueStore } from '../store.js';
import { AUTH_HELP, TvError } from './errors.js';
import { cookieFromSetCookie, type Credentials, HttpClient, TV_ORIGIN, USER_AGENT } from './http.js';

const STORE_KEY = 'tradingview:session';
const USER_TTL_MS = 20 * 60 * 1000;

export interface TvUser {
  id: number;
  username: string;
  /** Websocket auth token (short-lived). */
  authToken: string;
  /** Plan id, e.g. "" (Basic), "pro", "pro_premium". */
  plan: string;
  isPro: boolean;
  email?: string;
  firstName?: string;
  lastName?: string;
  dateJoined?: string;
  reputation?: number;
  followers?: number;
  following?: number;
  notificationCount?: unknown;
  privateChannel?: string;
}

interface StoredSession extends Credentials {
  savedAt: string;
  source: 'tv_set_session' | 'tv_login';
  username?: string;
}

function match(page: string, pattern: RegExp): string | undefined {
  return pattern.exec(page)?.[1];
}

/** Parses the account JSON TradingView embeds in its HTML pages. */
export function parseUserFromPage(page: string): TvUser | null {
  const authToken = match(page, /"auth_token":"(.*?)"/);
  const username = match(page, /"username":"(.*?)"/);
  const id = Number(match(page, /"id":([0-9]{1,12}),/));
  if (!authToken || !username || !Number.isFinite(id)) return null;
  const plan = match(page, /"pro_plan":"(.*?)"/) ?? '';
  return {
    id,
    username,
    authToken,
    plan,
    isPro: /"is_pro":true/.test(page),
    email: match(page, /"email":"(.*?)"/),
    firstName: match(page, /"first_name":"(.*?)"/),
    lastName: match(page, /"last_name":"(.*?)"/),
    dateJoined: match(page, /"date_joined":"(.*?)"/),
    reputation: Number(match(page, /"reputation":([0-9.]+)/) ?? 0),
    followers: Number(match(page, /"followers":([0-9]+)/) ?? 0),
    following: Number(match(page, /"following":([0-9]+)/) ?? 0),
    privateChannel: match(page, /"private_channel":"(.*?)"/),
  };
}

/**
 * Resolves the TradingView account used by the tools.
 *
 * Order: a session saved at runtime (tv_set_session / tv_login, kept in the
 * store) → TV_SESSIONID / TV_SESSIONID_SIGN env vars → automatic sign-in with
 * TV_USERNAME / TV_PASSWORD → signed out.
 */
export class SessionManager {
  #user: { value: TvUser; credentialsKey: string; expires: number } | undefined;
  #autoLoginTried = false;

  constructor(
    private readonly config: Config,
    private readonly store: KeyValueStore,
    private readonly http: HttpClient,
  ) {}

  async credentials(): Promise<Credentials | null> {
    try {
      const raw = await this.store.get(STORE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as StoredSession;
        if (saved.sessionid) return { sessionid: saved.sessionid, sessionidSign: saved.sessionidSign };
      }
    } catch {
      // A broken store must not prevent the env session from working.
    }
    if (this.config.sessionId) {
      return { sessionid: this.config.sessionId, sessionidSign: this.config.sessionSign };
    }
    if (this.config.username && this.config.password && !this.#autoLoginTried) {
      this.#autoLoginTried = true;
      try {
        const result = await this.login(this.config.username, this.config.password);
        return result.credentials;
      } catch {
        return null;
      }
    }
    return null;
  }

  async source(): Promise<'runtime' | 'environment' | 'none'> {
    const raw = await this.store.get(STORE_KEY).catch(() => null);
    if (raw) return 'runtime';
    if (this.config.sessionId) return 'environment';
    return 'none';
  }

  async requireCredentials(): Promise<Credentials> {
    const credentials = await this.credentials();
    if (!credentials) throw new TvError('AUTH_REQUIRED', AUTH_HELP);
    return credentials;
  }

  /** The signed-in account (cached), or null when signed out. */
  async user(options: { refresh?: boolean } = {}): Promise<TvUser | null> {
    const credentials = await this.credentials();
    if (!credentials) return null;
    const key = `${credentials.sessionid}|${credentials.sessionidSign ?? ''}`;
    if (!options.refresh && this.#user && this.#user.credentialsKey === key && this.#user.expires > Date.now()) {
      return this.#user.value;
    }
    const response = await this.http.request<string>(`${TV_ORIGIN}/chart/`, {
      credentials,
      headers: { accept: 'text/html' },
      allowErrorStatus: true,
    });
    const user = parseUserFromPage(response.text);
    if (!user) {
      this.#user = undefined;
      throw new TvError(
        'AUTH_ERROR',
        'TradingView did not accept the session cookies (expired or wrong sessionid / sessionid_sign). '
        + 'Sign in again on tradingview.com and update them, or call tv_login.',
      );
    }
    this.#user = { value: user, credentialsKey: key, expires: Date.now() + USER_TTL_MS };
    return user;
  }

  async requireUser(): Promise<TvUser> {
    await this.requireCredentials();
    const user = await this.user();
    if (!user) throw new TvError('AUTH_REQUIRED', AUTH_HELP);
    return user;
  }

  /** Saves session cookies at runtime (persisted when a KV store is configured). */
  async setSession(credentials: Credentials, source: StoredSession['source'] = 'tv_set_session', username?: string) {
    const stored: StoredSession = { ...credentials, savedAt: new Date().toISOString(), source, username };
    await this.store.set(STORE_KEY, JSON.stringify(stored));
    this.#user = undefined;
  }

  async clearSession() {
    await this.store.delete(STORE_KEY);
    this.#user = undefined;
  }

  /** Signs in with username/email + password. Fails on captcha or 2FA challenges. */
  async login(username: string, password: string, remember = true) {
    const response = await this.http.request(`${TV_ORIGIN}/accounts/signin/`, {
      method: 'POST',
      form: { username, password, remember: remember ? 'on' : undefined },
      headers: { referer: `${TV_ORIGIN}/`, 'user-agent': USER_AGENT, 'x-language': 'en' },
      allowErrorStatus: true,
    });
    const data = response.data as Record<string, any> | undefined;
    if (!data || typeof data !== 'object') {
      throw new TvError('AUTH_ERROR', `Unexpected sign-in response (HTTP ${response.status})`);
    }
    if (data.error || data.code) {
      const reason = String(data.error || data.code);
      const hint = /captcha|robot/i.test(reason)
        ? ' TradingView asked for a captcha: sign in once in a browser, then copy the sessionid and sessionid_sign cookies into tv_set_session.'
        : /2fa|two.?factor|totp/i.test(JSON.stringify(data))
          ? ' The account uses two-factor authentication: use tv_set_session with cookies from a browser instead.'
          : '';
      throw new TvError('AUTH_ERROR', `Sign-in refused: ${reason}.${hint}`, { details: data });
    }
    const sessionid = cookieFromSetCookie(response.headers, 'sessionid');
    const sessionidSign = cookieFromSetCookie(response.headers, 'sessionid_sign');
    if (!sessionid) throw new TvError('AUTH_ERROR', 'Sign-in succeeded but no session cookie was returned.', { details: data });
    const credentials: Credentials = { sessionid, sessionidSign };
    await this.setSession(credentials, 'tv_login', data.user?.username ?? username);
    return { credentials, user: data.user as Record<string, unknown> | undefined };
  }

  get storeKind() {
    return this.store.kind;
  }
}
