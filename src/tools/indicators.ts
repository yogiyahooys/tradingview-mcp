import { getIndicatorData, parseIndicatorDefinition, searchIndicators, summarizeStrategyReport } from '@mathieuc/tradingview';
import { z } from 'zod';
import { isoFromUnix, round } from '../format.js';
import { TvError } from '../tv/errors.js';
import { describeMetaInfo, pineFacade, translateSource } from '../tv/pine.js';
import { wsOptions } from '../tv/ws.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

/** Common names → TradingView built-in Pine ids. */
const ALIASES: Record<string, string> = {
  rsi: 'STD;RSI',
  macd: 'STD;MACD',
  sma: 'STD;SMA',
  ema: 'STD;EMA',
  wma: 'STD;WMA',
  vwap: 'STD;VWAP',
  bb: 'STD;Bollinger_Bands',
  bollinger: 'STD;Bollinger_Bands',
  'bollinger bands': 'STD;Bollinger_Bands',
  stoch: 'STD;Stochastic',
  stochastic: 'STD;Stochastic',
  'stoch rsi': 'STD;Stochastic_RSI',
  atr: 'STD;Average_True_Range',
  adx: 'STD;Average%1Directional%1Index',
  supertrend: 'STD;Supertrend',
  ichimoku: 'STD;Ichimoku%1Cloud',
  obv: 'STD;On_Balance_Volume',
  cci: 'STD;CCI',
  mfi: 'STD;Money_Flow',
  psar: 'STD;PSAR',
  volume: 'Volume@tv-basicstudies-241',
};

function resolveIndicatorId(indicator: string): string {
  return ALIASES[indicator.trim().toLowerCase()] ?? indicator.trim();
}

interface RunArgs {
  symbol: string;
  timeframe: string;
  count: number;
  inputs?: Record<string, unknown>;
  to?: string;
}

async function runStudy(indicator: unknown, args: RunArgs, ctx: ToolContext, version?: string) {
  const options = await wsOptions(ctx.session, ctx.config.wsTimeoutMs, ctx.config.wsServer);
  const to = args.to ? Math.floor(Date.parse(args.to) / 1000) : undefined;
  if (args.to && !Number.isFinite(to)) throw new TvError('INVALID_ARGUMENT', `Invalid "to" date ${args.to}`);
  try {
    return await getIndicatorData({
      symbol: args.symbol,
      timeframe: args.timeframe as never,
      count: args.count,
      indicator: indicator as never,
      version,
      inputs: args.inputs,
      to,
      ...options,
    } as never);
  } catch (error) {
    const message = (error as Error)?.message ?? String(error);
    if (/maximum number of studies/i.test(message)) {
      throw new TvError('AUTH_REQUIRED', 'TradingView only runs Pine scripts for signed-in accounts. Connect your account (tv_session_status explains how), then retry. Built-in "…@tv-basicstudies" studies work without an account.');
    }
    throw error;
  }
}

function formatValues(values: Array<Record<string, unknown>>, last: number) {
  return values.slice(-last).map((row) => {
    const out: Record<string, unknown> = { time: isoFromUnix(row.$time) };
    for (const [key, value] of Object.entries(row)) if (key !== '$time') out[key] = round(value, 6);
    return out;
  });
}

function formatGraphics(graphics: any, limit: number) {
  if (!graphics) return undefined;
  const pick = (list: unknown) => (Array.isArray(list) ? list.slice(-limit) : undefined);
  const out = {
    labels: pick(graphics.labels),
    lines: pick(graphics.lines),
    boxes: pick(graphics.boxes),
    tables: pick(graphics.tables),
    polygons: pick(graphics.polygons),
    horizLines: pick(graphics.horizLines),
    horizHists: pick(graphics.horizHists),
  };
  const empty = Object.values(out).every((v) => !v || (Array.isArray(v) && v.length === 0));
  return empty ? undefined : out;
}

