import { z } from 'zod';
import { isoFromUnix, round } from '../format.js';
import { AUTH_HELP, TvError } from '../tv/errors.js';
import { scan } from '../tv/scanner.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const PAPER_HOSTS = { pro: 'https://papertrading.tradingview.com', free: 'https://papertrading-free.tradingview.com' };
const CLIENT_REQUEST_ID = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 9);

const PAPER_ERRORS: Record<string, string> = {
  missed_x_userid_header: AUTH_HELP,
  insufficient_funds: 'Not enough buying power in the paper account.',
  out_of_session: 'The market for this symbol is closed (orders outside the session are rejected).',
  account_not_found: 'No paper account with that id (see tv_paper_accounts).',
};

/** Calls the paper-trading REST API the way the site does: JSON body with a form content type. */
export async function paperFetch<T = any>(
  ctx: ToolContext,
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; query?: Record<string, string | number | undefined>; segment?: 'pro' | 'free' } = {},
): Promise<T> {
  const credentials = await ctx.session.requireCredentials();
  const method = options.method ?? 'POST';
  const response = await ctx.http.request<T>(`${PAPER_HOSTS[options.segment ?? 'pro']}/${path}`, {
    method,
    query: options.query,
    body: options.body === undefined ? (method === 'GET' ? undefined : '') : JSON.stringify(options.body),
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    credentials,
    allowErrorStatus: true,
  });
  const data: any = response.data;
  if (response.status >= 400 || (data && typeof data === 'object' && data.err_code)) {
    const code = data?.err_code ?? `HTTP ${response.status}`;
    throw new TvError(
      code === 'missed_x_userid_header' || response.status === 401 ? 'AUTH_ERROR' : response.status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR',
      `${code}: ${PAPER_ERRORS[code] ?? data?.error ?? response.text.slice(0, 200)}`,
      { status: response.status, details: data },
    );
  }
  return data;
}

function summarizeAccount(a: any) {
  return {
    accountId: a.accountId ?? a.id,
    name: a.name,
    default: a.default,
    balance: round(a.balance, 2),
    initialBalance: a.initialBalance,
    currency: a.currency,
    profit: a.initialBalance !== undefined ? round(a.balance - a.initialBalance, 2) : undefined,
    marginCallEnabled: a.marginCallEnabled,
    commissions: a.commissions,
    marginRates: a.marginRates,
    competitionId: a.competitionId ?? undefined,
    segment: a.segment,
  };
}

function summarizeOrder(o: any) {
  return {
    id: o.id,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    status: o.status,
    qty: Math.abs(o.qty),
    price: o.price,
    filledPrice: o['execution-price'],
    stopLoss: o.sl,
    takeProfit: o.tp,
    levels: o.levels,
    bracketOf: o.parent ?? undefined,
    bracketType: o.label ?? undefined,
    created: isoFromUnix(o['creation-date']),
    closed: isoFromUnix(o['close-date']),
    expires: isoFromUnix(o.exp),
    leverage: o.leverage,
    rejectReason: o.misc?.reject_reason,
    cancelReason: o.misc?.cancel_reason,
    commission: o.misc?.commission,
  };
}

function summarizePosition(p: any) {
  return {
    symbol: p.symbol,
    side: p.side,
    qty: Math.abs(p.qty),
    avgPrice: p.avg_price ?? p.avgPrice,
    stopLoss: p.sl,
    takeProfit: p.tp,
    levels: p.levels,
    leverage: p.leverage,
    usedMargin: p.usedMargin,
    pointValue: p.pointvalue,
  };
}

async function listAccounts(ctx: ToolContext): Promise<any[]> {
  const data: any = await paperFetch(ctx, 'trading/accounts');
  return Array.isArray(data) ? data : data?.accounts ?? data?.result ?? [];
}

/** The account id to use: the one given, else the default (or only) paper account. */
async function accountId(ctx: ToolContext, value?: number): Promise<number> {
  if (value !== undefined) return value;
  const accounts = (await listAccounts(ctx)).filter((a) => !a.hidden);
  const chosen = accounts.find((a) => a.default) ?? accounts[0];
  if (!chosen) throw new TvError('NOT_FOUND', 'You have no paper trading account yet: create one with tv_paper_account_manage (action "create").');
  return chosen.accountId ?? chosen.id;
}

