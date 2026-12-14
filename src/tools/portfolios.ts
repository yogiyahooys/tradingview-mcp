import { z } from 'zod';
import { round } from '../format.js';
import { TvError } from '../tv/errors.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const PORTFOLIO_URL = 'https://portfolio.tradingview.com/portfolio/v1/portfolios';

const ERROR_HINTS: Record<string, string> = {
  portfolios_limit_exceeded: 'Your plan\'s portfolio limit is reached.',
  transactions_limit_exceeded: 'Your plan\'s transaction limit for this portfolio is reached.',
  symbols_limit_exceeded: 'Your plan\'s holdings limit for this portfolio is reached.',
  title_too_long: 'The title is too long.',
  description_too_long: 'The description is too long.',
  comment_too_long: 'The comment is too long.',
  transaction_not_found: 'No transaction with that id.',
  update_time_mismatch: 'The portfolio changed meanwhile; retry.',
  amount_too_small: 'The amount is too small.',
  conversion_same_currency: 'A conversion needs two different currencies.',
};

export async function portfolioFetch<T = any>(
  ctx: ToolContext,
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; json?: unknown; query?: Record<string, string | number | boolean | undefined> } = {},
): Promise<T> {
  const credentials = await ctx.session.requireCredentials();
  const response = await ctx.http.request<any>(`${PORTFOLIO_URL}${path}`, {
    method: options.method ?? 'GET',
    json: options.json,
    query: options.query,
    credentials,
    allowErrorStatus: true,
  });
  const data = response.data;
  if (response.status === 401 || response.status === 403) {
    throw new TvError('AUTH_ERROR', 'The portfolio service rejected the session. Check tv_session_status.', { status: response.status, details: data });
  }
  if (response.status === 404) throw new TvError('NOT_FOUND', 'Portfolio or transaction not found (see tv_portfolio_list).', { status: 404 });
  if (response.status >= 400 || (data && typeof data === 'object' && data.status === 'error')) {
    const code = data?.err?.code ?? `HTTP ${response.status}`;
    throw new TvError(response.status === 400 || response.status === 422 ? 'INVALID_ARGUMENT' : 'HTTP_ERROR', `${code}: ${ERROR_HINTS[code] ?? data?.err?.message ?? response.text.slice(0, 200)}`, {
      status: response.status,
      details: data,
    });
  }
  return data;
}

const portfolioInput = z.union([z.string(), z.number()]).describe('Portfolio id (tv_portfolio_list) or exact title.');

async function resolvePortfolio(ctx: ToolContext, value: string | number): Promise<string> {
  const list = await portfolioFetch<any[]>(ctx, '/', { query: { short: true } });
  const items = Array.isArray(list) ? list : [];
  const match = items.find((p) => String(p.portfolio_id ?? p.id ?? p.info?.portfolio_id) === String(value))
    ?? items.find((p) => String(p.title ?? p.settings?.title ?? p.info?.settings?.title).toLowerCase() === String(value).toLowerCase());
  if (match) return String(match.portfolio_id ?? match.id ?? match.info?.portfolio_id);
  if (/^\d+$/.test(String(value))) return String(value);
  throw new TvError('NOT_FOUND', `No portfolio "${value}". Portfolios: ${items.map((p) => p.title ?? p.settings?.title ?? p.info?.settings?.title).join(', ') || 'none'}`);
}

function summarizePortfolio(p: any) {
  const info = p.info ?? p;
  const settings = info.settings ?? p.settings ?? {};
  const summary = p.summary ?? {};
  return {
    id: info.portfolio_id ?? p.portfolio_id ?? p.id,
    title: settings.title ?? p.title,
    description: settings.description || undefined,
    currency: settings.currency,
    benchmark: settings.benchmark,
    shared: settings.is_shared,
    blocked: info.status?.is_blocked || undefined,
    summary: Object.keys(summary).length ? summary : undefined,
  };
}

export const portfolioList = defineTool({
  name: 'tv_portfolio_list',
  title: 'List portfolios',
  description: 'Your Portfolios (tracked holdings): id, title, currency, benchmark and value/return summary.',
  category: 'portfolios',
  access: 'read',
  auth: 'required',
  input: {},
  async run(_args, ctx) {
    const list = await portfolioFetch<any[]>(ctx, '/');
    return (Array.isArray(list) ? list : []).map(summarizePortfolio);
  },
});

function summarizeHolding(h: any) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k] = typeof v === 'number' ? round(v, 6) : v;
  return out;
}

