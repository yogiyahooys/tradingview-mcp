import { describe, expect, it } from 'vitest';
import { toTextResult } from '../src/format.js';
import { MemoryStore, RedisRestStore } from '../src/store.js';
import { astToText, layoutUid, publicationUid } from '../src/tv/api.js';
import { describeError, TvError } from '../src/tv/errors.js';
import { cookieFromSetCookie, describeBody, HttpClient } from '../src/tv/http.js';
import { parseUserFromPage, SessionManager } from '../src/tv/session.js';
import { mockFetch, SIGNED_IN_PAGE, testConfig } from './helpers.js';

describe('HttpClient', () => {
  it('sends browser headers, cookies, origin and JSON bodies', async () => {
    const { fetch, calls } = mockFetch([['POST', 'example.tradingview.com', { json: { ok: true } }]]);
    const http = new HttpClient(fetch);
    const res = await http.request('https://example.tradingview.com/x', { json: { a: 1 }, credentials: { sessionid: 's', sessionidSign: 'g' }, query: { q: 'v', list: ['a', 'b'] } });
    expect(res.data).toEqual({ ok: true });
    const [c] = calls;
    expect(c.method).toBe('POST');
    expect(c.url.searchParams.getAll('list')).toEqual(['a', 'b']);
    expect(c.headers.cookie).toBe('sessionid=s; sessionid_sign=g');
    expect(c.headers.origin).toBe('https://www.tradingview.com');
    expect(c.headers['content-type']).toBe('application/json');
    expect(c.json).toEqual({ a: 1 });
  });

  it('adds CSRF cookie and header on www writes', async () => {
    const { fetch, calls } = mockFetch([
      ['GET', '/accounts/signin/', { headers: { 'set-cookie': 'csrftoken=abc; Path=/' } }],
      ['POST', '/api/x', { json: {} }],
    ]);
    await new HttpClient(fetch).request('https://www.tradingview.com/api/x', { form: { a: 'b' } });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.headers['x-csrftoken']).toBe('abc');
    expect(post.headers['x-requested-with']).toBe('XMLHttpRequest');
    expect(post.body).toBe('a=b');
  });

  it('maps HTTP errors to coded TvErrors', async () => {
    const { fetch } = mockFetch([
      ['GET', '/403', { status: 403, json: { detail: 'Login required.', code: 'login_required' } }],
      ['GET', '/404', { status: 404, text: '<html>nope</html>' }],
      ['GET', '/502', { status: 502, text: 'bad gateway' }],
    ]);
    const http = new HttpClient(fetch);
    await expect(http.request('https://a.tradingview.com/403')).rejects.toMatchObject({ code: 'AUTH_ERROR', status: 403 });
    await expect(http.request('https://a.tradingview.com/404')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(http.request('https://a.tradingview.com/502')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    const ok = await http.request('https://a.tradingview.com/403', { allowErrorStatus: true });
    expect(ok.status).toBe(403);
  });

  it('reports timeouts', async () => {
    const http = new HttpClient(async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' })));
    }), 20);
    await expect(http.request('https://a.tradingview.com/slow')).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('helpers parse cookies and error bodies', () => {
    const headers = new Headers();
    headers.append('set-cookie', 'sessionid=abc; Path=/; HttpOnly');
    headers.append('set-cookie', 'sessionid_sign=v2:xyz; Path=/');
    expect(cookieFromSetCookie(headers, 'sessionid')).toBe('abc');
    expect(cookieFromSetCookie(headers, 'sessionid_sign')).toBe('v2:xyz');
    expect(describeBody({ detail: 'Nope' })).toBe('Nope');
    expect(describeBody(undefined, '<p>Server   error</p>')).toBe('Server error');
  });
});

describe('SessionManager', () => {
  it('parses the signed-in user from a TradingView page', () => {
    const user = parseUserFromPage(SIGNED_IN_PAGE)!;
    expect(user).toMatchObject({ id: 42, username: 'alice', authToken: 'tok123', plan: 'pro_premium', isPro: true });
    expect(parseUserFromPage('<html>signed out</html>')).toBeNull();
  });

  it('prefers a runtime session over the environment, and falls back after logout', async () => {
    const { fetch } = mockFetch([['GET', '/chart/', { text: SIGNED_IN_PAGE }]]);
    const session = new SessionManager(testConfig({ sessionId: 'env', sessionSign: 'envsig' }), new MemoryStore(), new HttpClient(fetch));
    expect(await session.credentials()).toEqual({ sessionid: 'env', sessionidSign: 'envsig' });
    expect(await session.source()).toBe('environment');
    await session.setSession({ sessionid: 'run', sessionidSign: 'runsig' });
    expect((await session.credentials())?.sessionid).toBe('run');
    expect(await session.source()).toBe('runtime');
    expect((await session.user())?.username).toBe('alice');
    await session.clearSession();
    expect((await session.credentials())?.sessionid).toBe('env');
  });

  it('rejects cookies TradingView does not accept', async () => {
    const { fetch } = mockFetch([['GET', '/chart/', { text: '<html>anonymous</html>' }]]);
    const session = new SessionManager(testConfig({ sessionId: 'bad' }), new MemoryStore(), new HttpClient(fetch));
    await expect(session.user()).rejects.toMatchObject({ code: 'AUTH_ERROR' });
  });

  it('signs in with a password and stores the returned cookies', async () => {
    const { fetch, calls } = mockFetch([
      ['GET', '/accounts/signin/', { headers: { 'set-cookie': 'csrftoken=c' } }],
      ['POST', '/accounts/signin/', {
        json: { user: { username: 'alice' } },
        headers: { 'set-cookie': 'sessionid=new1; Path=/, sessionid_sign=v2:new2; Path=/' },
      }],
    ]);
    const store = new MemoryStore();
    const session = new SessionManager(testConfig(), store, new HttpClient(fetch));
    await session.login('alice', 'pw');
    expect(await session.credentials()).toEqual({ sessionid: 'new1', sessionidSign: 'v2:new2' });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(new URLSearchParams(post.body as string).get('username')).toBe('alice');
  });

  it('explains captcha refusals', async () => {
    const { fetch } = mockFetch([
      ['GET', '/accounts/signin/', {}],
      ['POST', '/accounts/signin/', { json: { error: 'Please confirm that you are not a robot by clicking the captcha box.', code: 'recaptcha_required' } }],
    ]);
    const session = new SessionManager(testConfig(), new MemoryStore(), new HttpClient(fetch));
    await expect(session.login('a', 'b')).rejects.toThrow(/tv_set_session/);
  });
});

describe('stores', () => {
  it('memory store round-trips', async () => {
    const store = new MemoryStore();
    await store.set('k', 'v');
    expect(await store.get('k')).toBe('v');
    await store.delete('k');
    expect(await store.get('k')).toBeNull();
  });

  it('redis REST store sends commands with the token', async () => {
    const sent: unknown[] = [];
    const store = new RedisRestStore('https://kv.example.com', 'tkn', (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer tkn');
      return new Response(JSON.stringify({ result: 'v' }));
    }) as typeof fetch);
    await store.set('k', 'v');
    expect(await store.get('k')).toBe('v');
    expect(sent).toEqual([['SET', 'k', 'v'], ['GET', 'k']]);
  });
});

