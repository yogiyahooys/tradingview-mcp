#!/usr/bin/env node
/**
 * Local entry point: MCP over stdin/stdout (newline-delimited JSON-RPC), for
 * Claude Desktop, Claude Code and other local clients.
 */
import { createInterface } from 'node:readline';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { handlePayload, parseError } from './mcp/protocol.js';

const context = createContext({ config: loadConfig() });
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

lines.on('line', (line) => {
  if (!line.trim()) return;
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    process.stdout.write(`${parseError()}\n`);
    return;
  }
  // Requests run concurrently; each response is written as soon as it is ready.
  handlePayload(payload, context)
    .then((response) => {
      if (response !== undefined) process.stdout.write(`${response}\n`);
    })
    .catch((error) => {
      process.stderr.write(`tradingview-mcp: ${(error as Error)?.stack ?? error}\n`);
    });
});
lines.on('close', () => process.exit(0));