export const portfolioGet = defineTool({
  name: 'tv_portfolio_get',
  title: 'Portfolio holdings & performance',
  description:
    'A portfolio\'s holdings (open and closed positions, cash), value, gains, and optionally the performance analysis vs. its benchmark '
    + '(returns by period, risk metrics).',
  category: 'portfolios',
  access: 'read',
  auth: 'required',
  input: { portfolio: portfolioInput, include: z.array(z.enum(['holdings', 'analysis', 'suggestions'])).default(['holdings']) },
  async run({ portfolio, include }, ctx) {
    const id = await resolvePortfolio(ctx, portfolio);
    const [info, holdings, analysis, suggestions] = await Promise.all([
      portfolioFetch(ctx, `/${id}/info_with_summary/`),
      include.includes('holdings') ? portfolioFetch(ctx, `/${id}/holdings/`, { query: { holdings_position_type: 'all' } }) : undefined,
      include.includes('analysis') ? portfolioFetch(ctx, `/${id}/analysis/`, { query: { holdings_position_type: 'all' } }) : undefined,
      include.includes('suggestions') ? portfolioFetch(ctx, `/${id}/suggestions/`).catch(() => undefined) : undefined,
    ]);
    const h: any = holdings;
    return {
      ...summarizePortfolio(info),
      holdings: h ? {
        open: (h.holdings?.opened ?? []).filter((x: any) => x.type !== 'cash').map(summarizeHolding),
        cash: (h.holdings?.opened ?? []).filter((x: any) => x.type === 'cash').map(summarizeHolding),
        closed: (h.holdings?.closed ?? []).map(summarizeHolding),
        summary: h.summary,
      } : undefined,
      analysis: analysis
        ? {
          analysis: (analysis as any).analysis,
          summary: (analysis as any).summary,
          performanceByPeriod: (analysis as any).performance_by_period,
          generatedAt: (analysis as any).generated_at,
        }
        : undefined,
      suggestions: (suggestions as any)?.data?.report?.suggestions,
    };
  },
});

export const portfolioManage = defineTool({
  name: 'tv_portfolio_manage',
  title: 'Create / edit / delete a portfolio',
  description: 'Creates a portfolio, edits its title, description, currency, benchmark, sharing or risk-free rate, recalculates it, or deletes it (confirm: true).',
  category: 'portfolios',
  access: 'destructive',
  auth: 'required',
  input: {
    action: z.enum(['create', 'update', 'recalculate', 'delete']),
    portfolio: portfolioInput.optional().describe('Portfolio to change (not for create).'),
    title: z.string().max(100).optional(),
    description: z.string().max(1000).optional(),
    currency: z.string().optional().describe('Portfolio currency, e.g. "USD".'),
    benchmark: z.string().optional().describe('Benchmark symbol, e.g. "SP:SPX".'),
    riskFreeRate: z.number().min(0).max(100).optional().describe('Risk-free rate in % (for Sharpe etc.).'),
    autoAdjustSplits: z.boolean().optional(),
    shared: z.boolean().optional().describe('Share the portfolio publicly by link.'),
    confirm: z.boolean().default(false),
  },
  async run(args, ctx) {
    if (args.action === 'create') {
      if (!args.title) throw new TvError('INVALID_ARGUMENT', 'title is required');
      const settings = {
        title: args.title,
        description: args.description ?? '',
        benchmark: args.benchmark ?? 'SP:SPX',
        risk_free_rate: args.riskFreeRate ?? 2,
        currency: (args.currency ?? 'USD').toUpperCase(),
        auto_adjust_splits: args.autoAdjustSplits ?? false,
      };
      const data = await portfolioFetch(ctx, '/', { method: 'POST', json: settings });
      return { created: true, id: data?.data?.id ?? data?.id, settings };
    }
    if (args.portfolio === undefined) throw new TvError('INVALID_ARGUMENT', 'portfolio is required');
    const id = await resolvePortfolio(ctx, args.portfolio);
    if (args.action === 'recalculate') return portfolioFetch(ctx, '/actualize/', { method: 'POST', json: { portfolio_ids: [Number(id)] } });
    if (args.action === 'delete') {
      if (!args.confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete the portfolio and its transactions (ask the user first).');
      await portfolioFetch(ctx, `/${id}/`, { method: 'DELETE' });
      return { deleted: id };
    }
    const current = await portfolioFetch(ctx, `/${id}/`);
    const settings = { ...(current?.settings ?? current?.info?.settings ?? current ?? {}) };
    if (args.title !== undefined) settings.title = args.title;
    if (args.description !== undefined) settings.description = args.description;
    if (args.currency !== undefined) settings.currency = args.currency.toUpperCase();
    if (args.benchmark !== undefined) settings.benchmark = args.benchmark;
    if (args.riskFreeRate !== undefined) settings.risk_free_rate = args.riskFreeRate;
    if (args.autoAdjustSplits !== undefined) settings.auto_adjust_splits = args.autoAdjustSplits;
    if (args.shared !== undefined) settings.is_shared = args.shared;
    await portfolioFetch(ctx, `/${id}/`, { method: 'PUT', json: settings });
    return { updated: id, settings };
  },
});

const TX_KINDS = ['trade', 'cash', 'dividend', 'split', 'reward', 'conversion'] as const;

export const portfolioTransactions = defineTool({
  name: 'tv_portfolio_transactions',
  title: 'Portfolio transactions',
  description: 'Lists a portfolio\'s transactions of one kind: trades (buys/sells), cash (deposits, withdrawals, fees, income), dividends, splits, rewards or currency conversions.',
  category: 'portfolios',
  access: 'read',
  auth: 'required',
  input: { portfolio: portfolioInput, kind: z.enum(TX_KINDS).default('trade'), symbol: z.string().optional(), limit: schemas.limit(200, 5000) },
  async run({ portfolio, kind, symbol, limit }, ctx) {
    const id = await resolvePortfolio(ctx, portfolio);
    const data = await portfolioFetch(ctx, `/${id}/transactions/${kind}/`);
    const items: any[] = Array.isArray(data) ? data : data?.data ?? data?.transactions ?? data?.results ?? [];
    return items
      .filter((t) => !symbol || t.symbol === symbol)
      .slice(0, limit)
      .map((t) => ({ ...t, time: typeof t.time === 'number' ? new Date(t.time).toISOString() : t.time }));
  },
});

const timeInput = z.string().describe('Date/time of the transaction (ISO, e.g. "2026-03-15" or "2026-03-15T14:30:00Z").');

function ms(value: string) {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) throw new TvError('INVALID_ARGUMENT', `Invalid date "${value}"`);
  return time;
}

