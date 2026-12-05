import type { FetchResult, MarketCoin, Pool, PoolTrade } from '../types';

export type KeyType = 'none' | 'demo' | 'pro';

export interface ApiConfig {
  apiKey: string;
  keyType: KeyType;
}

const cache = new Map<string, { at: number; value: unknown; source: FetchResult<unknown>['source'] }>();
const TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
/** Never sleep longer than this honoring a Retry-After; beyond it, surface the 429. */
const MAX_RETRY_WAIT_MS = 10_000;

export class ApiError extends Error {
  status: number;
  /** Parsed Retry-After in ms, when the server sent one. */
  retryAfterMs?: number;
  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Non-crypto identity hash of an API key (FNV-1a), for cache keys only.
 * Never contains or reveals the raw key; different keys => different cache
 * entries, so switching keys can't serve the previous key's cached data.
 */
export function keyIdentityHash(apiKey: string): string {
  if (!apiKey) return 'none';
  let h = 0x811c9dc5;
  for (let i = 0; i < apiKey.length; i++) {
    h ^= apiKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Cache key scoped to key type + key identity (hash only, never the raw key). */
export function cacheKeyFor(cfg: ApiConfig, scope: string): string {
  return `${scope}:${cfg.keyType}:${keyIdentityHash(cfg.apiKey)}`;
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) to ms. Pure. */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(header);
  if (Number.isFinite(at)) return Math.max(0, at - now);
  return undefined;
}

/** Exponential backoff honoring Retry-After, capped. Pure. */
export function backoffDelayMs(attempt: number, retryAfterMs?: number): number {
  const exponential = 500 * 2 ** attempt;
  return Math.min(MAX_RETRY_WAIT_MS, Math.max(exponential, retryAfterMs ?? 0));
}

function isRetryable(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 429 || e.status >= 500;
  // Network / timeout failures surface as ApiError(0) from fetchJson.
  return e instanceof Error;
}

async function fetchJsonOnce(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: controller.signal });
    text = await res.text();
  } catch (e) {
    if (controller.signal.aborted) {
      throw new ApiError(0, `Request timed out after ${FETCH_TIMEOUT_MS / 1000}s. Check connection and retry.`);
    }
    throw new ApiError(0, `Network error: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try {
      const j = JSON.parse(text);
      msg = j?.status?.error_message || j?.error || msg;
    } catch { /* keep raw */ }
    if (typeof msg !== 'string' || !msg) msg = `HTTP ${res.status}`;
    if (res.status === 429) msg = 'Rate limited (429). Keyless CoinGecko/GeckoTerminal allows ~5 calls/min per IP — showing cached data if available, retry shortly.';
    if (res.status === 401) msg = 'This endpoint requires a CoinGecko API key (401). Add a Demo/Analyst key in Wallet / Settings.';
    throw new ApiError(res.status, msg, parseRetryAfterMs(res.headers.get('retry-after')));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(res.status, 'Malformed (non-JSON) response from data source.');
  }
}

/** fetchJson with bounded retry/backoff on 429 / 5xx / network, honoring Retry-After. */
async function fetchJson(
  url: string,
  headers: Record<string, string> = {},
  retries = 2,
): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchJsonOnce(url, headers);
    } catch (e) {
      lastError = e;
      if (attempt >= retries || !isRetryable(e)) throw e;
      const retryAfterMs = e instanceof ApiError ? e.retryAfterMs : undefined;
      // A Retry-After beyond our cap means retrying now is pointless — surface it.
      if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_WAIT_MS) throw e;
      await sleep(backoffDelayMs(attempt, retryAfterMs));
    }
  }
  throw lastError;
}

interface Loaded<T> {
  data: T;
  source: FetchResult<T>['source'];
  stale?: boolean;
  error?: string;
  partial?: boolean;
  partialErrors?: string[];
  failedCount?: number;
  totalCount?: number;
}

/** Cached fetch: fresh within TTL, stale fallback on error (labeled stale). */
async function cached<T>(
  key: string,
  source: FetchResult<T>['source'],
  loader: () => Promise<T | Loaded<T>>,
  force = false,
): Promise<FetchResult<T>> {
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL_MS) {
    return { data: hit.value as T, source: hit.source, fetchedAt: hit.at, stale: false };
  }
  try {
    const loaded = await loader();
    const isLoaded = loaded !== null && typeof loaded === 'object' && 'data' in (loaded as object) && 'source' in (loaded as object);
    const data = isLoaded ? (loaded as Loaded<T>).data : (loaded as T);
    const meta = isLoaded ? (loaded as Loaded<T>) : null;
    // Don't cache partial results as if complete; a retry should re-attempt the gaps.
    if (!meta?.partial) cache.set(key, { at: Date.now(), value: data, source: meta?.source ?? source });
    return {
      data,
      source: meta?.source ?? source,
      fetchedAt: Date.now(),
      stale: meta?.stale ?? false,
      ...(meta?.error ? { error: meta.error } : {}),
      ...(meta?.partial
        ? {
            partial: true,
            partialErrors: meta.partialErrors,
            failedCount: meta.failedCount,
            totalCount: meta.totalCount,
          }
        : {}),
    };
  } catch (e) {
    if (hit) {
      return {
        data: hit.value as T,
        source: hit.source,
        fetchedAt: hit.at,
        stale: true,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    throw e;
  }
}

function cgBaseFor(keyType: KeyType): string {
  return keyType === 'pro'
    ? 'https://pro-api.coingecko.com/api/v3'
    : 'https://api.coingecko.com/api/v3';
}

function cgBase(cfg: ApiConfig): string {
  return cgBaseFor(cfg.apiKey ? cfg.keyType : 'none');
}

function cgHeadersFor(apiKey: string, keyType: KeyType): Record<string, string> {
  if (!apiKey || keyType === 'none') return {};
  return keyType === 'pro'
    ? { 'x-cg-pro-api-key': apiKey }
    : { 'x-cg-demo-api-key': apiKey };
}

function cgHeaders(cfg: ApiConfig): Record<string, string> {
  return cgHeadersFor(cfg.apiKey, cfg.keyType);
}

/** NaN-safe numeric coercion: anything non-finite / non-numeric becomes null. */
const num = (v: unknown): number | null => {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/,/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const count = (v: unknown): number => {
  const n = num(v);
  return n === null ? 0 : Math.max(0, Math.round(n));
};

/** CoinGecko markets for the Solana ecosystem category (verified live). */
export function fetchSolanaMarkets(cfg: ApiConfig, force = false): Promise<FetchResult<MarketCoin[]>> {
  return cached(cacheKeyFor(cfg, 'markets'), 'coingecko', async () => {
    const url =
      `${cgBase(cfg)}/coins/markets?vs_currency=usd&category=solana-ecosystem` +
      `&order=market_cap_desc&per_page=50&page=1&sparkline=true&price_change_percentage=24h`;
    const raw = await fetchJson(url, cgHeaders(cfg));
    if (!Array.isArray(raw)) throw new ApiError(0, 'Unexpected markets response shape from CoinGecko.');
    return raw.map((c: Record<string, unknown>) => ({
      id: String(c.id ?? ''),
      symbol: String(c.symbol ?? ''),
      name: String(c.name ?? ''),
      image: typeof c.image === 'string' ? c.image : null,
      priceUsd: num(c.current_price),
      marketCapUsd: num(c.market_cap),
      volume24hUsd: num(c.total_volume),
      change24hPct: num(c.price_change_percentage_24h),
      sparkline7d: (((c.sparkline_in_7d as { price?: unknown[] })?.price ?? []) as unknown[])
        .map((n) => num(n))
        .filter((n): n is number => n !== null),
      lastUpdated: typeof c.last_updated === 'string' ? c.last_updated : null,
    }));
  }, force);
}

interface RawPool {
  attributes: Record<string, any>;
  relationships?: Record<string, { data?: { id: string } }>;
}

function parsePools(json: any): Pool[] {
  const included = new Map<string, any>();
  for (const inc of Array.isArray(json?.included) ? json.included : []) {
    if (inc?.id) included.set(inc.id, inc);
  }
  const rows: RawPool[] = Array.isArray(json?.data) ? json.data : [];
  return rows
    .filter((p) => p?.attributes?.address)
    .map((p) => {
      const a = p.attributes;
      const baseId = p.relationships?.base_token?.data?.id;
      const quoteId = p.relationships?.quote_token?.data?.id;
      const dexId = p.relationships?.dex?.data?.id ?? null;
      const base = baseId ? included.get(baseId) : null;
      const quote = quoteId ? included.get(quoteId) : null;
      const dex = dexId ? included.get(dexId) : null;
      const nameParts = String(a.name ?? '').split('/').map((s: string) => s.trim());
      return {
        address: String(a.address),
        name: String(a.name ?? ''),
        dexId,
        dexName: dex?.attributes?.name ?? dexId,
        baseSymbol: base?.attributes?.symbol ?? nameParts[0] ?? '?',
        baseName: base?.attributes?.name ?? nameParts[0] ?? '?',
        baseAddress: base?.attributes?.address ?? null,
        quoteSymbol: quote?.attributes?.symbol ?? nameParts[1] ?? '',
        imageUrl: base?.attributes?.image_url ?? null,
        coingeckoCoinId: base?.attributes?.coingecko_coin_id ?? null,
        priceUsd: num(a.base_token_price_usd),
        reserveUsd: num(a.reserve_in_usd),
        fdvUsd: num(a.fdv_usd),
        marketCapUsd: num(a.market_cap_usd),
        createdAt: a.pool_created_at ?? null,
        volumeUsd: {
          h1: num(a.volume_usd?.h1),
          h6: num(a.volume_usd?.h6),
          h24: num(a.volume_usd?.h24),
        },
        priceChangePct: {
          m5: num(a.price_change_percentage?.m5),
          h1: num(a.price_change_percentage?.h1),
          h6: num(a.price_change_percentage?.h6),
          h24: num(a.price_change_percentage?.h24),
        },
        txns24h: a.transactions?.h24
          ? {
              buys: count(a.transactions.h24.buys),
              sells: count(a.transactions.h24.sells),
              buyers: count(a.transactions.h24.buyers),
              sellers: count(a.transactions.h24.sellers),
            }
          : null,
      } satisfies Pool;
    });
}

/**
 * Onchain pools. With a user key: CoinGecko unified onchain API (Analyst).
 * Keyless: GeckoTerminal direct API (CoinGecko's onchain product) — verified
 * live 2026-12-05: unified trending_pools returns 401 without a key, while
 * api.geckoterminal.com trending/new/trades work keyless.
 * If the unified API rejects a configured key (401/403 — e.g. a Demo key
 * without onchain entitlement), fall back to GeckoTerminal instead of
 * failing the whole screen; the result is labeled source=geckoterminal.
 */
async function onchainFetch(
  cfg: ApiConfig,
  path: string,
): Promise<{ json: unknown; source: FetchResult<unknown>['source'] }> {
  if (cfg.apiKey && cfg.keyType !== 'none') {
    try {
      const json = await fetchJson(`${cgBase(cfg)}/onchain/${path}`, cgHeaders(cfg));
      return { json, source: 'coingecko' };
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 403)) throw e;
      // fall through to GeckoTerminal
    }
  }
  const json = await fetchJson(`https://api.geckoterminal.com/api/v2/${path}`);
  return { json, source: 'geckoterminal' };
}

export function fetchTrendingPools(cfg: ApiConfig, force = false): Promise<FetchResult<Pool[]>> {
  return cached(cacheKeyFor(cfg, 'trending'), 'geckoterminal', async () => {
    const { json, source } = await onchainFetch(
      cfg,
      'networks/solana/trending_pools?include=base_token,quote_token,dex&page=1',
    );
    return { data: parsePools(json), source };
  }, force);
}

export function fetchNewPools(cfg: ApiConfig, force = false): Promise<FetchResult<Pool[]>> {
  return cached(cacheKeyFor(cfg, 'newpools'), 'geckoterminal', async () => {
    const { json, source } = await onchainFetch(
      cfg,
      'networks/solana/new_pools?include=base_token,quote_token,dex&page=1',
    );
    return { data: parsePools(json), source };
  }, force);
}

function parseTrades(json: any, pool: Pool): PoolTrade[] {
  const rows: any[] = Array.isArray(json?.data) ? json.data : [];
  return rows
    .filter((t) => t?.attributes?.tx_hash && t?.attributes?.tx_from_address)
    .map((t) => ({
      txHash: String(t.attributes.tx_hash),
      wallet: String(t.attributes.tx_from_address),
      kind: String(t.attributes.kind ?? ''),
      volumeUsd: num(t.attributes.volume_in_usd) ?? 0,
      blockTimestamp: String(t.attributes.block_timestamp ?? ''),
      poolName: pool.name,
      poolAddress: pool.address,
      baseSymbol: pool.baseSymbol,
      baseAddress: pool.baseAddress,
      isAnomalous: Boolean(t.attributes.is_anomalous),
    }));
}

export function fetchPoolTrades(cfg: ApiConfig, pool: Pool, force = false): Promise<FetchResult<PoolTrade[]>> {
  return cached(cacheKeyFor(cfg, `trades:${pool.address}`), 'geckoterminal', async () => {
    const { json, source } = await onchainFetch(cfg, `networks/solana/pools/${pool.address}/trades`);
    return { data: parseTrades(json, pool), source };
  }, force);
}

export interface PoolTradesCollection {
  trades: PoolTrade[];
  partial: boolean;
  partialErrors: string[];
  failedCount: number;
  totalCount: number;
  stale: boolean;
  source: FetchResult<PoolTrade[]>['source'] | null;
  fetchedAt: number | null;
}

/**
 * Collect trades pool-by-pool: staggered requests, per-pool try/catch with
 * bounded retry/backoff, already-fetched trades are kept when a later pool
 * fails. Pure given fetchOne/sleep — unit tested.
 */
export async function collectPoolTrades(
  pools: Pool[],
  fetchOne: (pool: Pool) => Promise<FetchResult<PoolTrade[]>>,
  opts: {
    staggerMs?: number;
    retries?: number;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<PoolTradesCollection> {
  const staggerMs = opts.staggerMs ?? 350;
  const retries = opts.retries ?? 0;
  const sleepFn = opts.sleepFn ?? sleep;
  const trades: PoolTrade[] = [];
  const partialErrors: string[] = [];
  let failedCount = 0;
  let stale = false;
  let source: PoolTradesCollection['source'] = null;
  let fetchedAt: number | null = null;

  for (let i = 0; i < pools.length; i++) {
    if (i > 0 && staggerMs > 0) await sleepFn(staggerMs);
    const pool = pools[i];
    let lastError: unknown;
    let done = false;
    for (let attempt = 0; attempt <= retries && !done; attempt++) {
      try {
        const result = await fetchOne(pool);
        trades.push(...result.data);
        stale = stale || result.stale;
        source = result.source;
        fetchedAt = result.fetchedAt;
        if (result.error) partialErrors.push(`${pool.name || pool.address}: ${result.error}`);
        done = true;
      } catch (e) {
        lastError = e;
        if (attempt < retries) {
          const retryAfterMs = e instanceof ApiError ? e.retryAfterMs : undefined;
          if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_WAIT_MS) break;
          await sleepFn(backoffDelayMs(attempt, retryAfterMs));
        }
      }
    }
    if (!done) {
      failedCount++;
      partialErrors.push(
        `${pool.name || pool.address}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      );
    }
  }

  return {
    trades,
    partial: failedCount > 0,
    partialErrors,
    failedCount,
    totalCount: pools.length,
    stale,
    source,
    fetchedAt,
  };
}

/**
 * Whale feed: trades from the top trending pools, partial-result tolerant.
 * If some pools fail, returns the trades already fetched with
 * partial=true + partialErrors/failedCount/totalCount for UI labeling.
 * Throws only when trending pools fail, or every pool fetch fails.
 */
export async function fetchWhaleFeed(
  cfg: ApiConfig,
  force = false,
  opts: { poolCount?: number; staggerMs?: number } = {},
): Promise<FetchResult<PoolTrade[]>> {
  const pools = await fetchTrendingPools(cfg, force);
  const top = [...pools.data]
    .sort((a, b) => (b.volumeUsd.h24 ?? 0) - (a.volumeUsd.h24 ?? 0))
    .slice(0, opts.poolCount ?? 3);
  if (top.length === 0) {
    return {
      data: [],
      source: pools.source,
      fetchedAt: pools.fetchedAt,
      stale: pools.stale,
      ...(pools.error ? { error: pools.error } : {}),
    };
  }
  const collected = await collectPoolTrades(
    top,
    // fetchPoolTrades already retries with backoff internally.
    (pool) => fetchPoolTrades(cfg, pool, force),
    { staggerMs: opts.staggerMs ?? 350, retries: 0 },
  );
  if (collected.failedCount === collected.totalCount) {
    throw new ApiError(
      0,
      `Could not load trades from any of the ${collected.totalCount} scanned pools. ${collected.partialErrors[0] ?? ''}`.trim(),
    );
  }
  return {
    data: collected.trades.sort((a, b) => b.volumeUsd - a.volumeUsd),
    source: collected.source ?? pools.source,
    fetchedAt: collected.fetchedAt ?? pools.fetchedAt,
    stale: pools.stale || collected.stale,
    ...(pools.error ? { error: pools.error } : {}),
    ...(collected.partial
      ? {
          partial: true,
          partialErrors: collected.partialErrors,
          failedCount: collected.failedCount,
          totalCount: collected.totalCount,
        }
      : {}),
  };
}

export type ApiKeyValidationStatus =
  | 'valid'
  | 'invalid'
  | 'mismatch'
  | 'rate-limited'
  | 'network-error'
  | 'unknown';

export interface ApiKeyValidation {
  /** True only when the key works as the selected keyType. */
  valid: boolean;
  status: ApiKeyValidationStatus;
  keyType: KeyType;
  /** Set on 'mismatch': the key works as this type instead. */
  suggestedKeyType?: KeyType;
  /** True when the check could not decide (429 / network) — key may still be fine. */
  inconclusive: boolean;
  httpStatus?: number;
  message: string;
}

/** Classify an HTTP status from a key-validation probe. Pure. */
export function classifyKeyValidationStatus(status: number): ApiKeyValidationStatus {
  if (status >= 200 && status < 300) return 'valid';
  if (status === 401 || status === 403) return 'invalid';
  if (status === 429) return 'rate-limited';
  if (status === 0) return 'network-error';
  return 'unknown';
}

type FetchFn = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>;

async function probeKey(
  apiKey: string,
  keyType: KeyType,
  fetchFn: FetchFn,
): Promise<{ status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    // Cheap authenticated endpoint.
    const res = await fetchFn(
      `${cgBaseFor(keyType)}/simple/price?ids=solana&vs_currencies=usd`,
      { headers: { accept: 'application/json', ...cgHeadersFor(apiKey, keyType) }, signal: controller.signal },
    );
    return { status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validate a CoinGecko key against the selected key type before saving.
 * Distinguishes invalid (401/403) from rate-limited / network (inconclusive),
 * and detects demo/pro mismatch by probing the other base on 401/403.
 * Never logs or returns the key itself.
 */
export async function validateApiKey(
  apiKey: string,
  keyType: KeyType,
  opts: { fetchFn?: FetchFn } = {},
): Promise<ApiKeyValidation> {
  const key = apiKey.trim();
  if (!key || keyType === 'none') {
    return {
      valid: false, status: 'invalid', keyType, inconclusive: false,
      message: 'No API key entered.',
    };
  }
  const fetchFn: FetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));

  let first: { status: number };
  try {
    first = await probeKey(key, keyType, fetchFn);
  } catch {
    return {
      valid: false, status: 'network-error', keyType, inconclusive: true,
      message: 'Could not reach CoinGecko to validate the key (network/timeout). The key was not proven invalid — check connection and retry.',
    };
  }

  const classified = classifyKeyValidationStatus(first.status);
  if (classified === 'valid') {
    return {
      valid: true, status: 'valid', keyType, inconclusive: false, httpStatus: first.status,
      message: `Key accepted as a ${keyType === 'pro' ? 'Pro/Analyst' : 'Demo'} key.`,
    };
  }
  if (classified === 'rate-limited') {
    return {
      valid: false, status: 'rate-limited', keyType, inconclusive: true, httpStatus: first.status,
      message: 'CoinGecko rate-limited the validation check (429). The key was not proven invalid — wait a minute and retry.',
    };
  }
  if (classified !== 'invalid') {
    return {
      valid: false, status: 'unknown', keyType, inconclusive: true, httpStatus: first.status,
      message: `CoinGecko returned HTTP ${first.status} while validating. The key was not proven invalid — retry shortly.`,
    };
  }

  // 401/403 as selected type: probe the other type to detect demo/pro mismatch.
  const other: KeyType = keyType === 'pro' ? 'demo' : 'pro';
  try {
    const second = await probeKey(key, other, fetchFn);
    if (classifyKeyValidationStatus(second.status) === 'valid') {
      return {
        valid: false, status: 'mismatch', keyType, suggestedKeyType: other,
        inconclusive: false, httpStatus: first.status,
        message: `This key is not a ${keyType === 'pro' ? 'Pro/Analyst' : 'Demo'} key — CoinGecko accepts it as a ${other === 'pro' ? 'Pro/Analyst' : 'Demo'} key. Switch the key type to ${other === 'pro' ? 'Pro/Analyst' : 'Demo'} and save again.`,
      };
    }
  } catch {
    /* mismatch probe inconclusive; report invalid for the selected type */
  }
  return {
    valid: false, status: 'invalid', keyType, inconclusive: false, httpStatus: first.status,
    message: `CoinGecko rejected this key (HTTP ${first.status}). Check the key was copied completely and matches the selected type.`,
  };
}