const accountInput = z.number().int().optional().describe('Paper account id (tv_paper_accounts). Default: your default paper account.');

async function priceOf(ctx: ToolContext, symbol: string): Promise<number | undefined> {
  try {
    const result = await scan(ctx.http, { market: 'global', columns: ['close'], tickers: [symbol], range: [0, 1] });
    return result.rows[0]?.close as number | undefined;
  } catch {
    return undefined;
  }
}

export const paperAccounts = defineTool({
  name: 'tv_paper_accounts',
  title: 'Paper trading accounts',
  description: 'Your Paper Trading accounts: id, name, balance, starting balance, profit, currency, commission and margin settings.',
  category: 'paper-trading',
  access: 'read',
  auth: 'required',
  input: {},
  async run(_args, ctx) {
    return (await listAccounts(ctx)).filter((a) => !a.hidden).map(summarizeAccount);
  },
});

export const paperAccountState = defineTool({
  name: 'tv_paper_account',
  title: 'Paper account: positions & orders',
  description:
    'The Account Manager of a paper account: balance, open positions (with live price and unrealized P&L), and working orders. '
    + 'Set includeHistory for filled/cancelled orders too.',
  category: 'paper-trading',
  access: 'read',
  auth: 'required',
  input: { accountId: accountInput, includeHistory: z.boolean().default(false), livePrices: z.boolean().default(true) },
  async run(args, ctx) {
    const id = await accountId(ctx, args.accountId);
    const [accounts, data] = await Promise.all([listAccounts(ctx), paperFetch<any>(ctx, `trading/account/${id}`, { body: {} })]);
    const account = accounts.find((a) => (a.accountId ?? a.id) === id);
    const positions: any[] = (data?.positions ?? []).map(summarizePosition);
    let unrealized = 0;
    if (args.livePrices && positions.length) {
        const quotes = await scan(ctx.http, { market: 'global', columns: ['close'], tickers: positions.map((p: any) => p.symbol), range: [0, positions.length] }).catch(() => null);
      const prices = new Map((quotes?.rows ?? []).map((r: any) => [r.symbol, r.close]));
      for (const p of positions) {
        const last = prices.get(p.symbol) as number | undefined;
        if (last === undefined || p.avgPrice === undefined) continue;
        const sign = p.side === 'sell' || p.side === 'short' ? -1 : 1;
        p.lastPrice = last;
        p.unrealizedPL = round((last - p.avgPrice) * p.qty * sign * (p.pointValue ?? 1), 2);
        unrealized += p.unrealizedPL;
      }
    }
    const orders = (data?.orders ?? []).map(summarizeOrder);
    const working = orders.filter((o: any) => ['working', 'inactive', 'pending', 'modifying'].includes(o.status));
    return {
      account: account ? summarizeAccount(account) : { accountId: id },
      equity: account ? round(account.balance + unrealized, 2) : undefined,
      unrealizedPL: round(unrealized, 2),
      positions,
      workingOrders: working,
      orderHistory: args.includeHistory ? orders.filter((o: any) => !working.includes(o)) : undefined,
    };
  },
});

