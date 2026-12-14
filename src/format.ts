/** An MCP tools/call result. */
export interface CallToolResult {
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: string }
    | { type: 'resource_link'; uri: string; name: string; mimeType?: string; description?: string }
  >;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** Removes undefined values and empty-string keys so results stay compact. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => compact(item)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      out[key] = compact(item);
    }
    return out as T;
  }
  return value;
}

/** Serializes a tool result as JSON text, truncating very large payloads. */
export function toTextResult(data: unknown, maxChars: number): CallToolResult {
  let text = typeof data === 'string' ? data : JSON.stringify(compact(data), null, 1);
  if (text === undefined) text = 'null';
  if (text.length > maxChars) {
    const total = text.length;
    text = `${text.slice(0, maxChars)}\n…[output truncated: ${total} characters, showing the first ${maxChars}. `
      + 'Narrow the request (limit/offset, fewer columns, a shorter date range) to see the rest.]';
  }
  return { content: [{ type: 'text', text }] };
}

export function toErrorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** Rounds floats for compact, readable output. */
export function round(value: unknown, digits = 6): unknown {
  if (typeof value !== 'number' || !Number.isFinite(value) || Number.isInteger(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function isoFromUnix(seconds: unknown): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return undefined;
  return new Date(seconds * 1000).toISOString();
}
