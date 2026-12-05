import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accumulationSignals, analyzeMarketCoin, analyzePool, unusualFlags } from '../.test-build/analytics/scoring.js';
import { parseWalletTx } from '../.test-build/solana/rpc.js';
import { base58Encode, base64Decode, fmtPct, fmtUsd, isSolanaAddress, shortAddr } from '../.test-build/utils/format.js';

const pool = (over = {}) => ({
  address: 'Pool1111111111111111111111111111111111111',
  name: 'TEST / SOL', dexId: 'raydium', dexName: 'Raydium',
  baseSymbol: 'TEST', baseName: 'Test', baseAddress: null, quoteSymbol: 'SOL',
  imageUrl: null, coingeckoCoinId: null, priceUsd: 0.01,
  reserveUsd: 500_000, fdvUsd: 2_000_000, marketCapUsd: 2_000_000,
  createdAt: new Date(Date.now() - 10 * 24 * 3600e3).toISOString(),
  volumeUsd: { h1: 20_000, h6: 100_000, h24: 400_000 },
  priceChangePct: { m5: 0, h1: 5, h6: 10, h24: 20 },
  txns24h: { buys: 600, sells: 400, buyers: 300, sellers: 200 },
  ...over,
});

test('fmtUsd scales', () => {
  assert.equal(fmtUsd(1_500_000), '$1.50M');
  assert.equal(fmtUsd(2_500), '$2.50K');
  assert.equal(fmtUsd(null), '—');
  assert.equal(fmtUsd(0.0000123), '$0.0000123');
});

test('fmtPct sign', () => {
  assert.equal(fmtPct(5.2), '+5.20%');
  assert.equal(fmtPct(-3), '-3.00%');
  assert.equal(fmtPct(null), '—');
});

test('shortAddr + address validation', () => {
  assert.equal(shortAddr('So11111111111111111111111111111111111111112'), 'So11…1112');
  assert.equal(isSolanaAddress('So11111111111111111111111111111111111111112'), true);
  assert.equal(isSolanaAddress('0OIl-invalid'), false);
  assert.equal(isSolanaAddress('short'), false);
});

test('base64 -> base58 roundtrip for wSOL mint bytes', () => {
  // 32 zero bytes except last = 1 encodes to the wSOL mint address pattern check:
  const bytes = new Uint8Array(32); bytes[31] = 1;
  const b64 = Buffer.from(bytes).toString('base64');
  assert.equal(base58Encode(base64Decode(b64)), '11111111111111111111111111111112');
});

test('healthy pool scores higher than thin new pool', () => {
  const good = analyzePool(pool());
  const bad = analyzePool(pool({
    reserveUsd: 5_000, fdvUsd: 5_000_000,
    createdAt: new Date().toISOString(),
    volumeUsd: { h1: 100, h6: 500, h24: 2_000 },
    priceChangePct: { m5: 0, h1: -40, h6: -60, h24: -80 },
    txns24h: { buys: 10, sells: 90, buyers: 5, sellers: 50 },
  }));
  assert.ok(good.opportunity > bad.opportunity, `${good.opportunity} > ${bad.opportunity}`);
  assert.ok(good.risk < bad.risk);
  assert.ok(bad.riskFlags.length >= 2);
  assert.match(good.report, /not financial advice/);
  assert.ok(good.opportunity >= 0 && good.opportunity <= 100);
});

test('unusual flags formulas', () => {
  const flags = unusualFlags(pool({
    reserveUsd: 10_000,
    volumeUsd: { h1: 50_000, h6: 60_000, h24: 70_000 },
    priceChangePct: { m5: 0, h1: 45, h6: 0, h24: 0 },
    createdAt: new Date().toISOString(),
  }));
  assert.ok(flags.includes('VOL>3×LIQ'));
  assert.ok(flags.includes('VOL SPIKE'));
  assert.ok(flags.includes('+30% 1H'));
  assert.ok(flags.includes('NEW <6H'));
});