export const paperPlaceOrder = defineTool({
  name: 'tv_paper_place_order',
  title: 'Place a paper order',
  description:
    'Places an order in a Paper Trading account, like the order ticket: market, limit or stop; buy or sell; optional stop-loss / take-profit '
    + '(as prices, or as distances in percent from the entry), time in force (GTC, day, week, month, or until a date), extended hours.',
  category: 'paper-trading',
  access: 'write',
  auth: 'required',
  input: {
    accountId: accountInput,
    symbol: schemas.symbol,
    side: z.enum(['buy', 'sell']),
    qty: z.number().positive().max(1e15).describe('Quantity (shares, contracts, coins, units).'),
    type: z.enum(['market', 'limit', 'stop']).default('market'),
    price: z.number().positive().optional().describe('Limit price (limit) or stop trigger price (stop).'),
    stopLoss: z.number().positive().optional().describe('Stop-loss price.'),
    takeProfit: z.number().positive().optional().describe('Take-profit price.'),
    stopLossPercent: z.number().positive().optional().describe('Stop-loss as % away from the entry price (instead of stopLoss).'),
    takeProfitPercent: z.number().positive().optional().describe('Take-profit as % away from the entry price.'),
    duration: z.enum(['GTC', 'DAY', 'WEEK', 'MONTH', 'GTD']).default('GTC'),
    expiresAt: z.string().optional().describe('Expiration date/time (ISO) when duration is GTD.'),
    extendedHours: z.boolean().optional().describe('Allow filling outside regular trading hours.'),
  },
  async run(args, ctx) {
    const id = await accountId(ctx, args.accountId);
    if (args.type !== 'market' && args.price === undefined) throw new TvError('INVALID_ARGUMENT', `price is required for a ${args.type} order`);
    const body: Record<string, unknown> = { symbol: args.symbol, side: args.side, type: args.type, qty: args.qty };
    if (args.type !== 'market') body.price = args.price;
    let sl = args.stopLoss;
    let tp = args.takeProfit;
    if (args.stopLossPercent !== undefined || args.takeProfitPercent !== undefined) {
      const entry = args.price ?? (await priceOf(ctx, args.symbol));
      if (entry === undefined) throw new TvError('INVALID_ARGUMENT', 'Could not get the current price to compute percent brackets; pass stopLoss / takeProfit prices.');
      const dir = args.side === 'buy' ? 1 : -1;
      if (args.stopLossPercent !== undefined) sl = round(entry * (1 - (dir * args.stopLossPercent) / 100), 6) as number;
      if (args.takeProfitPercent !== undefined) tp = round(entry * (1 + (dir * args.takeProfitPercent) / 100), 6) as number;
    }
    if (sl !== undefined) body.sl = sl;
    if (tp !== undefined) body.tp = tp;
    if (args.extendedHours !== undefined) {
      body.outside_rth = args.extendedHours;
      body.outside_rth_tp = args.extendedHours;
    }
    if (args.duration !== 'GTC') {
      const expiry = new Date();
      if (args.duration === 'GTD') {
        if (!args.expiresAt) throw new TvError('INVALID_ARGUMENT', 'expiresAt is required for GTD');
        expiry.setTime(new Date(args.expiresAt).getTime());
      } else if (args.duration === 'DAY') expiry.setDate(expiry.getDate() + 1);
      else if (args.duration === 'WEEK') expiry.setDate(expiry.getDate() + 7);
      else expiry.setMonth(expiry.getMonth() + 1);
      if (Number.isNaN(expiry.getTime())) throw new TvError('INVALID_ARGUMENT', `Invalid expiresAt "${args.expiresAt}"`);
      body.expiration = Math.floor(expiry.getTime() / 1000);
    }
    const order = await paperFetch(ctx, `trading/place/${id}`, { body });
    return { placed: true, accountId: id, order: summarizeOrder(order ?? {}) };
  },
});

export const paperModifyOrder = defineTool({
  name: 'tv_paper_modify_order',
  title: 'Modify a paper order',
  description: 'Changes a working paper order: price, quantity, stop-loss or take-profit.',
  category: 'paper-trading',
  access: 'write',
  auth: 'required',
  input: {
    accountId: accountInput,
    orderId: z.number().int(),
    qty: z.number().positive().optional(),
    price: z.number().positive().optional(),
    stopLoss: z.number().positive().nullable().optional().describe('New stop-loss, or null to remove it.'),
    takeProfit: z.number().positive().nullable().optional().describe('New take-profit, or null to remove it.'),
  },
  async run(args, ctx) {
    const id = await accountId(ctx, args.accountId);
    const data = await paperFetch<any>(ctx, `trading/account/${id}`, { body: {} });
    const order = (data?.orders ?? []).find((o: any) => o.id === args.orderId);
    if (!order) throw new TvError('NOT_FOUND', `No working order ${args.orderId} in account ${id}`);
    const body: Record<string, unknown> = {
      id: order.id,
      symbol: order.symbol,
      side: order.side,
      type: order.type,
      qty: args.qty ?? Math.abs(order.qty),
    };
    if (order.type !== 'market') body.price = args.price ?? order.price;
    const sl = args.stopLoss === undefined ? order.sl : args.stopLoss;
    const tp = args.takeProfit === undefined ? order.tp : args.takeProfit;
    if (sl !== null && sl !== undefined) body.sl = sl;
    if (tp !== null && tp !== undefined) body.tp = tp;
    if (order.exp) body.expiration = order.exp;
    await paperFetch(ctx, `trading/modify/${id}`, { body });
    return { modified: true, accountId: id, orderId: order.id, order: body };
  },
});

