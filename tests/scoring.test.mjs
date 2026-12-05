import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accumulationSignals,
  analyzeMarketCoin,
  analyzePool,
  isStablecoinAsset,
  unusualFlags,
  verdictFor,
} from '../.test-build/analytics/scoring.js';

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

const coin = (over = {}) => ({
  id: 'test-coin', symbol: 'test', name: 'Test Coin', image: null, priceUsd: 1,
  marketCapUsd: 5e9, volume24hUsd: 5e8, change24hPct: 5, sparkline7d: [],
  lastUpdated: null,
  ...over,
});

const trade = (over = {}) => ({
  txHash: 'tx', wallet: 'W1', kind: 'buy', volumeUsd: 5000, blockTimestamp: '',
  poolName: 'TEST / SOL', poolAddress: 'PoolA', baseSymbol: 'TEST',
  isAnomalous: false,
  ...over,
});

test('verdict caps: risk 100 / many flags cannot be Constructive or Strong', () => {
  assert.equal(verdictFor(95, 100, 0), 'Weak setup');
  assert.notEqual(verdictFor(95, 80, 0), 'Constructive');
  assert.notEqual(verdictFor(95, 80, 0), 'Strong setup');
  assert.equal(verdictFor(95, 50, 5), 'Mixed / speculative');
  assert.equal(verdictFor(95, 50, 6), 'Weak setup');
  assert.equal(verdictFor(95, 66, 0), 'Constructive'); // no Strong at elevated risk
  assert.equal(verdictFor(95, 20, 0), 'Strong setup'); // uncapped when clean
  assert.equal(verdictFor(95, 20, 0, { stablecoin: true }), 'Mixed / speculative');
});

test('high-opportunity but flag-heavy pool verdict is capped', () => {
  const a = analyzePool(pool({
    reserveUsd: 500_000, fdvUsd: 100_000_000, marketCapUsd: 100_000_000,
    createdAt: new Date(Date.now() - 3600e3).toISOString(), // 1h old
    volumeUsd: { h1: 2_000_000, h6: 5_000_000, h24: 10_000_000 }, // 20x liquidity
    priceChangePct: { m5: 0, h1: -30, h6: 0, h24: 400 },
    txns24h: { buys: 900, sells: 100, buyers: 450, sellers: 50 },
  }));
  assert.ok(a.riskFlags.length >= 4, `flags: ${a.riskFlags.join(' | ')}`);
  assert.notEqual(a.verdict, 'Constructive');
  assert.notEqual(a.verdict, 'Strong setup');
});

test('stablecoins cannot be Strong setup (market coin and pool)', () => {
  const usdt = analyzeMarketCoin(coin({
    id: 'tether', symbol: 'usdt', name: 'Tether',
    marketCapUsd: 1.8e11, volume24hUsd: 6e10, change24hPct: 0.01,
  }));
  assert.notEqual(usdt.verdict, 'Strong setup');
  assert.notEqual(usdt.verdict, 'Constructive');
  assert.ok(usdt.riskFlags.some((f) => /stablecoin/i.test(f)));

  const usdcPool = analyzePool(pool({
    baseSymbol: 'USDC', baseName: 'USD Coin', coingeckoCoinId: 'usd-coin',
    reserveUsd: 50_000_000, fdvUsd: 60_000_000, marketCapUsd: 60_000_000,
    createdAt: new Date(Date.now() - 365 * 24 * 3600e3).toISOString(),
    volumeUsd: { h1: 5_000_000, h6: 20_000_000, h24: 80_000_000 },
    priceChangePct: { m5: 0, h1: 0, h6: 0, h24: 0 },
    txns24h: { buys: 5000, sells: 1000, buyers: 2000, sellers: 500 },
  }));
  assert.notEqual(usdcPool.verdict, 'Strong setup');
  assert.notEqual(usdcPool.verdict, 'Constructive');

  assert.equal(isStablecoinAsset('USDT'), true);
  assert.equal(isStablecoinAsset('usdc.e'), true);
  assert.equal(isStablecoinAsset('DAI', 'Dai Stablecoin'), true);
  assert.equal(isStablecoinAsset('SOL', 'Solana', 'solana'), false);
  assert.equal(isStablecoinAsset('BONK', 'Bonk'), false);
});

test('large dumps are flagged', () => {
  const p = analyzePool(pool({ priceChangePct: { m5: 0, h1: -5, h6: -30, h24: -65 } }));
  assert.ok(p.riskFlags.some((f) => /large dump/i.test(f)), p.riskFlags.join(' | '));
  assert.notEqual(p.verdict, 'Strong setup');
  const c = analyzeMarketCoin(coin({ change24hPct: -55 }));
  assert.ok(c.riskFlags.some((f) => /large dump/i.test(f)));
  assert.ok(unusualFlags(pool({ priceChangePct: { m5: 0, h1: 0, h6: 0, h24: -50 } })).includes('DUMP 24H'));
});

