/**
 * A small, dependency-free MCP server core (JSON-RPC 2.0, tools only).
 *
 * Why not the SDK's McpServer: it rebuilds every tool's JSON Schema on each
 * tools/list (10-25 ms of CPU for 129 tools), which does not fit hosts that
 * bill or cap CPU per request, such as Cloudflare Workers' free plan (10 ms).
 * Here the tool list is serialized once at build time (src/generated/) and
 * argument validation reuses cached zod schemas, so a request costs well
 * under a millisecond of CPU beyond the TradingView work itself.
 */
import { z } from 'zod';
import { describeError, TvError } from '../tv/errors.js';
import { toErrorResult, toTextResult } from '../format.js';
import { allTools } from '../tools/index.js';
import { enabledTools } from './listing.js';
import { isRaw, type ToolContext, type ToolDefinition } from '../tools/types.js';
import { TOOL_LIST_JSON, TOOL_LIST_READ_ONLY_JSON } from '../generated/tool-list.js';

export const SERVER_NAME = 'tradingview-mcp';
export const SERVER_VERSION = '1.0.0';
export const SERVER_TITLE = 'TradingView';

/** Protocol revisions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const INSTRUCTIONS = `TradingView, through the user's own TradingView account.

Symbols are exchange-qualified ("NASDAQ:AAPL", "BINANCE:BTCUSDT", "FX:EURUSD"): use tv_search_symbols when unsure.
Start with tv_session_status to see whether an account is connected; public market data works without one.

Market data: tv_get_quotes, tv_get_candles, tv_get_symbol_info, tv_get_technical_ratings, tv_get_fundamentals.
Screeners: tv_screener_scan (any market, any of ~3,800 fields from tv_screener_fields), tv_market_movers, calendars, tv_pine_screener.
Indicators & Pine: tv_get_indicator_values, tv_run_strategy_backtest, tv_pine_run (run any Pine source), tv_pine_compile, saved scripts.
Account: alerts (tv_alert_*), watchlists (tv_watchlist_*), chart layouts (tv_chart_*), portfolios, paper trading, ideas/minds, follows, chats.

Tools that change the account are marked non-read-only; tools that delete need confirm: true. Ask the user before deleting.`;

export type JsonRpcId = string | number | null;

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: any;
  result?: unknown;
  error?: unknown;
}

export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]));
const validators = new Map<string, z.ZodObject>();

function validator(tool: ToolDefinition): z.ZodObject {
  let schema = validators.get(tool.name);
  if (!schema) {
    schema = z.object(tool.input);
    validators.set(tool.name, schema);
  }
  return schema;
}

/** Runs a tool and wraps its outcome (or error) as an MCP CallToolResult. */
export async function runTool(tool: ToolDefinition, rawArgs: unknown, ctx: ToolContext) {
  const parsed = validator(tool).safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(arguments)'}: ${i.message}`).join('; ');
    return toErrorResult(`INVALID_ARGUMENT: ${issues}`);
  }
  try {
    if (ctx.config.readOnly && tool.access !== 'read' && tool.category !== 'account') {
      throw new TvError('READ_ONLY', 'The server runs in read-only mode (MCP_READ_ONLY).');
    }
    const result = await tool.run(parsed.data as never, ctx);
    if (isRaw(result)) return result.result;
    return toTextResult(result, ctx.config.maxOutputChars);
  } catch (error) {
    return toErrorResult(describeError(error));
  }
}

function rpcError(id: JsonRpcId, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
}

function rpcResult(id: JsonRpcId, result: unknown): string {
  return `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${JSON.stringify(result)}}`;
}

/**
 * Handles one JSON-RPC message. Returns the serialized response, or undefined
 * for notifications and responses (which get no reply).
 */
export async function handleMessage(message: JsonRpcMessage, ctx: ToolContext): Promise<string | undefined> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, RPC_ERRORS.invalidRequest, 'Invalid Request');
  }
  const isRequest = typeof message.method === 'string' && message.id !== undefined && message.id !== null;
  if (!isRequest) {
    // Notifications (notifications/initialized, notifications/cancelled…) and stray responses.
    if (typeof message.method === 'string' || 'result' in message || 'error' in message) return undefined;
    return rpcError(message.id ?? null, RPC_ERRORS.invalidRequest, 'Invalid Request');
  }
  const id = message.id as JsonRpcId;
  const params = message.params ?? {};
  switch (message.method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined;
      return rpcResult(id, {
        protocolVersion: requested && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      // Pre-serialized at build time: no per-request schema work.
      return `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{"tools":${ctx.config.readOnly ? TOOL_LIST_READ_ONLY_JSON : TOOL_LIST_JSON}}}`;
    case 'tools/call': {
      const name = params.name;
      const tool = typeof name === 'string' ? toolsByName.get(name) : undefined;
      if (!tool || (ctx.config.readOnly && !enabledTools(true).includes(tool))) {
        return rpcError(id, RPC_ERRORS.invalidParams, `Unknown tool: ${String(name)}`);
      }
      return rpcResult(id, await runTool(tool, params.arguments, ctx));
    }
    case 'resources/list':
      return rpcResult(id, { resources: [] });
    case 'resources/templates/list':
      return rpcResult(id, { resourceTemplates: [] });
    case 'prompts/list':
      return rpcResult(id, { prompts: [] });
    case 'logging/setLevel':
      return rpcResult(id, {});
    default:
      return rpcError(id, RPC_ERRORS.methodNotFound, `Method not found: ${message.method}`);
  }
}

/** Handles a JSON-RPC payload (one message or a batch). Returns the response body, or undefined when nothing is to be returned. */
export async function handlePayload(payload: unknown, ctx: ToolContext): Promise<string | undefined> {
  if (Array.isArray(payload)) {
    if (!payload.length) return rpcError(null, RPC_ERRORS.invalidRequest, 'Invalid Request: empty batch');
    const responses = (await Promise.all(payload.map((m) => handleMessage(m, ctx)))).filter((r): r is string => r !== undefined);
    return responses.length ? `[${responses.join(',')}]` : undefined;
  }
  return handleMessage(payload as JsonRpcMessage, ctx);
}

export function parseError(): string {
  return rpcError(null, RPC_ERRORS.parse, 'Parse error');
}
