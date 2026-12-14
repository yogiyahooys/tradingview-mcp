import type { CallToolResult } from '../format.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { HttpClient } from '../tv/http.js';
import type { SessionManager } from '../tv/session.js';

export interface ToolContext {
  config: Config;
  http: HttpClient;
  session: SessionManager;
}

/**
 * - `read`: reads data, changes nothing.
 * - `write`: creates or changes something in the account (reversible).
 * - `destructive`: deletes or overwrites something.
 */
export type ToolAccess = 'read' | 'write' | 'destructive';

/** - `none`: public data. - `optional`: better/more data when signed in. - `required`: needs an account. */
export type ToolAuth = 'none' | 'optional' | 'required';

export type ToolCategory =
  | 'account'
  | 'market-data'
  | 'screener'
  | 'calendars'
  | 'news'
  | 'indicators'
  | 'pine'
  | 'alerts'
  | 'watchlists'
  | 'charts'
  | 'community'
  | 'portfolios'
  | 'paper-trading';

const RAW = Symbol('raw-tool-result');

/** A result passed through unchanged (images, mixed content). */
export interface RawResult {
  [RAW]: true;
  result: CallToolResult;
}

export function raw(result: CallToolResult): RawResult {
  return { [RAW]: true, result };
}

export function isRaw(value: unknown): value is RawResult {
  return Boolean(value && typeof value === 'object' && RAW in value);
}

export interface ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  category: ToolCategory;
  access: ToolAccess;
  auth: ToolAuth;
  input: Shape;
  run(args: z.infer<z.ZodObject<Shape>>, ctx: ToolContext): Promise<unknown>;
}

/** Declares a tool with full type inference of its arguments. */
export function defineTool<Shape extends z.ZodRawShape>(definition: ToolDefinition<Shape>): ToolDefinition<Shape> {
  return definition;
}

/** Shared argument schemas. */
export const schemas = {
  symbol: z
    .string()
    .min(1)
    .describe('Exchange-qualified ticker, e.g. "NASDAQ:AAPL", "BINANCE:BTCUSDT", "FX:EURUSD", "CME_MINI:ES1!". Use tv_search_symbols when unsure.'),
  symbols: z
    .array(z.string().min(1))
    .min(1)
    .describe('Exchange-qualified tickers, e.g. ["NASDAQ:AAPL", "NYSE:MSFT"].'),
  timeframe: z
    .string()
    .default('D')
    .describe('Bar interval: minutes as a number ("1", "5", "15", "60", "240"), seconds ("1S", "30S"), or "D", "W", "M" (also "2D", "3M", "12M").'),
  limit: (fallback: number, max: number) =>
    z.number().int().min(1).max(max).default(fallback).describe(`Maximum number of items to return (1-${max}).`),
  offset: z.number().int().min(0).default(0).describe('Number of items to skip (pagination).'),
  confirm: z
    .literal(true)
    .describe('Must be true: confirms this permanently deletes/overwrites data in the TradingView account.'),
};
