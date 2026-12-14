#!/usr/bin/env node
/**
 * Node HTTP server with the same handler as the Cloudflare Worker, for local
 * development (`npm run dev`) or any host that runs a container or Node
 * process (Docker, a VPS, Fly.io...).
 */
import { createServer } from 'node:http';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { handleHttpRequest } from './mcp/http.js';
import { sendWebResponse, toWebRequest } from './node-http.js';

const config = loadConfig();
const context = createContext({ config });

const port = Number(process.env.PORT ?? 3000);
createServer(async (req, res) => {
  try {
    const response = await handleHttpRequest(await toWebRequest(req), { config, context: () => context, platform: 'node' });
    await sendWebResponse(res, response);
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
}).listen(port, () => {
  console.log(`TradingView MCP listening on http://localhost:${port}/mcp${config.mcpSecret ? '/<MCP_SECRET>' : ''}`);
});
