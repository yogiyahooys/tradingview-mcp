/**
 * Tiny key/value store used to persist a TradingView session that was set at
 * runtime (tv_set_session / tv_login), so it survives restarts.
 *
 * - On Cloudflare Workers: the `SESSIONS` KV namespace binding (free).
 * - On Node: Upstash Redis REST when UPSTASH_REDIS_REST_URL + _TOKEN are set.
 * - Otherwise: memory, for the life of the process. Set the TV_SESSIONID /
 *   TV_SESSIONID_SIGN secrets for a session that never depends on the store.
 */
export interface KeyValueStore {
  readonly kind: 'kv' | 'redis' | 'memory';
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemoryStore implements KeyValueStore {
  readonly kind = 'memory' as const;
  #map = new Map<string, string>();
  async get(key: string) {
    return this.#map.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.#map.set(key, value);
  }
  async delete(key: string) {
    this.#map.delete(key);
  }
}

/** The subset of a Cloudflare `KVNamespace` binding used here. */
export interface KvNamespaceLike {
  get(key: string, options?: { cacheTtl?: number }): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Cloudflare Workers KV. Reads are cached at the edge for up to 60 s (KV's
 * minimum), and the last value written is also kept in this isolate, so a
 * session saved with tv_set_session is used at once by the same instance.
 */
export class CloudflareKvStore implements KeyValueStore {
  readonly kind = 'kv' as const;
  #local = new Map<string, string | null>();
  constructor(private readonly namespace: KvNamespaceLike) {}
  async get(key: string) {
    if (this.#local.has(key)) return this.#local.get(key) ?? null;
    return this.namespace.get(key, { cacheTtl: 60 });
  }
  async set(key: string, value: string) {
    await this.namespace.put(key, value);
    this.#local.set(key, value);
  }
  async delete(key: string) {
    await this.namespace.delete(key);
    this.#local.set(key, null);
  }
}

export class RedisRestStore implements KeyValueStore {
  readonly kind = 'redis' as const;
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async #command(args: string[]): Promise<unknown> {
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    const data = (await response.json().catch(() => ({}))) as { result?: unknown; error?: string };
    if (!response.ok || data.error) {
      throw new Error(`Session store error: ${data.error ?? `HTTP ${response.status}`}`);
    }
    return data.result;
  }

  async get(key: string) {
    const result = await this.#command(['GET', key]);
    return typeof result === 'string' ? result : null;
  }
  async set(key: string, value: string) {
    await this.#command(['SET', key, value]);
  }
  async delete(key: string) {
    await this.#command(['DEL', key]);
  }
}

export function createStore(url?: string, token?: string): KeyValueStore {
  return url && token ? new RedisRestStore(url, token) : new MemoryStore();
}