export const paperCancelOrder = defineTool({
  name: 'tv_paper_cancel_order',
  title: 'Cancel paper orders',
  description: 'Cancels one working paper order, or all working orders (optionally only for one symbol).',
  category: 'paper-trading',
  access: 'write',
  auth: 'required',
  input: {
    accountId: accountInput,
    orderId: z.number().int().optional().describe('Order to cancel. Omit with all: true to cancel every working order.'),
    all: z.boolean().default(false),
    symbol: z.string().optional().describe('With all: only orders on this symbol.'),
  },
  async run({ accountId: acc, orderId, all, symbol }, ctx) {
    const id = await accountId(ctx, acc);
    let ids: number[] = [];
    if (orderId !== undefined) ids = [orderId];
    else if (all) {
      const data = await paperFetch<any>(ctx, `trading/account/${id}`, { body: {} });
      ids = (data?.orders ?? [])
        .filter((o: any) => ['working', 'inactive', 'pending'].includes(o.status) && !o.parent)
        .filter((o: any) => !symbol || o.symbol === symbol)
        .map((o: any) => o.id);
    } else throw new TvError('INVALID_ARGUMENT', 'Pass orderId, or all: true');
    for (const orderIdToCancel of ids) await paperFetch(ctx, `trading/cancel/${id}`, { body: { id: orderIdToCancel } });
    return { accountId: id, cancelled: ids };
  },
});

export const paperPosition = defineTool({
  name: 'tv_paper_position',
  title: 'Close / reverse / protect a paper position',
  description: 'Closes a paper position (fully or partially), reverses it, or sets/changes its stop-loss and take-profit brackets.',
  category: 'paper-trading',
  access: 'write',
  auth: 'required',
  input: {
    accountId: accountInput,
    symbol: schemas.symbol,
    action: z.enum(['close', 'reverse', 'set_brackets', 'close_all']).default('close'),
    qty: z.number().positive().optional().describe('Quantity to close (partial close). Default: the whole position.'),
    stopLoss: z.number().positive().nullable().optional(),
    takeProfit: z.number().positive().nullable().optional(),
  },
  async run({ accountId: acc, symbol, action, qty, stopLoss, takeProfit }, ctx) {
    const id = await accountId(ctx, acc);
    if (action === 'close_all') {
      const data = await paperFetch<any>(ctx, `trading/account/${id}`, { body: {} });
      const closed: string[] = [];
      for (const p of data?.positions ?? []) {
        await paperFetch(ctx, `trading/close_position/${id}`, { body: { symbol: p.symbol, qty: Math.abs(p.qty) } });
        closed.push(p.symbol);
      }
      return { accountId: id, closed };
    }
    if (action === 'reverse') return { accountId: id, reversed: symbol, order: summarizeOrder((await paperFetch(ctx, `trading/reverse/${id}`, { body: { symbol } })) ?? {}) };
    if (action === 'set_brackets') {
      const body: Record<string, unknown> = { symbol };
      if (stopLoss !== undefined) body.sl = stopLoss ?? undefined;
      if (takeProfit !== undefined) body.tp = takeProfit ?? undefined;
      await paperFetch(ctx, `trading/modify_position/${id}`, { body });
      return { accountId: id, symbol, stopLoss: stopLoss ?? null, takeProfit: takeProfit ?? null };
    }
    let amount = qty;
    if (amount === undefined) {
      const data = await paperFetch<any>(ctx, `trading/account/${id}`, { body: {} });
      const position = (data?.positions ?? []).find((p: any) => p.symbol === symbol);
      if (!position) throw new TvError('NOT_FOUND', `No open position on ${symbol} in account ${id}`);
      amount = Math.abs(position.qty);
    }
    const order = await paperFetch(ctx, `trading/close_position/${id}`, { body: { symbol, qty: amount } });
    return { accountId: id, closed: symbol, qty: amount, order: summarizeOrder(order ?? {}) };
  },
});

