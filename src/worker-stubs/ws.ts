/**
 * Stands in for the `ws` package in the Worker bundle (wrangler.toml [alias]):
 * Workers open websockets through fetch (src/tv/ws-fetch.ts), never with `ws`.
 */
export default class WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  constructor() {
    throw new Error('The ws package is not available on Cloudflare Workers; the fetch-upgrade transport is used instead.');
  }
}
export { WebSocket };
