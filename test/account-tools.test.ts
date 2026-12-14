import { describe, expect, it } from 'vitest';
import { describeSymbols } from '../src/tools/watchlists.js';
import { describeLayoutContent } from '../src/tools/charts.js';
import { mindAst } from '../src/tools/community.js';
import { newsFilters } from '../src/tools/news.js';
import { call, callError, connectClient, formEntries, testContext } from './helpers.js';

const WATCHLISTS = [
  { id: 11, type: 'custom', name: 'Tech', active: true, symbols: ['###Mega', 'NASDAQ:AAPL', 'NASDAQ:MSFT'], shared: false },
  { id: 12, type: 'custom', name: 'Crypto', active: false, symbols: ['BINANCE:BTCUSDT'], shared: false },
];

describe('watchlists', () => {
  it('groups sections', () => {
    expect(describeSymbols(['###A', 'X:1', '###⁤B', 'X:2'])).toEqual([
      { name: 'A', collapsed: false, symbols: ['X:1'] },
      { name: 'B', collapsed: true, symbols: ['X:2'] },
    ]);
  });

  it('adds only new symbols to a watchlist found by name', async () => {
    const { ctx, calls } = testContext([
      ['GET', '/api/v1/symbols_list/custom/11/', { json: { ...WATCHLISTS[0], symbols: [...WATCHLISTS[0].symbols, 'NYSE:IBM'] } }],
      ['GET', '/api/v1/symbols_list/custom/', { json: WATCHLISTS }],
      ['POST', '/api/v1/symbols_list/custom/11/append/', { json: [] }],
    ]);
    const client = await connectClient(ctx);
    const result = await call(client, 'tv_watchlist_add_symbols', { watchlist: 'tech', symbols: ['nasdaq:aapl', 'NYSE:IBM'] });
    const append = calls.find((c) => c.url.pathname.endsWith('/append/'))!;
    expect(append.json).toEqual(['NYSE:IBM']);
    expect(append.headers.cookie).toContain('sessionid=sid');
    expect(result).toMatchObject({ added: ['NYSE:IBM'], skipped: 1 });
  });

  it('refuses unqualified tickers with a hint', async () => {
    const { ctx } = testContext([['GET', '/api/v1/symbols_list/custom/', { json: WATCHLISTS }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_watchlist_add_symbols', { watchlist: 11, symbols: ['AAPL'] })).toContain('tv_search_symbols');
  });

  it('flags symbols with exactly one color', async () => {
    const { ctx, calls } = testContext([
      ['POST', '/colored/bulk_remove/', { json: [] }],
      ['POST', '/colored/red/append/', { json: [] }],
    ]);
    const client = await connectClient(ctx);
    await call(client, 'tv_watchlist_flag', { symbols: ['NASDAQ:AAPL'], color: 'red' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url.pathname)).toEqual([
      '/api/v1/symbols_list/colored/bulk_remove/',
      '/api/v1/symbols_list/colored/red/append/',
    ]);
  });

  it('sorts within sections and writes the full list back', async () => {
    const { ctx, calls } = testContext([
      ['GET', '/api/v1/symbols_list/custom/', { json: [{ ...WATCHLISTS[0], symbols: ['NYSE:Z', 'NASDAQ:A', '###S', 'NYSE:Y', 'NYSE:B'] }] }],
      ['POST', '/replace/', { json: [] }],
    ]);
    const client = await connectClient(ctx);
    await call(client, 'tv_watchlist_sort', { watchlist: 11 });
    const replace = calls.find((c) => c.url.pathname.endsWith('/replace/'))!;
    expect(replace.url.searchParams.get('unsafe')).toBe('true');
    expect(replace.json).toEqual(['NASDAQ:A', 'NYSE:Z', '###S', 'NYSE:B', 'NYSE:Y']);
  });
});

describe('alerts', () => {
  it('creates a price alert with the website payload', async () => {
    const { ctx, calls } = testContext([
      ['POST', 'pricealerts.tradingview.com/create_alert', { json: { s: 'ok', r: { alert_id: 7, symbol: 'NASDAQ:AAPL', active: true } } }],
    ]);
    const client = await connectClient(ctx);
    const result = await call(client, 'tv_alert_create_price', {
      symbol: 'NASDAQ:AAPL', condition: 'crossing_up', value: 200, trigger: 'once_per_bar_close', email: true, message: 'AAPL > 200',
    });
    expect(result).toMatchObject({ id: 7, active: true });
    const req = calls.find((c) => c.url.pathname === '/create_alert')!;
    expect(req.url.searchParams.get('log_username')).toBe('alice');
    expect(req.json.payload).toMatchObject({
      symbol: 'NASDAQ:AAPL',
      message: 'AAPL > 200',
      email: true,
      auto_deactivate: false,
      conditions: [{ type: 'cross_up', frequency: 'on_bar_close', series: [{ type: 'barset' }, { type: 'value', value: 200 }] }],
    });
  });

  it('builds channel conditions with upper then lower bound', async () => {
    const { ctx, calls } = testContext([['POST', '/create_alert', { json: { s: 'ok', r: { alert_id: 1 } } }]]);
    const client = await connectClient(ctx);
    await call(client, 'tv_alert_create_price', { symbol: 'X:Y', condition: 'entering_channel', value: 10, upperValue: 20 });
    const series = calls.find((c) => c.url.pathname === '/create_alert')!.json.payload.conditions[0].series;
    expect(series).toEqual([{ type: 'barset' }, { type: 'value', value: 20 }, { type: 'value', value: 10 }]);
  });

  it('surfaces plan limits clearly', async () => {
    const { ctx } = testContext([['POST', '/create_alert', { json: { s: 'error', err: { code: 'active_alerts_count_exceeded' } } }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_alert_create_price', { symbol: 'X:Y', condition: 'greater_than', value: 1 })).toContain('limit of active alerts');
  });

  it('edits the level of an existing alert', async () => {
    const existing = { alert_id: 5, symbol: 'X:Y', resolution: '1', message: 'm', auto_deactivate: true, conditions: [{ type: 'cross', frequency: 'on_first_fire', series: [{ type: 'barset' }, { type: 'value', value: 1 }] }] };
    const { ctx, calls } = testContext([
      ['POST', '/get_alerts', { json: { s: 'ok', r: [existing] } }],
      ['POST', '/modify_restart_alert', { json: { s: 'ok', r: { ...existing, alert_id: 5 } } }],
    ]);
    const client = await connectClient(ctx);
    await call(client, 'tv_alert_modify', { alertId: 5, value: 3, message: 'new' });
    const payload = calls.find((c) => c.url.pathname === '/modify_restart_alert')!.json.payload;
    expect(payload).toMatchObject({ alert_id: 5, message: 'new' });
    expect(payload.conditions[0].series[1]).toEqual({ type: 'value', value: 3 });
  });

  it('lists alerts with a GET and filters them', async () => {
    const { ctx, calls } = testContext([
      ['GET', 'pricealerts.tradingview.com/list_alerts', { json: { s: 'ok', r: [{ alert_id: 1, symbol: 'NASDAQ:AAPL', active: true }, { alert_id: 2, symbol: 'X:Y', active: false }] } }],
    ]);
    const client = await connectClient(ctx);
    expect(await call(client, 'tv_alert_list', { status: 'active' })).toEqual([expect.objectContaining({ id: 1 })]);
    expect(calls.find((c) => c.url.pathname === '/list_alerts')!.url.searchParams.get('user_id')).toBe('42');
  });
});

describe('paper trading', () => {
  const ACCOUNTS = [{ accountId: 900, name: 'Paper', balance: 101000, initialBalance: 100000, currency: 'USD', default: true }];

  it('places a bracket order with a JSON body sent as form data, like the website', async () => {
    const { ctx, calls } = testContext([
      ['POST', 'papertrading.tradingview.com/trading/accounts', { json: ACCOUNTS }],
      ['POST', 'papertrading.tradingview.com/trading/place/900', { json: { id: 31, symbol: 'NASDAQ:AAPL', side: 'buy', type: 'limit', qty: 10, price: 150, status: 'working' } }],
    ]);
    const client = await connectClient(ctx);
    const result = await call(client, 'tv_paper_place_order', {
      symbol: 'NASDAQ:AAPL', side: 'buy', qty: 10, type: 'limit', price: 150, stopLossPercent: 10, takeProfitPercent: 20, duration: 'DAY',
    });
    const place = calls.find((c) => c.url.pathname === '/trading/place/900')!;
    expect(place.headers['content-type']).toMatch(/x-www-form-urlencoded/);
    expect(place.json).toMatchObject({ symbol: 'NASDAQ:AAPL', side: 'buy', type: 'limit', qty: 10, price: 150, sl: 135, tp: 180 });
    expect(place.json.expiration).toBeGreaterThan(Date.now() / 1000);
    expect(result.order).toMatchObject({ id: 31, status: 'working' });
  });

  it('closes a whole position by looking up its size', async () => {
    const { ctx, calls } = testContext([
      ['POST', '/trading/accounts', { json: ACCOUNTS }],
      ['POST', '/trading/account/900', { json: { positions: [{ symbol: 'NASDAQ:AAPL', side: 'buy', qty: 25, avg_price: 100 }], orders: [] } }],
      ['POST', '/trading/close_position/900', { json: { id: 2 } }],
    ]);
    const client = await connectClient(ctx);
    await call(client, 'tv_paper_position', { symbol: 'NASDAQ:AAPL', action: 'close' });
    expect(calls.find((c) => c.url.pathname.startsWith('/trading/close_position'))!.json).toEqual({ symbol: 'NASDAQ:AAPL', qty: 25 });
  });

  it('turns the edge auth error into guidance', async () => {
    const { ctx } = testContext([['POST', '/trading/accounts', { status: 401, json: { err_code: 'missed_x_userid_header', error: 'Missed X-UserId Header' } }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_paper_accounts')).toContain('TV_SESSIONID');
  });

  it('requires confirm to reset an account', async () => {
    const { ctx } = testContext([['POST', '/trading/accounts', { json: ACCOUNTS }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_paper_account_manage', { action: 'reset' })).toContain('confirm');
  });
});

describe('portfolios', () => {
  it('adds trades and cash with millisecond times and auto price', async () => {
    const { ctx, calls } = testContext([
      ['GET', /portfolios\/\?short=true/, { json: [{ portfolio_id: 77, title: 'Main' }] }],
      ['POST', '/portfolios/77/transactions/trade/', { json: { status: 'ok' } }],
      ['POST', '/portfolios/77/transactions/cash/', { json: { status: 'ok' } }],
    ]);
    const client = await connectClient(ctx);
    const result = await call(client, 'tv_portfolio_add_transaction', {
      portfolio: 'main',
      trades: [{ side: 'buy', symbol: 'NASDAQ:AAPL', qty: 3, time: '2026-01-02T15:00:00Z' }],
      cash: [{ type: 'deposit', amount: 1000, time: '2026-01-01' }],
    });
    expect(result.added).toEqual({ trade: 1, cash: 1 });
    const trade = calls.find((c) => c.url.pathname.endsWith('/trade/'))!;
    expect(trade.url.searchParams.get('action')).toBe('add');
    expect(trade.json).toEqual([{ is_buy: true, symbol: 'NASDAQ:AAPL', time: Date.parse('2026-01-02T15:00:00Z'), qty: 3, price: null, commission: 0, comment: '', auto_detect_price: true }]);
  });

  it('reports service error codes', async () => {
    const { ctx } = testContext([['POST', /portfolios\/$/, { json: { status: 'error', err: { code: 'portfolios_limit_exceeded' } } }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_portfolio_manage', { action: 'create', title: 'X' })).toContain('portfolio limit');
  });
});

describe('chart layouts', () => {
  const CONTENT = {
    layout: 's',
    charts: [{ panes: [{ sources: [
      { type: 'MainSeries', id: 'm', state: { symbol: 'NASDAQ:AAPL', interval: '1D', style: 1 } },
      { type: 'Study', id: 's1', metaInfo: { description: 'Relative Strength Index', scriptIdPart: '' , id: 'RSI@tv-basicstudies' }, state: { inputs: { length: 14 } } },
      { type: 'LineToolHorzLine', id: 'd1', points: [{ price: 150 }], state: { text: 'support' } },
    ] }] }],
  };

  it('summarizes what a layout contains', () => {
    const summary = describeLayoutContent(CONTENT);
    expect(summary.charts[0]).toMatchObject({ symbol: 'NASDAQ:AAPL', interval: '1D' });
    expect(summary.charts[0].panes[0].indicators[0]).toMatchObject({ name: 'Relative Strength Index', inputs: { length: 14 } });
    expect(summary.charts[0].panes[0].drawings[0]).toMatchObject({ type: 'LineToolHorzLine', text: 'support' });
  });

  it('switches the symbol of a saved layout and re-saves it as multipart', async () => {
    const { ctx, calls } = testContext([
      ['GET', '/chart/AbCd1234/json/', { json: { uid: 'AbCd1234', name: 'My layout', description: '', content: JSON.stringify(CONTENT) } }],
      ['GET', 'symbol-search.tradingview.com', { json: { symbols: [{ symbol: 'MSFT', type: 'stock', exchange: 'NASDAQ', source_id: 'NASDAQ' }] } }],
      ['POST', '/api/v1/charts/save/', { json: { id: 1, image_url: 'AbCd1234', last_modified: 'now' } }],
    ]);
    const client = await connectClient(ctx);
    const result = await call(client, 'tv_chart_save_layout', { layout: 'https://www.tradingview.com/chart/AbCd1234/', symbol: 'NASDAQ:MSFT', interval: '60' });
    expect(result).toMatchObject({ saved: true, created: false, id: 'AbCd1234', symbol: 'NASDAQ:MSFT', interval: '60' });
    const form = formEntries(calls.find((c) => c.url.pathname === '/api/v1/charts/save/')!.body);
    expect(form).toMatchObject({ image_url: 'AbCd1234', name: 'My layout', symbol: 'NASDAQ:MSFT', resolution: '60', short_name: 'MSFT', symbol_type: 'stock' });
    const saved = JSON.parse(form.content);
    expect(saved.charts[0].panes[0].sources[0].state).toMatchObject({ symbol: 'NASDAQ:MSFT', interval: '60' });
  });

  it('deletes drawings by writing null sources with the chart token', async () => {
    const { ctx, calls } = testContext([
      ['GET', '/chart-token/', { json: { token: 'jwt1' } }],
      ['PUT', 'charts-storage.tradingview.com/charts-storage/layout/AbCd1234/sources', { json: { success: true, payload: { serverUpdateTime: 1 } } }],
    ]);
    const client = await connectClient(ctx);
    await call(client, 'tv_chart_delete_drawings', { layout: 'AbCd1234', drawingIds: ['d1'], confirm: true });
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.url.searchParams.get('jwt')).toBe('jwt1');
    expect(put.url.searchParams.get('chart_id')).toBe('_shared');
    expect(put.json.sources).toEqual({ d1: null });
    expect(calls.find((c) => c.url.pathname === '/chart-token/')!.url.searchParams.get('user_id')).toBe('42');
  });
});

describe('community & news helpers', () => {
  it('builds Minds text with symbol tags', () => {
    expect(mindAst('Long $AAPL here\n\nand NASDAQ:MSFT', ['NASDAQ:AAPL'])).toEqual({
      type: 'root',
      children: [
        { type: 'p', children: ['Long ', { type: 'symbol', params: { text: 'AAPL', symbol: 'NASDAQ:AAPL' } }, ' here'] },
        { type: 'p', children: ['and ', { type: 'symbol', params: { text: 'MSFT', symbol: 'NASDAQ:MSFT' } }] },
      ],
    });
  });

  it('builds news filters the way the site does', () => {
    expect(newsFilters({ symbol: ['NASDAQ:MSFT', 'NASDAQ:AAPL'], lang: ['en'], market: [] })).toEqual(['lang:en', 'symbol:NASDAQ:AAPL,NASDAQ:MSFT']);
  });

  it('follows a user with PUT', async () => {
    const { ctx, calls } = testContext([['PUT', '/api/v1/users/someone/follow/', { json: { followers: 10 } }]]);
    const client = await connectClient(ctx);
    expect(await call(client, 'tv_user_follow', { username: 'someone', action: 'follow' })).toEqual({ username: 'someone', following: true, followers: 10 });
    expect(calls.find((c) => c.method === 'PUT')!.headers.origin).toBe('https://www.tradingview.com');
  });

  it('turns login_required into reconnect guidance', async () => {
    const { ctx } = testContext([['GET', '/api/v1/user/privacy/ignore_list/', { status: 403, json: { detail: 'Login required.', code: 'login_required' } }]]);
    const client = await connectClient(ctx);
    expect(await callError(client, 'tv_ignore_list')).toMatch(/AUTH_ERROR.*tv_login/);
  });
});

describe('account tools', () => {
  it('reports the connected account', async () => {
    const { ctx } = testContext([]);
    const client = await connectClient(ctx);
    expect(await call(client, 'tv_session_status')).toMatchObject({ signedIn: true, username: 'alice', plan: 'Premium', source: 'environment' });
  });

  it('validates cookies before keeping them', async () => {
    const { ctx } = testContext([], { signedIn: false });
    const client = await connectClient(ctx);
    expect(await call(client, 'tv_set_session', { sessionid: 'abcdefghijkl', sessionidSign: 'v2:sign' })).toMatchObject({ connected: true, username: 'alice' });
    expect(await ctx.session.source()).toBe('runtime');
  });
});