export const paperHistory = defineTool({
  name: 'tv_paper_history',
  title: 'Paper trading history',
  description: 'History of a paper account: filled trades (executions), order history, balance history (realized P&L per close), or the trading journal log.',
  category: 'paper-trading',
  access: 'read',
  auth: 'required',
  input: {
    accountId: accountInput,
    kind: z.enum(['trades', 'orders', 'balance', 'journal']).default('trades'),
    symbol: z.string().optional().describe('Orders only: filter by symbol.'),
    limit: schemas.limit(100, 1000),
  },
  async run({ accountId: acc, kind, symbol, limit }, ctx) {
    const id = await accountId(ctx, acc);
    if (kind === 'trades') {
      const data = await paperFetch<any>(ctx, `trading/get_trades/${id}`, { body: { limit: 1000 } });
      const items: any[] = Array.isArray(data) ? data : data?.trades ?? data?.executions ?? [];
      return items.slice(0, limit).map((t) => ({
        id: t.id,
        time: typeof t.time === 'number' ? new Date(t.time > 1e12 ? t.time : t.time * 1000).toISOString() : t.time,
        symbol: t.symbol,
        side: t.side,
        qty: Math.abs(t.qty),
        price: t.price,
        commission: t.commission,
        orderId: t.order,
      }));
    }
    if (kind === 'orders') {
      const data = await paperFetch<any>(ctx, `trading/orders_history/${id}`, { body: { symbol, 'max-count': limit } });
      return (Array.isArray(data) ? data : data?.orders ?? []).map(summarizeOrder);
    }
    const path = kind === 'balance' ? 'get_account_history' : 'get_journal';
    const data = await paperFetch<any>(ctx, `trading/${path}/${id}`, { body: { records_count: limit } });
    const rows: any[] = Array.isArray(data) ? data : data?.records ?? data?.history ?? [];
    return rows.slice(0, limit).map((r) => kind === 'balance'
      ? { time: isoFromUnix(r.time), before: r.before, after: r.after, change: round(r.after - r.before, 2), comment: r.comment }
      : { time: isoFromUnix(r.time), message: r.msg });
  },
});

