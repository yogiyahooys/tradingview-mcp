/**
 * A websocket transport for @mathieuc/tradingview built on the Fetch API's
 * websocket upgrade (`fetch(url, { headers: { Upgrade: 'websocket' } })`), as
 * Cloudflare Workers provide it. The standard `WebSocket` constructor cannot
 * send the `Origin` header TradingView requires; an upgrade through fetch can.
 */
import type { createWsTransport } from '@mathieuc/tradingview';

type TransportFactory = ReturnType<typeof createWsTransport>;

/** The socket a Workers upgrade response carries (`Response.webSocket`). */
export interface UpgradedSocket {
  readonly readyState: number;
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (event: { code: number; reason: string }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string; error?: unknown }) => void): void;
}

export type UpgradeFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; webSocket?: UpgradedSocket | null }>;

const OPEN = 1;
const decoder = new TextDecoder();

function toText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return decoder.decode(data);
  if (ArrayBuffer.isView(data)) return decoder.decode(data);
  return String(data);
}

/** Creates a TransportFactory that opens the websocket through `fetchImpl` (globalThis.fetch by default). */
export function fetchUpgradeTransport(fetchImpl?: UpgradeFetch): TransportFactory {
  return (request, handlers) => {
    let socket: UpgradedSocket | undefined;
    let closed = false;
    let finished = false;
    const finish = (code?: number, reason?: string) => {
      if (finished) return;
      finished = true;
      handlers.onClose(code, reason);
    };

    const doFetch = fetchImpl ?? (globalThis.fetch as unknown as UpgradeFetch);
    const httpUrl = request.url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    doFetch(httpUrl, { headers: { ...request.headers, Upgrade: 'websocket', Origin: request.origin } })
      .then((response) => {
        const ws = response.webSocket;
        if (!ws) throw new Error(`websocket upgrade refused (HTTP ${response.status})`);
        ws.accept();
        socket = ws;
        ws.addEventListener('message', (event) => handlers.onMessage(toText(event.data)));
        ws.addEventListener('close', (event) => finish(event.code, event.reason));
        ws.addEventListener('error', (event) => {
          const error = event.error instanceof Error ? event.error : new Error(event.message ?? 'websocket error');
          handlers.onError(error);
        });
        if (closed) {
          ws.close(1000, 'closed before open');
          finish(1000, 'closed before open');
          return;
        }
        handlers.onOpen();
      })
      .catch((error: unknown) => {
        if (closed) return finish(1006, 'closed before open');
        handlers.onError(error instanceof Error ? error : new Error(String(error)));
        finish(1006, error instanceof Error ? error.message : String(error));
      });

    return {
      get isOpen() {
        return !closed && socket !== undefined && socket.readyState === OPEN;
      },
      send(data: string) {
        socket?.send(data);
      },
      close() {
        if (closed) return;
        closed = true;
        if (!socket) return; // finished once the pending upgrade settles
        try {
          socket.close(1000, 'client closed');
        } catch {
          // already closing
        }
        // Workers report the close event once the peer answers; do not wait for it.
        finish(1000, 'client closed');
      },
      terminate() {
        closed = true;
        try {
          socket?.close(1000, 'terminated');
        } catch {
          // already closed
        }
        finish(1006, 'terminated');
      },
    };
  };
}
