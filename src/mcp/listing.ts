import { z } from 'zod';
import { allTools } from '../tools/index.js';
import type { ToolDefinition } from '../tools/types.js';

/** Tools exposed with the given configuration (read-only mode hides writes, but keeps account connection tools). */
export function enabledTools(readOnly: boolean): ToolDefinition[] {
  return allTools.filter((tool) => !readOnly || tool.access === 'read' || tool.category === 'account');
}

/**
 * The MCP `Tool` objects for tools/list. Converting 129 zod schemas to JSON
 * Schema takes 10-25 ms of CPU, so this runs at build time
 * (`npm run gen`, written to src/generated/tool-list.ts), not per request.
 */
export function toolListing(readOnly: boolean) {
  return enabledTools(readOnly).map((tool) => {
    const inputSchema = z.toJSONSchema(z.object(tool.input), { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    delete inputSchema.$schema;
    return {
      name: tool.name,
      title: tool.title,
      description: tool.auth === 'required' ? `${tool.description}\n\nRequires a connected TradingView account.` : tool.description,
      inputSchema,
      annotations: {
        title: tool.title,
        readOnlyHint: tool.access === 'read',
        destructiveHint: tool.access === 'destructive',
        idempotentHint: tool.access === 'read',
        openWorldHint: true,
      },
    };
  });
}