test('accumulation signals net by wallet', () => {
  const trades = [
    { txHash: 'a', wallet: 'W1', kind: 'buy', volumeUsd: 5000, blockTimestamp: '', poolName: '', poolAddress: '', baseSymbol: 'TEST', isAnomalous: false },
    { txHash: 'b', wallet: 'W1', kind: 'sell', volumeUsd: 1000, blockTimestamp: '', poolName: '', poolAddress: '', baseSymbol: 'TEST', isAnomalous: false },
    { txHash: 'c', wallet: 'W2', kind: 'buy', volumeUsd: 100, blockTimestamp: '', poolName: '', poolAddress: '', baseSymbol: 'TEST', isAnomalous: false },
  ];
  const sig = accumulationSignals(trades, 1000);
  assert.equal(sig.length, 1);
  assert.equal(sig[0].netUsd, 4000);
});

test('market coin analysis bounds', () => {
  const a = analyzeMarketCoin({
    id: 'solana', symbol: 'sol', name: 'Solana', image: null, priceUsd: 100,
    marketCapUsd: 5e10, volume24hUsd: 3e9, change24hPct: 4, sparkline7d: [], lastUpdated: null,
  });
  assert.ok(a.opportunity > 50 && a.opportunity <= 100);
  assert.ok(a.risk < 50);
});

test('parseWalletTx extracts SOL and token deltas', () => {
  const addr = 'Wallet11111111111111111111111111111111111';
  const tx = {
    slot: 123, blockTime: 1700000000,
    transaction: { message: { accountKeys: [{ pubkey: addr }, { pubkey: 'Other' }] } },
    meta: {
      err: null, fee: 5000,
      preBalances: [2_000_000_000, 0], postBalances: [1_500_000_000, 0],
      preTokenBalances: [{ owner: addr, mint: 'MintA', uiTokenAmount: { uiAmount: 10, decimals: 6 } }],
      postTokenBalances: [{ owner: addr, mint: 'MintA', uiTokenAmount: { uiAmount: 25, decimals: 6 } }],
    },
  };
  const parsed = parseWalletTx(tx, addr, 'sig1');
  assert.equal(parsed.solDelta, -0.5);
  assert.deepEqual(parsed.tokenDeltas, [{ mint: 'MintA', delta: 15, decimals: 6 }]);
  assert.equal(parsed.slot, 123);
});

// --- Fixes: wallet history errors/version, address validation, partial whale
// feed, cache-key hashing, API key validation. Importing client.js requires
// src/api/client.ts in the test compile list (see coordinator note).
import {
  buildWalletTxErrorEntry, isValidSolanaAddress, parseTokenHoldings,
  TOKEN_2022_PROGRAM_ID, walletTxRequestParams,
} from '../.test-build/solana/rpc.js';
import {
  backoffDelayMs, cacheKeyFor, classifyKeyValidationStatus, collectPoolTrades,
  keyIdentityHash, parseRetryAfterMs, validateApiKey,
} from '../.test-build/api/client.js';

test('wallet history requests maxSupportedTransactionVersion 1', () => {
  const [sig, params] = walletTxRequestParams('sigX');
  assert.equal(sig, 'sigX');
  assert.equal(params.maxSupportedTransactionVersion, 1);
  assert.equal(params.encoding, 'jsonParsed');
});

test('wallet tx fetch failures surface as labeled error entries, not silent placeholders', () => {
  const entry = buildWalletTxErrorEntry(
    { signature: 'sigY', slot: 42, blockTime: 1700000000, err: null },
    new Error('RPC rate limited (HTTP 429) on getTransaction'),
  );
  assert.equal(entry.signature, 'sigY');
  assert.equal(entry.slot, 42);
  assert.match(entry.fetchError, /429/);
  assert.equal(entry.err, null); // fetch failure is distinct from on-chain failure
  assert.equal(entry.solDelta, null);
  assert.deepEqual(entry.tokenDeltas, []);
});