test('volume churn penalty: volume >> liquidity / market cap', () => {
  const churny = analyzePool(pool({
    volumeUsd: { h1: 500_000, h6: 2_000_000, h24: 10_000_000 }, // 20x liquidity, 5x FDV
  }));
  const penalty = churny.factors.find((f) => f.label === 'Volume churn penalty');
  assert.ok(penalty && penalty.points < 0, JSON.stringify(churny.factors));
  const calm = analyzePool(pool());
  assert.ok(churny.opportunity < calm.opportunity + 20); // churn does not inflate freely
  assert.ok(churny.riskFlags.some((f) => /churn/i.test(f)));

  const churnCoin = analyzeMarketCoin(coin({ marketCapUsd: 1e8, volume24hUsd: 3e8 }));
  const coinPenalty = churnCoin.factors.find((f) => f.label === 'Volume churn penalty');
  assert.ok(coinPenalty && coinPenalty.points < 0);
  assert.ok(churnCoin.riskFlags.some((f) => /exceeds market cap/i.test(f)));
});

test('accumulation grouped by mint, not symbol', () => {
  const sig = accumulationSignals([
    trade({ txHash: 'a', baseAddress: 'MintReal111', volumeUsd: 5000 }),
    trade({ txHash: 'b', baseAddress: 'MintFake222', poolAddress: 'PoolB', volumeUsd: 4000 }),
    // Same mint in another pool merges with the first, despite pool change.
    trade({ txHash: 'c', baseAddress: 'MintReal111', poolAddress: 'PoolC', kind: 'sell', volumeUsd: 1000 }),
  ], 1000);
  assert.equal(sig.length, 2);
  const real = sig.find((s) => s.mint === 'MintReal111');
  const fake = sig.find((s) => s.mint === 'MintFake222');
  assert.equal(real.netUsd, 4000);
  assert.equal(real.trades, 2);
  assert.equal(fake.netUsd, 4000);
});

test('accumulation falls back to pool identity when trades carry no mint', () => {
  const sig = accumulationSignals([
    trade({ txHash: 'a', poolAddress: 'PoolA', volumeUsd: 5000 }),
    trade({ txHash: 'b', poolAddress: 'PoolB', volumeUsd: 3000 }), // same symbol, other pool
  ], 1000);
  assert.equal(sig.length, 2);
  assert.ok(sig.every((s) => s.mint === null));
});

test('NaN / Infinity guards in scoring', () => {
  const bad = analyzePool(pool({
    reserveUsd: NaN, fdvUsd: Infinity, marketCapUsd: -Infinity,
    volumeUsd: { h1: NaN, h6: Infinity, h24: NaN },
    priceChangePct: { m5: NaN, h1: Infinity, h6: NaN, h24: -Infinity },
    txns24h: { buys: NaN, sells: Infinity, buyers: 0, sellers: 0 },
    createdAt: 'not-a-date',
  }));
  for (const v of [bad.opportunity, bad.risk]) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, String(v));
  }
  assert.ok(bad.factors.every((f) => Number.isFinite(f.points)));
  assert.doesNotMatch(bad.report, /NaN|Infinity/);

  const badCoin = analyzeMarketCoin(coin({
    marketCapUsd: NaN, volume24hUsd: Infinity, change24hPct: NaN,
  }));
  assert.ok(Number.isFinite(badCoin.opportunity) && Number.isFinite(badCoin.risk));
  assert.doesNotMatch(badCoin.report, /NaN|Infinity/);

  assert.deepEqual(unusualFlags(pool({
    reserveUsd: NaN,
    volumeUsd: { h1: NaN, h6: NaN, h24: Infinity },
    priceChangePct: { m5: NaN, h1: NaN, h6: NaN, h24: NaN },
    txns24h: null,
  })), []);

  const sig = accumulationSignals([
    trade({ volumeUsd: NaN }),
    trade({ txHash: 'b', volumeUsd: Infinity }),
    trade({ txHash: 'c', volumeUsd: 2000 }),
  ], NaN);
  assert.ok(sig.every((s) => Number.isFinite(s.netUsd)));
});

test('report spacing: sentences are separated', () => {
  const flagged = analyzePool(pool({ reserveUsd: 1000 }));
  assert.ok(flagged.riskFlags.length > 0);
  assert.doesNotMatch(flagged.report, /[^\s]\.Estimated/);
  assert.match(flagged.report, /\. Estimated analytics/);
  const flaggedCoin = analyzeMarketCoin(coin({ marketCapUsd: 1_000_000 }));
  assert.doesNotMatch(flaggedCoin.report, /[^\s]\.Estimated/);
});
