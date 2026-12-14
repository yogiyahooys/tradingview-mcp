import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { allTools } from '../src/tools/index.js';

const tsx = createRequire(import.meta.url).resolve('tsx/cli');

/** Starts the stdio server, sends lines, and collects the response lines. */
function exchange(lines: string[], expected: number): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsx, 'src/stdio.ts'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, TV_SESSIONID: '', MCP_SECRET: '' },
    });
    const responses: any[] = [];
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`timeout; got ${JSON.stringify(responses)}`));
    }, 20_000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        responses.push(JSON.parse(buffer.slice(0, index)));
        buffer = buffer.slice(index + 1);
      }
      if (responses.length >= expected) {
        clearTimeout(timer);
        child.stdin.end();
        resolve(responses);
      }
    });
    child.on('error', reject);
    child.stdin.write(lines.map((l) => `${l}\n`).join(''));
  });
}

describe('stdio transport', () => {
  it('speaks newline-delimited JSON-RPC', async () => {
    const responses = await exchange([
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      'not json',
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tv_screener_markets' } }),
    ], 4);
    const byId = Object.fromEntries(responses.map((r) => [String(r.id), r]));
    expect(byId['1'].result.serverInfo.name).toBe('tradingview-mcp');
    expect(byId.null.error.code).toBe(-32700);
    expect(byId['2'].result.tools).toHaveLength(allTools.length);
    expect(byId['3'].result.isError).toBeUndefined();
  }, 30_000);
});