function formatStrategy(report: any, tradesLimit: number) {
  if (!report || (!report.performance && !report.trades?.length)) return undefined;
  const summary = (() => {
    try {
      return summarizeStrategyReport(report);
    } catch {
      return undefined;
    }
  })();
  const trades = Array.isArray(report.trades) ? report.trades : [];
  const history = report.history ?? {};
  const downsample = (series: unknown) => {
    if (!Array.isArray(series) || series.length === 0) return undefined;
    const step = Math.max(1, Math.ceil(series.length / 100));
    return series.filter((_: unknown, i: number) => i % step === 0 || i === series.length - 1).map((v: unknown) => round(v, 4));
  };
  return {
    currency: report.currency,
    summary,
    performance: report.performance,
    settings: report.settings,
    tradeCount: trades.length,
    trades: trades.slice(0, tradesLimit),
    equityCurve: downsample(history.equity),
    drawdownCurve: downsample(history.drawDown ?? history.drawdown),
    buyHoldCurve: downsample(history.buyHold ?? history.buyAndHold),
  };
}

const runInput = {
  symbol: schemas.symbol,
  timeframe: schemas.timeframe,
  count: z.number().int().min(10).max(20000).default(300).describe('Number of bars to compute on.'),
  inputs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Input overrides by input id ("in_0"), input name ("Length") or inline name. See tv_get_indicator_info.'),
  to: z.string().optional().describe('Compute up to this date (ISO). Default: now.'),
  lastValues: z.number().int().min(1).max(5000).default(20).describe('How many of the most recent value rows to return.'),
  includeDrawings: z.boolean().default(false).describe('Also return labels/lines/boxes/tables the script draws.'),
};

export const searchIndicatorsTool = defineTool({
  name: 'tv_search_indicators',
  title: 'Search indicators & strategies',
  description:
    'Search the Indicators dialog: TradingView built-ins (RSI, MACD, Bollinger Bands, Volume Profile…), and community scripts '
    + '(indicators and strategies). Returns script ids (STD;…, PUB;…) for tv_get_indicator_values, tv_run_strategy_backtest and tv_pine_get_source.',
  category: 'indicators',
  access: 'read',
  auth: 'none',
  input: {
    query: z.string().min(1),
    limit: schemas.limit(25, 100),
  },
  async run({ query, limit }) {
    const results = await searchIndicators(query);
    return results.slice(0, limit).map((r: any) => ({
      id: r.id,
      name: r.name,
      version: r.version,
      type: r.type,
      access: r.access,
      author: r.author?.username === '@TRADINGVIEW@' ? 'TradingView (built-in)' : r.author?.username,
    }));
  },
});

export const getIndicatorInfo = defineTool({
  name: 'tv_get_indicator_info',
  title: 'Indicator inputs & plots',
  description: 'Describes an indicator or strategy (built-in STD;…, community PUB;…, or your USER;… script): its inputs with defaults/options, plots, overlay flag and kind.',
  category: 'indicators',
  access: 'read',
  auth: 'optional',
  input: {
    indicator: z.string().describe('Script id (e.g. "STD;RSI", "PUB;abc123", "USER;…") or a common name like "RSI", "MACD".'),
    version: z.string().default('last'),
  },
  async run({ indicator, version }, { http, session }) {
    const id = resolveIndicatorId(indicator);
    const { data } = await pineFacade(http, `translate/${id}/${version}`, { credentials: await session.credentials() });
    if (!data?.success) throw new TvError('NOT_FOUND', `Indicator ${id} not found or not accessible: ${data?.reason ?? ''}`);
    return describeMetaInfo(data.result?.metaInfo);
  },
});

export const getIndicatorValues = defineTool({
  name: 'tv_get_indicator_values',
  title: 'Indicator values',
  description:
    'Computes any indicator on TradingView\'s servers exactly as it appears on the chart, and returns its plot values per bar. '
    + 'Works with built-ins by name ("RSI", "MACD", "Bollinger", "VWAP", "Supertrend"…) or id ("STD;RSI"), community scripts (PUB;…), '
    + 'your own saved scripts (USER;…), and basic studies ("Volume@tv-basicstudies-241"). Pine scripts need a connected account.',
  category: 'indicators',
  access: 'read',
  auth: 'optional',
  input: {
    indicator: z.string().describe('Indicator id or common name.'),
    version: z.string().optional().describe('Script version (default: latest).'),
    ...runInput,
  },
  async run(args, ctx) {
    const id = resolveIndicatorId(args.indicator);
    const data: any = await runStudy(id, args, ctx, args.version);
    return {
      indicator: id,
      symbol: args.symbol,
      timeframe: args.timeframe,
      description: data.indicator?.description,
      bars: data.candles?.length,
      values: formatValues(data.values ?? [], args.lastValues),
      drawings: args.includeDrawings ? formatGraphics(data.graphics, 100) : undefined,
      strategy: formatStrategy(data.strategyReport, 50),
    };
  },
});