export const portfolioAddTransactions = defineTool({
  name: 'tv_portfolio_add_transaction',
  title: 'Add portfolio transactions',
  description:
    'Adds transactions to a portfolio, like "Add transaction": buy/sell trades (price optional: TradingView fills the historical price), '
    + 'cash deposits/withdrawals/fees/income, dividends, stock splits, rewards (staking/airdrops) and currency conversions. Several at once.',
  category: 'portfolios',
  access: 'write',
  auth: 'required',
  input: {
    portfolio: portfolioInput,
    trades: z.array(z.object({
      side: z.enum(['buy', 'sell']),
      symbol: z.string(),
      qty: z.number().positive(),
      price: z.number().positive().optional().describe('Omit to use the market price at that time.'),
      time: timeInput,
      commission: z.number().min(0).default(0),
      comment: z.string().default(''),
    })).default([]),
    cash: z.array(z.object({
      type: z.enum(['deposit', 'withdrawal', 'taxes_and_fees', 'income']),
      amount: z.number().positive(),
      time: timeInput,
      currency: z.string().optional(),
      comment: z.string().default(''),
    })).default([]),
    dividends: z.array(z.object({ symbol: z.string(), amount: z.number(), time: timeInput, comment: z.string().default('') })).default([]),
    splits: z.array(z.object({ symbol: z.string(), from: z.number().positive(), to: z.number().positive(), time: timeInput, comment: z.string().default('') })).default([]),
    rewards: z.array(z.object({ symbol: z.string(), qty: z.number().positive(), time: timeInput, comment: z.string().default('') })).default([]),
    conversions: z.array(z.object({
      soldCurrency: z.string(),
      soldAmount: z.number().positive(),
      boughtCurrency: z.string(),
      boughtAmount: z.number().positive(),
      commission: z.number().min(0).default(0),
      time: timeInput,
      comment: z.string().default(''),
    })).default([]),
  },
  async run(args, ctx) {
    const id = await resolvePortfolio(ctx, args.portfolio);
    const batches: Array<[string, unknown[]]> = [
      ['trade', args.trades.map((t) => ({ is_buy: t.side === 'buy', symbol: t.symbol, time: ms(t.time), qty: t.qty, price: t.price ?? null, commission: t.commission, comment: t.comment, auto_detect_price: t.price === undefined }))],
      ['cash', args.cash.map((c) => ({ type: c.type, time: ms(c.time), amount: c.amount, comment: c.comment, ...(c.currency ? { currency: c.currency.toUpperCase() } : {}) }))],
      ['dividend', args.dividends.map((d) => ({ symbol: d.symbol, time: ms(d.time), amount: d.amount, comment: d.comment }))],
      ['split', args.splits.map((s) => ({ symbol: s.symbol, time: ms(s.time), from: s.from, to: s.to, comment: s.comment }))],
      ['reward', args.rewards.map((r) => ({ symbol: r.symbol, time: ms(r.time), qty: r.qty, comment: r.comment }))],
      ['conversion', args.conversions.map((c) => ({ time: ms(c.time), sold_currency: c.soldCurrency, sold_amount: c.soldAmount, bought_currency: c.boughtCurrency, bought_amount: c.boughtAmount, commission: c.commission, comment: c.comment }))],
    ];
    const added: Record<string, number> = {};
    for (const [kind, items] of batches) {
      if (!items.length) continue;
      await portfolioFetch(ctx, `/${id}/transactions/${kind}/`, { method: 'POST', query: { action: 'add' }, json: items });
      added[kind] = items.length;
    }
    if (!Object.keys(added).length) throw new TvError('INVALID_ARGUMENT', 'Pass at least one transaction');
    return { portfolio: id, added };
  },
});