export const paperAccountManage = defineTool({
  name: 'tv_paper_account_manage',
  title: 'Create / reset / configure / delete a paper account',
  description:
    'Creates a paper trading account (starting balance, currency, commissions, margin), resets one (deletes its history and sets a new balance), '
    + 'changes its settings (name, commissions, margin call), or deletes it. Reset and delete need confirm: true.',
  category: 'paper-trading',
  access: 'destructive',
  auth: 'required',
  input: {
    action: z.enum(['create', 'reset', 'settings', 'delete']),
    accountId: accountInput,
    name: z.string().max(64).optional(),
    balance: z.number().min(0.01).max(1e9).optional().describe('Starting balance (create/reset). Default 100000.'),
    currency: z.string().length(3).optional().describe('Account currency (create/reset), e.g. "USD". Default USD.'),
    commissionPercent: z.number().min(0).optional().describe('Commission % for stocks/crypto/forex ("others").'),
    commissionPerContract: z.number().min(0).optional().describe('Commission per futures/options contract.'),
    marginCallEnabled: z.boolean().optional(),
    marginRates: z.record(z.enum(['stocks', 'futures', 'forex', 'crypto', 'others']), z.number()).optional().describe('Margin fraction per asset class (leverage = 1/rate), e.g. {"stocks": 0.5}.'),
    confirm: z.boolean().default(false),
  },
  async run(args, ctx) {
    const commissions: Record<string, unknown> = {};
    if (args.commissionPercent !== undefined) commissions.others = args.commissionPercent > 0 ? { type: 'percent', value: args.commissionPercent } : { type: 'disabled' };
    if (args.commissionPerContract !== undefined) {
      const value = args.commissionPerContract > 0 ? { type: 'contract', value: args.commissionPerContract } : { type: 'disabled' };
      commissions.futures = value;
      commissions.options = value;
    }
    if (args.action === 'create') {
      const body: Record<string, unknown> = {
        name: args.name ?? 'Paper Trading',
        balance: args.balance ?? 100000,
        currency: (args.currency ?? 'USD').toUpperCase(),
        commissions: Object.keys(commissions).length ? commissions : { futures: { type: 'contract', value: 1 }, options: { type: 'contract', value: 1 }, others: { type: 'percent', value: 0.01 } },
        marginCallEnabled: args.marginCallEnabled ?? true,
        clientRequestId: CLIENT_REQUEST_ID,
      };
      if (args.marginRates) body.marginRates = args.marginRates;
      const created = await paperFetch(ctx, 'trading/account', { body });
      return { created: true, account: summarizeAccount(created ?? {}) };
    }
    const id = await accountId(ctx, args.accountId);
    if ((args.action === 'reset' || args.action === 'delete') && !args.confirm) {
      throw new TvError('INVALID_ARGUMENT', `Set confirm: true to ${args.action} paper account ${id}: it erases its positions and history (ask the user first).`);
    }
    if (args.action === 'delete') {
      await paperFetch(ctx, `trading/delete_account/${id}`, { body: { clientRequestId: CLIENT_REQUEST_ID } });
      return { deleted: id };
    }
    if (args.action === 'reset') {
      const current = (await listAccounts(ctx)).find((a) => (a.accountId ?? a.id) === id);
      await paperFetch(ctx, `trading/reset_account/${id}`, {
        body: {
          balance: args.balance ?? current?.initialBalance ?? 100000,
          currency: (args.currency ?? current?.currency ?? 'USD').toUpperCase(),
          marginRates: args.marginRates,
          marginCallEnabled: args.marginCallEnabled,
          clientRequestId: CLIENT_REQUEST_ID,
        },
      });
      return { reset: id, balance: args.balance ?? current?.initialBalance ?? 100000 };
    }
    const current = (await listAccounts(ctx)).find((a) => (a.accountId ?? a.id) === id);
    const body: Record<string, unknown> = {
      commissions: Object.keys(commissions).length ? { ...(current?.commissions ?? {}), ...commissions } : current?.commissions,
      marginRates: args.marginRates ?? {},
      marginCallEnabled: args.marginCallEnabled ?? current?.marginCallEnabled,
      clientRequestId: CLIENT_REQUEST_ID,
    };
    if (args.name && !current?.default) body.name = args.name;
    await paperFetch(ctx, `trading/account/${id}`, { method: 'PUT', body });
    return { updated: id, settings: body };
  },
});

export const paperMarginInfo = defineTool({
  name: 'tv_paper_margin_info',
  title: 'Paper margin & currencies',
  description: 'Margin rate options per asset class (leverage choices), the margin for a specific symbol, and currencies a paper account can use.',
  category: 'paper-trading',
  access: 'read',
  auth: 'required',
  input: { accountId: accountInput, symbol: z.string().optional() },
  async run({ accountId: acc, symbol }, ctx) {
    const id = acc ?? (await accountId(ctx).catch(() => undefined));
    const [options, rates, symbolRate] = await Promise.all([
      paperFetch(ctx, 'trading/margin/list', { method: 'GET', query: { accountId: id } }),
      paperFetch<any[]>(ctx, 'trading/request_currency_rates', { body: undefined }).catch(() => []),
      symbol && id !== undefined ? paperFetch(ctx, 'trading/margin/rate', { method: 'GET', query: { accountId: id, symbol } }).catch((e) => ({ error: String(e.message) })) : undefined,
    ]);
    return {
      marginOptions: options,
      symbolMargin: symbolRate,
      accountCurrencies: (rates ?? []).filter((r: any) => r.canBeAccountCurrency).map((r: any) => r.currency),
    };
  },
});

export const paperTools = [
  paperAccounts,
  paperAccountState,
  paperPlaceOrder,
  paperModifyOrder,
  paperCancelOrder,
  paperPosition,
  paperHistory,
  paperAccountManage,
  paperMarginInfo,
];