describe('formatting and parsing helpers', () => {
  it('truncates huge outputs with a hint', () => {
    const result = toTextResult('x'.repeat(500), 100);
    const text = (result.content[0] as { text: string }).text;
    expect(text.length).toBeLessThan(400);
    expect(text).toContain('output truncated');
  });

  it('drops undefined fields', () => {
    const text = (toTextResult({ a: 1, b: undefined }, 1000).content[0] as { text: string }).text;
    expect(JSON.parse(text)).toEqual({ a: 1 });
  });

  it('extracts layout and publication ids from URLs', () => {
    expect(layoutUid('https://www.tradingview.com/chart/AbCd1234/')).toBe('AbCd1234');
    expect(layoutUid('AbCd1234')).toBe('AbCd1234');
    expect(() => layoutUid('not a layout!')).toThrow(TvError);
    expect(publicationUid('https://www.tradingview.com/chart/AAPL/nHyBLRUD-Apple-s-Green/')).toBe('nHyBLRUD');
    expect(publicationUid('https://www.tradingview.com/script/nqQ1DT5a-Squeeze-Momentum/')).toBe('nqQ1DT5a');
    expect(publicationUid('uRY6MfgT')).toBe('uRY6MfgT');
  });

  it('flattens rich text', () => {
    const ast = {
      type: 'root',
      children: [
        { type: 'p', children: ['Buy ', { type: 'symbol', params: { text: 'AAPL', symbol: 'NASDAQ:AAPL' } }, ' now'] },
        { type: 'list', children: [{ type: '*', children: ['one'] }, { type: '*', children: ['two'] }] },
        { type: 'image', children: ['skip me'] },
        { type: 'p', children: [{ type: 'url', params: { url: 'https://x', linkText: 'link' } }] },
      ],
    };
    expect(astToText(ast)).toBe('Buy AAPL now\n\n- one\n- two\n\nlink');
  });

  it('describes errors in one line', () => {
    expect(describeError(new TvError('NOT_FOUND', 'gone', { status: 404 }))).toBe('NOT_FOUND (HTTP 404): gone');
    expect(describeError(new Error('boom'))).toBe('boom');
  });
});

describe('loadConfig', () => {
  it('reads a Worker env object, trimming values and ignoring blanks and placeholders', async () => {
    const { loadConfig } = await import('../src/config.js');
    const config = loadConfig({ MCP_SECRET: ' s ', TV_SESSIONID: 'none', TV_SESSIONID_SIGN: '-', MCP_READ_ONLY: 'TRUE', TV_HTTP_TIMEOUT_MS: 'abc', TV_WS_SERVER: 'prodata', SESSIONS: {} });
    expect(config).toMatchObject({ mcpSecret: 's', sessionId: undefined, sessionSign: undefined, readOnly: true, httpTimeoutMs: 20_000, wsServer: 'prodata' });
    expect(loadConfig({ TV_SESSIONID: 'abc', TRADINGVIEW_SESSIONID_SIGN: 'def', MCP_READ_ONLY: 'false' })).toMatchObject({ sessionId: 'abc', sessionSign: 'def', readOnly: false });
  });
});