test('parseWalletTx is NaN-safe for balances and uiAmountString fallback', () => {
  const addr = 'Wallet11111111111111111111111111111111111';
  const parsed = parseWalletTx({
    slot: 'nope', blockTime: NaN,
    transaction: { message: { accountKeys: [{ pubkey: addr }] } },
    meta: {
      err: null, fee: NaN,
      preBalances: [NaN], postBalances: [1_000_000_000],
      preTokenBalances: [],
      postTokenBalances: [{ owner: addr, mint: 'MintBig', uiTokenAmount: { uiAmount: null, uiAmountString: '123.5', decimals: 6 } }],
    },
  }, addr, 'sigZ');
  assert.equal(parsed.solDelta, null);
  assert.equal(parsed.feeLamports, null);
  assert.equal(parsed.slot, 0);
  assert.equal(parsed.blockTime, null);
  assert.deepEqual(parsed.tokenDeltas, [{ mint: 'MintBig', delta: 123.5, decimals: 6 }]);
});

test('isValidSolanaAddress requires exactly 32 decoded bytes', () => {
  assert.equal(isValidSolanaAddress('So11111111111111111111111111111111111111112'), true);
  assert.equal(isValidSolanaAddress('11111111111111111111111111111111'), true); // 32 zero bytes
  assert.equal(isValidSolanaAddress('1111111111111111111111111111111'), false); // 31 bytes
  assert.equal(isValidSolanaAddress('111111111111111111111111111111111'), false); // 33 bytes
  assert.equal(isValidSolanaAddress('0OIl-invalid'), false);
  assert.equal(isValidSolanaAddress(''), false);
  // 44 base58 chars can still decode to more than 32 bytes:
  assert.equal(isValidSolanaAddress('z'.repeat(44)), false);
});

test('parseTokenHoldings handles Token-2022 rows and uiAmountString', () => {
  const holdings = parseTokenHoldings([
    { account: { data: { parsed: { info: { mint: 'MintA', tokenAmount: { uiAmount: 5, decimals: 6 } } } } } },
    { account: { data: { parsed: { info: { mint: 'MintB', tokenAmount: { uiAmount: null, uiAmountString: '7.25', decimals: 9 } } } } } },
    { account: { data: { parsed: { info: { mint: 'MintZero', tokenAmount: { uiAmount: 0, decimals: 6 } } } } } },
    { account: { data: { parsed: { info: { mint: 'MintNaN', tokenAmount: { uiAmount: NaN, uiAmountString: 'x', decimals: 6 } } } } } },
  ], TOKEN_2022_PROGRAM_ID);
  assert.deepEqual(holdings.map((h) => [h.mint, h.amount, h.programId]), [
    ['MintA', 5, TOKEN_2022_PROGRAM_ID],
    ['MintB', 7.25, TOKEN_2022_PROGRAM_ID],
  ]);
  assert.deepEqual(parseTokenHoldings(null), []);
});

test('cache key hash never contains the raw key and separates keys', () => {
  const secret = 'CG-SECRET-KEY-abcdef123456';
  const key = cacheKeyFor({ apiKey: secret, keyType: 'demo' }, 'markets');
  assert.ok(!key.includes(secret));
  assert.ok(!keyIdentityHash(secret).includes(secret));
  assert.notEqual(
    cacheKeyFor({ apiKey: secret, keyType: 'demo' }, 'markets'),
    cacheKeyFor({ apiKey: 'other-key', keyType: 'demo' }, 'markets'),
  );
  assert.equal(keyIdentityHash(''), 'none');
  assert.equal(
    cacheKeyFor({ apiKey: secret, keyType: 'demo' }, 'markets'),
    cacheKeyFor({ apiKey: secret, keyType: 'demo' }, 'markets'),
  );
});