export const portfolioEditTransactions = defineTool({
  name: 'tv_portfolio_edit_transaction',
  title: 'Edit / delete portfolio transactions',
  description: 'Edits one transaction (pass its full new fields as returned by tv_portfolio_transactions), deletes transactions by id, or removes whole holdings by symbol.',
  category: 'portfolios',
  access: 'destructive',
  auth: 'required',
  input: {
    portfolio: portfolioInput,
    kind: z.enum(TX_KINDS).default('trade'),
    action: z.enum(['edit', 'delete', 'delete_holdings']),
    transactionId: z.union([z.string(), z.number()]).optional().describe('Transaction to edit.'),
    changes: z.record(z.string(), z.unknown()).optional().describe('Fields to change (edit), e.g. {"qty": 10, "price": 182.5}.'),
    transactionIds: z.array(z.union([z.string(), z.number()])).optional().describe('Transactions to delete.'),
    symbols: z.array(z.string()).optional().describe('Holdings to remove entirely (delete_holdings).'),
    confirm: z.boolean().default(false),
  },
  async run(args, ctx) {
    const id = await resolvePortfolio(ctx, args.portfolio);
    if (args.action === 'edit') {
      if (args.transactionId === undefined || !args.changes) throw new TvError('INVALID_ARGUMENT', 'transactionId and changes are required');
      const list = await portfolioFetch(ctx, `/${id}/transactions/${args.kind}/`);
      const items: any[] = Array.isArray(list) ? list : list?.data ?? list?.transactions ?? [];
      const current = items.find((t) => String(t.id) === String(args.transactionId));
      if (!current) throw new TvError('NOT_FOUND', `No ${args.kind} transaction ${args.transactionId}`);
      const changes = { ...args.changes };
      if (typeof changes.time === 'string') changes.time = ms(changes.time);
      const next = { ...current, ...changes };
      await portfolioFetch(ctx, `/${id}/transactions/${args.kind}/${args.transactionId}/`, { method: 'PUT', json: next });
      return { edited: args.transactionId, transaction: next };
    }
    if (!args.confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete (ask the user first).');
    if (args.action === 'delete_holdings') {
      if (!args.symbols?.length) throw new TvError('INVALID_ARGUMENT', 'symbols is required');
      await portfolioFetch(ctx, `/${id}/holdings/`, { method: 'DELETE', json: { symbols: args.symbols } });
      return { removedHoldings: args.symbols };
    }
    if (!args.transactionIds?.length) throw new TvError('INVALID_ARGUMENT', 'transactionIds is required');
    const ids = args.transactionIds.map((t) => (typeof t === 'string' && /^\d+$/.test(t) ? Number(t) : t));
    await portfolioFetch(ctx, `/${id}/transactions/${args.kind}/`, { method: 'DELETE', json: args.kind === 'trade' ? { transaction_ids: ids, symbols: [] } : { transaction_ids: ids } });
    return { deleted: ids };
  },
});

export const portfolioTools = [portfolioList, portfolioGet, portfolioManage, portfolioTransactions, portfolioAddTransactions, portfolioEditTransactions];
