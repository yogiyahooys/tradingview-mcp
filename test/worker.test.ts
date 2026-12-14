import { describe, expect, it, vi } from 'vitest';
import { CloudflareKvStore } from '../src/store.js';
import { fetchUpgradeTransport, type UpgradedSocket } from '../src/tv/ws-fetch.js';
import worker from '../src/worker.js';

/** An in-memory stand-in for a KV namespace binding. */
function fakeKv() {
  const map = new Map<string, string>();
  return {
    map,
    get: vi.fn(async (key: string) => map.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => void map.set(key, value)),
    delete: vi.fn(async (key: string) => void map.delete(key)),
  };
}

/** A fake socket like the one a Workers upgrade response carries. */
function fakeSocket() {
  const listeners: Record<string, Array<(event: any) => void>> = {};
  const socket = {
    readyState: 0,
    sent: [] as string[],
    accepted: false,
    closedWith: undefined as undefined | [number?, string?],
    accept() {
      this.accepted = true;
      this.readyState = 1;
    },
    send(data: string) {
      this.sent.push(data);
    },
    close(code?: number, reason?: string) {
      this.closedWith = [code, reason];
      this.readyState = 3;
    },
    addEventListener(type: string, listener: (event: any) => void) {
      (listeners[type] ??= []).push(listener);
    },
    emit(type: string, event: unknown) {
      for (const listener of listeners[type] ?? []) listener(event);
    },
  };
  return socket;
}

function handlers() {
  return { onOpen: vi.fn(), onMessage: vi.fn(), onClose: vi.fn(), onError: vi.fn() };
}

const request = { url: 'wss://data.tradingview.com/socket.io/websocket?from=chart', origin: 'https://www.tradingview.com', headers: { 'User-Agent': 'ua' } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('fetch-upgrade websocket transport', () => {
  it('upgrades over https with the Origin header, then relays messages both ways', async () => {
    const socket = fakeSocket();
    const fetchImpl = vi.fn(async () => ({ status: 101, webSocket: socket as unknown as UpgradedSocket }));
    const h = handlers();
    const transport = fetchUpgradeTransport(fetchImpl)(request, h);
    expect(transport.isOpen).toBe(false);
    await tick();
    expect(fetchImpl).toHaveBeenCalledWith('https://data.tradingview.com/socket.io/websocket?from=chart', {
      headers: { 'User-Agent': 'ua', Upgrade: 'websocket', Origin: 'https://www.tradingview.com' },
    });
    expect(socket.accepted).toBe(true);
    expect(h.onOpen).toHaveBeenCalledOnce();
    expect(transport.isOpen).toBe(true);

    transport.send('~m~4~m~ping');
    expect(socket.sent).toEqual(['~m~4~m~ping']);
    socket.emit('message', { data: 'text frame' });
    socket.emit('message', { data: new TextEncoder().encode('binary frame').buffer });
    expect(h.onMessage.mock.calls).toEqual([['text frame'], ['binary frame']]);
  });

  it('reports a close from the server once', async () => {
    const socket = fakeSocket();
    const h = handlers();
    fetchUpgradeTransport(async () => ({ status: 101, webSocket: socket as unknown as UpgradedSocket }))(request, h);
    await tick();
    socket.emit('close', { code: 1001, reason: 'going away' });
    socket.emit('close', { code: 1001, reason: 'going away' });
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.onClose).toHaveBeenCalledWith(1001, 'going away');
  });

  it('closes on request and reports it without waiting for the peer', async () => {
    const socket = fakeSocket();
    const h = handlers();
    const transport = fetchUpgradeTransport(async () => ({ status: 101, webSocket: socket as unknown as UpgradedSocket }))(request, h);
    await tick();
    transport.close();
    expect(socket.closedWith?.[0]).toBe(1000);
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(transport.isOpen).toBe(false);
    socket.emit('close', { code: 1000, reason: '' });
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it('fails cleanly when the upgrade is refused', async () => {
    const h = handlers();
    fetchUpgradeTransport(async () => ({ status: 403, webSocket: null }))(request, h);
    await tick();
    expect(h.onError.mock.calls[0][0].message).toContain('HTTP 403');
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it('closes a socket that opens after close() was called', async () => {
    const socket = fakeSocket();
    const h = handlers();
    let resolve!: (value: { status: number; webSocket: UpgradedSocket }) => void;
    const transport = fetchUpgradeTransport(() => new Promise((r) => (resolve = r)))(request, h);
    transport.close();
    resolve({ status: 101, webSocket: socket as unknown as UpgradedSocket });
    await tick();
    expect(socket.closedWith?.[0]).toBe(1000);
    expect(h.onOpen).not.toHaveBeenCalled();
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it('forwards socket errors', async () => {
    const socket = fakeSocket();
    const h = handlers();
    fetchUpgradeTransport(async () => ({ status: 101, webSocket: socket as unknown as UpgradedSocket }))(request, h);
    await tick();
    socket.emit('error', { message: 'boom' });
    expect(h.onError.mock.calls[0][0].message).toBe('boom');
  });
});

describe('Cloudflare KV store', () => {
  it('reads through KV with edge caching and remembers its own writes', async () => {
    const kv = fakeKv();
    const store = new CloudflareKvStore(kv);
    expect(store.kind).toBe('kv');
    kv.map.set('a', '1');
    expect(await store.get('a')).toBe('1');
    expect(kv.get).toHaveBeenCalledWith('a', { cacheTtl: 60 });
    await store.set('b', '2');
    expect(kv.map.get('b')).toBe('2');
    expect(await store.get('b')).toBe('2');
    await store.delete('b');
    expect(kv.map.has('b')).toBe(false);
    // A delete must win over a stale edge-cached read.
    kv.map.set('b', 'stale');
    expect(await store.get('b')).toBeNull();
  });
});

describe('Worker entry', () => {
  const env = { MCP_SECRET: 's3cret', MCP_READ_ONLY: 'true', SESSIONS: fakeKv() };
  const call = (path: string, body?: unknown) => worker.fetch(
    new Request(`https://tv.example.workers.dev${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    env,
  );

  it('serves the health page from the Worker bindings', async () => {
    const health = await (await call('/')).json();
    expect(health).toMatchObject({ status: 'ok', platform: 'cloudflare-workers', protected: true, readOnly: true });
  });

  it('protects the MCP endpoint with MCP_SECRET from the bindings', async () => {
    expect((await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    const ok = await call('/mcp/s3cret', { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(await ok.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  it('uses the KV namespace for runtime sessions', async () => {
    const res = await call('/mcp/s3cret', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tv_session_status' } });
    const status = JSON.parse((await res.json()).result.content[0].text);
    expect(status).toMatchObject({ signedIn: false, readOnly: true, sessionStore: 'persistent (Cloudflare KV)' });
    expect(env.SESSIONS.get).toHaveBeenCalled();
  });
});
