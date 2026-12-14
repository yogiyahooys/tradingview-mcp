import { TvError } from './errors.js';
import type { Credentials, HttpClient } from './http.js';

export const PINE_FACADE = 'https://pine-facade.tradingview.com/pine-facade';

export interface PineMessage {
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  code?: string;
  message: string;
}

function encodePath(path: string) {
  return path.split('/').map((part) => encodeURIComponent(part)).join('/');
}

/** Calls a pine-facade endpoint (multipart bodies, like the Pine editor). */
export async function pineFacade<T = any>(
  http: HttpClient,
  path: string,
  options: {
    method?: 'GET' | 'POST';
    query?: Record<string, string | number | boolean | undefined>;
    data?: Record<string, string>;
    credentials?: Credentials | null;
    allowErrorStatus?: boolean;
  } = {},
): Promise<{ status: number; data: T; text: string }> {
  const response = await http.request<T>(`${PINE_FACADE}/${encodePath(path)}`, {
    method: options.method ?? (options.data ? 'POST' : 'GET'),
    query: options.query,
    multipart: options.data,
    credentials: options.credentials ?? undefined,
    allowErrorStatus: options.allowErrorStatus ?? true,
  });
  if (response.status === 403) {
    throw new TvError('AUTH_ERROR', 'TradingView refused access to this script (private, invite-only or protected source).', { status: 403 });
  }
  if (response.status === 404) throw new TvError('NOT_FOUND', `Script or version not found (${path})`, { status: 404 });
  if (response.status >= 400) {
    throw new TvError('HTTP_ERROR', `Pine request failed (HTTP ${response.status}): ${response.text.slice(0, 300)}`, { status: response.status });
  }
  return { status: response.status, data: response.data, text: response.text };
}

function toMessage(raw: any): PineMessage {
  return {
    line: raw?.start?.line,
    column: raw?.start?.column,
    endLine: raw?.end?.line,
    endColumn: raw?.end?.column,
    code: raw?.code,
    message: String(raw?.message ?? raw?.text ?? raw),
  };
}

/** Extracts compile errors/warnings from any pine-facade answer. */
export function pineMessages(data: any): { errors: PineMessage[]; warnings: PineMessage[] } {
  const reason = data?.reason2 ?? data?.result ?? data?.reason;
  const errors = Array.isArray(reason?.errors) ? reason.errors : Array.isArray(data?.result?.errors) ? data.result.errors : [];
  const warnings = Array.isArray(reason?.warnings) ? reason.warnings : Array.isArray(data?.result?.warnings) ? data.result.warnings : [];
  const out = { errors: errors.map(toMessage), warnings: warnings.map(toMessage) };
  if (!data?.success && !out.errors.length && typeof data?.reason === 'string') out.errors.push({ message: data.reason });
  return out;
}

/** Compiles unsaved Pine source and returns the full translation (metaInfo with compiled IL). */
export async function translateSource(http: HttpClient, source: string, credentials?: Credentials | null, inputs: Record<string, unknown> = {}) {
  const { data } = await pineFacade(http, 'translate_source/new', {
    method: 'POST',
    query: { is_pine_ex: false },
    data: { source, inputs: JSON.stringify(inputs) },
    credentials,
  });
  const messages = pineMessages(data);
  if (!data?.success || !data?.result?.metaInfo) {
    throw new TvError('INVALID_ARGUMENT', `Pine compilation failed:\n${formatMessages(messages.errors)}`, { details: messages });
  }
  return { result: data.result, warnings: messages.warnings };
}

export function formatMessages(messages: PineMessage[]): string {
  return messages
    .map((m) => (m.line ? `line ${m.line}${m.column ? `:${m.column}` : ''}: ${m.message}` : m.message))
    .join('\n') || 'unknown error';
}

/** Summarises a script metaInfo: kind, inputs, plots. */
export function describeMetaInfo(meta: any) {
  const inputs = (meta?.inputs ?? [])
    .filter((input: any) => !['text', 'pineId', 'pineVersion', 'pineFeatures', '__fast_calc', '__profile'].includes(input.id) && !input.isHidden)
    .map((input: any) => ({
      id: input.id,
      name: input.name,
      type: input.type,
      default: input.defval,
      options: input.options,
      min: input.min,
      max: input.max,
      tooltip: input.tooltip,
      group: input.group,
    }));
  const plots = (meta?.plots ?? []).map((plot: any) => ({
    id: plot.id,
    type: plot.type,
    title: meta?.styles?.[plot.id]?.title ?? plot.target,
  }));
  const isStrategy = Boolean(meta?.isStrategy ?? meta?.is_strategy) || /strategy/i.test(String(meta?.id ?? '')) || meta?.defaults?.inputs?.strategy !== undefined;
  return {
    id: meta?.scriptIdPart || meta?.id,
    description: meta?.description,
    shortDescription: meta?.shortDescription,
    version: meta?.pine?.version,
    overlay: meta?.is_price_study,
    kind: isStrategy ? 'strategy' : 'indicator',
    inputs,
    plots,
    warnings: meta?.warnings,
  };
}