test('retry-after parsing and backoff honor the header, capped', () => {
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs(null), undefined);
  assert.equal(parseRetryAfterMs('garbage'), undefined);
  assert.equal(backoffDelayMs(0, 3000), 3000);
  assert.equal(backoffDelayMs(0, 999_000), 10_000);
  assert.ok(backoffDelayMs(2) > backoffDelayMs(0));
});

const fakePool = (name) => ({ ...pool(), name, address: `Addr${name}` });
const fakeTrade = (poolName) => ({
  txHash: `tx-${poolName}`, wallet: 'W', kind: 'buy', volumeUsd: 10,
  blockTimestamp: '', poolName, poolAddress: '', baseSymbol: 'TEST', isAnomalous: false,
});

test('collectPoolTrades keeps fetched trades when a later pool fails (partial)', async () => {
  const pools = [fakePool('A'), fakePool('B'), fakePool('C')];
  const sleeps = [];
  const result = await collectPoolTrades(pools, async (p) => {
    if (p.name === 'B') throw new Error('Rate limited (429)');
    return { data: [fakeTrade(p.name)], source: 'geckoterminal', fetchedAt: 1, stale: false };
  }, { staggerMs: 350, sleepFn: async (ms) => { sleeps.push(ms); } });
  assert.equal(result.trades.length, 2);
  assert.equal(result.partial, true);
  assert.equal(result.failedCount, 1);
  assert.equal(result.totalCount, 3);
  assert.match(result.partialErrors[0], /B: Rate limited/);
  assert.deepEqual(sleeps, [350, 350]); // staggered between pools, not before the first
});

test('collectPoolTrades retries a transient pool failure with backoff', async () => {
  let attempts = 0;
  const result = await collectPoolTrades([fakePool('A')], async (p) => {
    attempts++;
    if (attempts === 1) throw new Error('Rate limited (429)');
    return { data: [fakeTrade(p.name)], source: 'geckoterminal', fetchedAt: 1, stale: false };
  }, { staggerMs: 0, retries: 1, sleepFn: async () => {} });
  assert.equal(attempts, 2);
  assert.equal(result.partial, false);
  assert.equal(result.trades.length, 1);
});

test('key validation classification distinguishes invalid vs inconclusive', () => {
  assert.equal(classifyKeyValidationStatus(200), 'valid');
  assert.equal(classifyKeyValidationStatus(401), 'invalid');
  assert.equal(classifyKeyValidationStatus(403), 'invalid');
  assert.equal(classifyKeyValidationStatus(429), 'rate-limited');
  assert.equal(classifyKeyValidationStatus(500), 'unknown');
});

test('validateApiKey detects demo/pro mismatch via the other base', async () => {
  const seen = [];
  const result = await validateApiKey('some-key', 'pro', {
    fetchFn: async (url) => {
      seen.push(url);
      return { status: url.startsWith('https://pro-api.') ? 401 : 200 };
    },
  });
  assert.equal(result.valid, false);
  assert.equal(result.status, 'mismatch');
  assert.equal(result.suggestedKeyType, 'demo');
  assert.equal(seen.length, 2);
});

test('validateApiKey: 429 and network errors are inconclusive, not invalid', async () => {
  const limited = await validateApiKey('some-key', 'demo', {
    fetchFn: async () => ({ status: 429 }),
  });
  assert.equal(limited.status, 'rate-limited');
  assert.equal(limited.inconclusive, true);
  const offline = await validateApiKey('some-key', 'demo', {
    fetchFn: async () => { throw new Error('offline'); },
  });
  assert.equal(offline.status, 'network-error');
  assert.equal(offline.inconclusive, true);
  const rejected = await validateApiKey('some-key', 'demo', {
    fetchFn: async () => ({ status: 401 }),
  });
  assert.equal(rejected.status, 'invalid');
  assert.equal(rejected.inconclusive, false);
});
