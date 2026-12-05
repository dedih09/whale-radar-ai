export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  sparkline7d: number[];
  lastUpdated: string | null;
}

export interface Pool {
  address: string;
  name: string;
  dexId: string | null;
  dexName: string | null;
  baseSymbol: string;
  baseName: string;
  baseAddress: string | null;
  quoteSymbol: string;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  priceUsd: number | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  createdAt: string | null;
  volumeUsd: { h1: number | null; h6: number | null; h24: number | null };
  priceChangePct: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  txns24h: { buys: number; sells: number; buyers: number; sellers: number } | null;
}

export interface PoolTrade {
  txHash: string;
  wallet: string;
  kind: 'buy' | 'sell' | string;
  volumeUsd: number;
  blockTimestamp: string;
  poolName: string;
  poolAddress: string;
  baseSymbol: string;
  /** Base token mint; accumulation signals group by this, not symbol. */
  baseAddress?: string | null;
  isAnomalous: boolean;
}

export interface WalletTx {
  signature: string;
  slot: number;
  blockTime: number | null;
  /** On-chain execution error from tx meta / signature info, if the tx failed on-chain. */
  err: unknown;
  solDelta: number | null;
  tokenDeltas: { mint: string; delta: number; decimals: number }[];
  feeLamports: number | null;
  /**
   * Set only when this entry could not be fetched/parsed from RPC (network,
   * rate limit, tx not returned, unsupported version, ...). Distinct from
   * `err`, which means the transaction itself failed on-chain. UI should
   * label these entries (e.g. "history unavailable: <fetchError>") instead
   * of rendering them as empty/zero transactions.
   */
  fetchError?: string;
}

/** A wallet-history entry whose transaction body could not be loaded. */
export type WalletTxErrorEntry = WalletTx & { fetchError: string };

export type Selection =
  | { kind: 'pool'; pool: Pool }
  | { kind: 'coin'; coin: MarketCoin };

export type DataSource = 'coingecko' | 'geckoterminal' | 'solana-rpc';

export interface FetchResult<T> {
  data: T;
  source: DataSource;
  fetchedAt: number;
  stale: boolean;
  error?: string;
  /** True when only part of the requested data could be loaded (see partialErrors). */
  partial?: boolean;
  /** Per-item failures behind a partial result, for UI labeling. */
  partialErrors?: string[];
  /** How many sub-requests failed / were attempted, when partial. */
  failedCount?: number;
  totalCount?: number;
}