export const runStrategyBacktest = defineTool({
  name: 'tv_run_strategy_backtest',
  title: 'Backtest a strategy (Strategy Tester)',
  description:
    'Runs a Pine strategy on TradingView\'s servers — like the Strategy Tester tab — and returns the performance summary '
    + '(net profit, win rate, profit factor, max drawdown, Sharpe/Sortino…), the list of trades and the equity curve. '
    + 'Accepts a strategy id (built-in "STD;Supertrend%Strategy", community PUB;…, your USER;…) with input overrides. '
    + 'To backtest your own code without saving it, use tv_pine_run. Needs a connected account.',
  category: 'indicators',
  access: 'read',
  auth: 'required',
  input: {
    strategy: z.string().describe('Strategy script id, e.g. "STD;Supertrend%Strategy", "STD;MACD%1Strategy", "PUB;…", "USER;…".'),
    version: z.string().optional(),
    symbol: schemas.symbol,
    timeframe: schemas.timeframe,
    count: z.number().int().min(50).max(20000).default(2000).describe('Bars of history to backtest on.'),
    inputs: runInput.inputs,
    to: runInput.to,
    tradesLimit: z.number().int().min(0).max(1000).default(50).describe('How many trades to list (most recent first).'),
  },
  async run(args, ctx) {
    await ctx.session.requireCredentials();
    const data: any = await runStudy(resolveIndicatorId(args.strategy), args, ctx, args.version);
    const report = formatStrategy(data.strategyReport, args.tradesLimit);
    if (!report) throw new TvError('INVALID_ARGUMENT', `${args.strategy} returned no strategy report — is it a strategy (not an indicator)?`);
    return { strategy: args.strategy, symbol: args.symbol, timeframe: args.timeframe, bars: data.candles?.length, ...report };
  },
});

export const pineRun = defineTool({
  name: 'tv_pine_run',
  title: 'Run Pine Script code',
  description:
    'Compiles any Pine Script source (indicator or strategy, v4–v6) and runs it on a symbol on TradingView\'s servers, without saving it — '
    + 'like "Add to chart" from the Pine Editor. Returns plot values, drawings and, for strategies, the full backtest report. '
    + 'Compile errors come back with line numbers. Needs a connected account.',
  category: 'pine',
  access: 'read',
  auth: 'required',
  input: {
    source: z.string().min(10).describe('Full Pine Script source, starting with //@version=6 and indicator(...) or strategy(...).'),
    ...runInput,
    tradesLimit: z.number().int().min(0).max(1000).default(50),
  },
  async run(args, ctx) {
    const credentials = await ctx.session.requireCredentials();
    const { result, warnings } = await translateSource(ctx.http, args.source, credentials);
    const indicator = parseIndicatorDefinition(result, result.metaInfo?.scriptIdPart || 'USER;draft', '-1');
    const data: any = await runStudy(indicator, args, ctx);
    return {
      symbol: args.symbol,
      timeframe: args.timeframe,
      script: describeMetaInfo(result.metaInfo),
      compileWarnings: warnings.length ? warnings : undefined,
      bars: data.candles?.length,
      values: formatValues(data.values ?? [], args.lastValues),
      drawings: args.includeDrawings ? formatGraphics(data.graphics, 100) : undefined,
      strategy: formatStrategy(data.strategyReport, args.tradesLimit),
    };
  },
});

export const indicatorTools = [searchIndicatorsTool, getIndicatorInfo, getIndicatorValues, runStrategyBacktest, pineRun];
