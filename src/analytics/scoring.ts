import type { MarketCoin, Pool, PoolTrade } from '../types';
import { fmtPct, fmtUsd, poolAgeHours } from '../utils/format';

/**
 * Transparent on-device scoring. Every factor is a stated formula over real
 * CoinGecko / GeckoTerminal inputs. Scores are ESTIMATED ANALYTICS produced
 * by this app — not on-chain facts and not financial advice.
 */

export interface ScoreFactor {
  label: string;
  points: number; // contribution toward opportunity (can be negative)
  detail: string;
}

export interface Analysis {
  opportunity: number; // 0..100
  risk: number; // 0..100, higher = riskier
  verdict: string;
  factors: ScoreFactor[];
  riskFlags: string[];
  report: string;
}

/** Finite-number guard: NaN / ±Infinity / null / undefined all become `fallback`. */
const finite = (v: number | null | undefined, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
/** Finite and non-negative (liquidity, volume, market cap, counts…). */
const nonNeg = (v: number | null | undefined): number => Math.max(0, finite(v));
/** Finite price-change percent, bounded so reports/formulas stay sane. */
const pct = (v: number | null | undefined): number =>
  Math.min(100_000, Math.max(-100, finite(v)));

const clamp = (v: number, lo = 0, hi = 100) =>
  Math.min(hi, Math.max(lo, finite(v, lo)));
const logScale = (v: number, lo: number, hi: number) =>
  clamp(((Math.log10(Math.max(finite(v), 1)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) * 100);

const STABLE_SYMBOLS = new Set([
  'USDT', 'USDC', 'DAI', 'USDS', 'USDE', 'PYUSD', 'EURC', 'TUSD', 'FDUSD',
  'USDD', 'GUSD', 'LUSD', 'FRAX', 'USD0', 'USDP', 'BUSD', 'SUSD', 'MIM',
  'USDY', 'USDM', 'AUSD', 'RLUSD', 'EURS', 'EUROC', 'XUSD', 'USDL',
]);
const STABLE_IDS = new Set([
  'tether', 'usd-coin', 'dai', 'ethena-usde', 'paypal-usd', 'true-usd',
  'first-digital-usd', 'frax', 'usdd', 'gemini-dollar', 'liquity-usd',
  'binance-usd', 'paxos-standard', 'sky-dollar', 'euro-coin',
]);
const STABLE_NAME = /stablecoin|usd coin|tether|paypal usd|first digital usd|trueusd|frax dollar|liquity usd|gemini dollar|euro coin/i;

/** Obvious pegged assets (USDT, USDC, DAI, …) — momentum/opportunity model does not apply. */
export function isStablecoinAsset(
  symbol?: string | null,
  name?: string | null,
  id?: string | null,
): boolean {
  const sym = (symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (STABLE_SYMBOLS.has(sym)) return true;
  // Bridged/wrapped variants such as USDCE or USDT0. Capping a look-alike
  // symbol is the safe direction for a verdict.
  if (/^(USDT|USDC|PYUSD|FDUSD|USDE|USDS|EURC)[A-Z0-9]{0,2}$/.test(sym) && sym.length > 4) return true;
  if (id && STABLE_IDS.has(id.toLowerCase())) return true;
  if (name && STABLE_NAME.test(name)) return true;
  return false;
}

const VERDICTS = ['Weak setup', 'Mixed / speculative', 'Constructive', 'Strong setup'] as const;

/**
 * Verdict from opportunity, CAPPED by risk / flag count / asset type.
 * A risk-100 or many-flag asset can never read Constructive/Strong, and a
 * stablecoin can never read Strong (capped at Mixed — pegged assets have no
 * momentum upside for this model to score).
 */
export function verdictFor(
  opportunity: number,
  risk: number,
  flagCount: number,
  opts: { stablecoin?: boolean; severeDump?: boolean } = {},
): string {
  const opp = clamp(opportunity);
  const r = clamp(risk);
  const flags = Math.max(0, Math.floor(finite(flagCount)));
  let rank = opp >= 70 ? 3 : opp >= 55 ? 2 : opp >= 40 ? 1 : 0;
  if (r >= 65 || flags >= 3) rank = Math.min(rank, 2); // no Strong
  if (r >= 75 || flags >= 4) rank = Math.min(rank, 1); // no Constructive
  if (r >= 90 || flags >= 6) rank = Math.min(rank, 0); // Weak only
  if (opts.stablecoin) rank = Math.min(rank, 1);
  if (opts.severeDump) rank = Math.min(rank, 1);
  return VERDICTS[rank];
}

const dedupe = (xs: string[]): string[] => [...new Set(xs)];

export function analyzePool(pool: Pool, now = Date.now()): Analysis {
  const factors: ScoreFactor[] = [];
  const riskFlags: string[] = [];
  const liq = nonNeg(pool.reserveUsd);
  const vol24 = nonNeg(pool.volumeUsd?.h24);
  const vol1 = nonNeg(pool.volumeUsd?.h1);
  const fdv = nonNeg(pool.fdvUsd ?? pool.marketCapUsd);
  const ageH = poolAgeHours(pool.createdAt, now);
  const ch1 = pct(pool.priceChangePct?.h1);
  const ch24 = pct(pool.priceChangePct?.h24);
  const buys = nonNeg(pool.txns24h?.buys);
  const sells = nonNeg(pool.txns24h?.sells);
  const stable = isStablecoinAsset(pool.baseSymbol, pool.baseName, pool.coingeckoCoinId);
  if (stable) {
    riskFlags.push('Stablecoin / pegged asset — verdict capped; momentum upside model does not apply.');
  }

  // Liquidity depth: $10k -> 0, $5M -> 100 (log scale), weight 25
  const liqScore = logScale(liq, 10_000, 5_000_000);
  factors.push({
    label: 'Liquidity depth',
    points: Math.round((liqScore / 100) * 25),
    detail: `Reserve ${fmtUsd(liq)} (log scale $10K→$5M, weight 25)`,
  });
  if (liq > 0 && liq < 25_000) riskFlags.push(`Thin liquidity (${fmtUsd(liq)} reserve) — exits can move price hard.`);
  if (liq === 0) riskFlags.push('No reserve reported by data source.');

  // Volume intensity: 24h volume / liquidity ratio, weight 20
  const volRatio = liq > 0 ? vol24 / liq : 0;
  const volScore = clamp(volRatio * 40); // ratio 2.5x saturates
  factors.push({
    label: 'Volume intensity',
    points: Math.round((volScore / 100) * 20),
    detail: `24h volume ${fmtUsd(vol24)} = ${volRatio.toFixed(2)}× liquidity (saturates at 2.5×, weight 20)`,
  });
  if (volRatio > 8) riskFlags.push('Volume is >8× liquidity — possible wash trading or extreme churn.');

  // Momentum: blend 1h/24h change, capped, weight 20
  const mom = clamp(50 + ch1 * 1.5 + ch24 * 0.35);
  factors.push({
    label: 'Price momentum',
    points: Math.round((mom / 100) * 20),
    detail: `1h ${fmtPct(ch1)}, 24h ${fmtPct(ch24)} (capped blend, weight 20)`,
  });
  if (ch24 > 300) riskFlags.push(`Already +${ch24.toFixed(0)}% in 24h — chasing risk is high.`);
  if (ch1 < -25) riskFlags.push(`Dumping: ${fmtPct(ch1)} in the last hour.`);
  if (ch24 <= -40) riskFlags.push(`Large dump: ${fmtPct(ch24)} in 24h.`);
  const severeDump = ch1 <= -50 || ch24 <= -60;

  // Buy pressure: buys vs sells 24h, weight 15
  const totalTx = buys + sells;
  const buyShare = totalTx > 0 ? buys / totalTx : 0.5;
  factors.push({
    label: 'Buy pressure',
    points: Math.round(buyShare * 15),
    detail: totalTx
      ? `${buys} buys / ${sells} sells in 24h (${(buyShare * 100).toFixed(0)}% buys, weight 15)`
      : 'No 24h transaction split reported (neutral, weight 15)',
  });

  // Maturity: pool age, weight 10 (too new = risky, established = safer)
  const ageScore = ageH == null ? 40 : clamp((Math.log10(ageH + 1) / Math.log10(24 * 30)) * 100);
  factors.push({
    label: 'Pool maturity',
    points: Math.round((ageScore / 100) * 10),
    detail: ageH == null ? 'Pool age unknown (weight 10)' : `Pool age ${ageH < 48 ? `${ageH.toFixed(1)}h` : `${(ageH / 24).toFixed(1)}d`} (log scale to 30d, weight 10)`,
  });
  if (ageH != null && ageH < 2) riskFlags.push('Pool is under 2 hours old — rug/creator-dump risk is highest here.');

  // Valuation sanity: FDV vs liquidity, weight 10
  const fdvLiq = liq > 0 && fdv > 0 ? fdv / liq : null;
  const valScore = fdvLiq == null ? 40 : clamp(100 - Math.max(0, Math.log10(fdvLiq) - 1) * 45);
  factors.push({
    label: 'FDV vs liquidity',
    points: Math.round((valScore / 100) * 10),
    detail: fdvLiq == null
      ? 'FDV/market cap not reported (neutral, weight 10)'
      : `FDV ${fmtUsd(fdv)} is ${fdvLiq.toFixed(1)}× liquidity (penalty above 10×, weight 10)`,
  });
  if (fdvLiq != null && fdvLiq > 100) riskFlags.push(`FDV is ${fdvLiq.toFixed(0)}× liquidity — tiny float can inflate valuation.`);

  // Volume-churn penalty: volume far beyond liquidity / valuation is churn or
  // wash trading, not healthy intensity. Take the worse of the two ratios.
  const volFdv = fdv > 0 ? vol24 / fdv : 0;
  const churnTier = (ratio: number) => (ratio > 8 ? 15 : ratio > 5 ? 10 : ratio > 3 ? 5 : 0);
  const churnPenalty = Math.max(
    churnTier(volRatio),
    volFdv > 3 ? 15 : volFdv > 1 ? 10 : volFdv > 0.5 ? 5 : 0,
  );
  if (volFdv > 1) riskFlags.push(`24h volume ${fmtUsd(vol24)} exceeds FDV/market cap ${fmtUsd(fdv)} — extreme churn.`);
  if (churnPenalty > 0) {
    factors.push({
      label: 'Volume churn penalty',
      points: -churnPenalty,
      detail: `Volume ${volRatio.toFixed(2)}× liquidity, ${volFdv.toFixed(2)}× FDV/market cap — churn/wash-trading penalty`,
    });
  }

  // Volume acceleration flag (unusual activity)
  if (vol1 > 0 && vol24 > 0 && vol1 * 24 > vol24 * 3) {
    riskFlags.push(`Unusual activity: last-hour volume ${fmtUsd(vol1)} annualizes to >3× the 24h pace.`);
  }

  const flags = dedupe(riskFlags);
  const opportunity = clamp(factors.reduce((s, f) => s + finite(f.points), 0));
  let risk = 100 - liqScore * 0.45 - ageScore * 0.25 - valScore * 0.3;
  risk += flags.length * 6;
  risk = clamp(Math.round(finite(risk, 100)));

  const verdict = verdictFor(opportunity, risk, flags.length, { stablecoin: stable, severeDump });

  const report =
    `${pool.baseSymbol} on ${pool.dexName ?? pool.dexId ?? 'unknown DEX'} scores ${opportunity}/100 opportunity ` +
    `and ${risk}/100 risk in Whale Radar's on-device model. Liquidity is ${fmtUsd(liq)} with ${fmtUsd(vol24)} ` +
    `traded in 24h; price moved ${fmtPct(ch1)} in 1h and ${fmtPct(ch24)} in 24h. ` +
    (flags.length ? `Main risks: ${flags.join(' ')} ` : 'No major risk flags triggered by the model. ') +
    'Estimated analytics from CoinGecko/GeckoTerminal market data — not financial advice.';

  return { opportunity, risk, verdict, factors, riskFlags: flags, report };
}

export function analyzeMarketCoin(coin: MarketCoin): Analysis {
  const factors: ScoreFactor[] = [];
  const riskFlags: string[] = [];
  const mcap = nonNeg(coin.marketCapUsd);
  const vol = nonNeg(coin.volume24hUsd);
  const ch = pct(coin.change24hPct);
  const stable = isStablecoinAsset(coin.symbol, coin.name, coin.id);
  if (stable) {
    riskFlags.push('Stablecoin / pegged asset — verdict capped; momentum upside model does not apply.');
  }

  const sizeScore = logScale(mcap, 1_000_000, 10_000_000_000);
  factors.push({ label: 'Market cap', points: Math.round(sizeScore * 0.35), detail: `${fmtUsd(mcap)} (log scale $1M→$10B, weight 35)` });
  const turnover = mcap > 0 ? vol / mcap : 0;
  factors.push({ label: 'Turnover', points: Math.round(clamp(turnover * 250) * 0.3), detail: `24h volume ${fmtUsd(vol)} = ${(turnover * 100).toFixed(1)}% of market cap (weight 30)` });
  const mom = clamp(50 + ch * 2);
  factors.push({ label: '24h momentum', points: Math.round(mom * 0.35), detail: `${fmtPct(ch)} in 24h (capped, weight 35)` });
  if (ch > 80) riskFlags.push(`Already +${ch.toFixed(0)}% in 24h.`);
  if (ch <= -30) riskFlags.push(`Large dump: ${fmtPct(ch)} in 24h.`);
  if (mcap > 0 && mcap < 5_000_000) riskFlags.push('Micro-cap: high volatility and manipulation risk.');
  if (mcap === 0) riskFlags.push('No market cap reported by data source.');
  if (turnover > 1) riskFlags.push('24h volume exceeds market cap — extreme churn.');

  // Volume-churn penalty: turnover far past saturation is churn, not demand.
  const churnPenalty = turnover > 2 ? 20 : turnover > 1 ? 15 : turnover > 0.5 ? 8 : 0;
  if (churnPenalty > 0) {
    factors.push({
      label: 'Volume churn penalty',
      points: -churnPenalty,
      detail: `24h volume is ${turnover.toFixed(2)}× market cap — churn/wash-trading penalty`,
    });
  }

  const flags = dedupe(riskFlags);
  const opportunity = clamp(factors.reduce((s, f) => s + finite(f.points), 0));
  const risk = clamp(Math.round(finite(100 - sizeScore * 0.7 + flags.length * 8, 100)));
  const verdict = verdictFor(opportunity, risk, flags.length, {
    stablecoin: stable,
    severeDump: ch <= -50,
  });
  const report =
    `${coin.name} (${(coin.symbol ?? '').toUpperCase()}) scores ${opportunity}/100 opportunity and ${risk}/100 risk. ` +
    `Market cap ${fmtUsd(mcap)}, 24h volume ${fmtUsd(vol)}, 24h change ${fmtPct(ch)}. ` +
    (flags.length ? `Risks: ${flags.join(' ')} ` : 'No major risk flags triggered. ') +
    'Estimated analytics from CoinGecko market data — not financial advice.';
  return { opportunity, risk, verdict, factors, riskFlags: flags, report };
}

export interface AccumulationSignal {
  wallet: string;
  baseSymbol: string;
  /** Token mint when the trade source provides one; null on current PoolTrade shape. */
  mint: string | null;
  poolAddress: string;
  buyUsd: number;
  sellUsd: number;
  netUsd: number;
  trades: number;
  buyCount: number;
  sellCount: number;
  /** Buy trades / sell trades, capped at 99 so it stays finite with zero sells. */
  buySellRatio: number;
  /** This wallet+token gross USD as a percent of all scanned trade volume. */
  shareOfScannedVolumePct: number;
  /** Minutes since this wallet+token's most recent scanned trade; null if unknown. */
  recencyMinutes: number | null;
  direction: 'accumulating' | 'distributing';
  /**
   * Accumulation Radar score 0..100: pattern strength in its direction.
   * Weights: net USD magnitude 35 (log $100→$250K), repeat dominant-side
   * trades 20 (1 trade = 0, 6+ saturates), dominant-side count share 20,
   * share of scanned volume 15 (10% saturates), recency 10 (≤15m full,
   * decaying to 0 at 24h; unknown timestamp scores 0).
   * Estimated analytics only — a pattern in scanned trades, never a
   * prediction that price will rise.
   */
  score: number;
  factors: ScoreFactor[];
  /** Plain-language explanation with the actual numbers behind the score. */
  why: string;
}

// Current PoolTrade (src/types.ts) carries no mint. Read it defensively so
// grouping switches to the mint automatically once the API layer adds
// baseAddress/mint to trades; until then fall back to poolAddress, which
// still separates same-symbol impostor tokens in different pools.
type TradeWithMint = PoolTrade & {
  baseAddress?: string | null;
  mint?: string | null;
  baseMint?: string | null;
};

const tradeMint = (t: TradeWithMint): string | null => {
  for (const v of [t.baseAddress, t.mint, t.baseMint]) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
};

interface AccumulationAccumulator {
  wallet: string;
  baseSymbol: string;
  mint: string | null;
  poolAddress: string;
  buyUsd: number;
  sellUsd: number;
  trades: number;
  buyCount: number;
  sellCount: number;
  lastTradeMs: number | null;
}

const recencyText = (minutes: number | null): string => {
  if (minutes == null) return 'last trade time unknown';
  if (minutes < 1) return 'last trade under a minute ago';
  if (minutes < 60) return `last trade ${Math.round(minutes)}m ago`;
  if (minutes < 24 * 60) return `last trade ${(minutes / 60).toFixed(1)}h ago`;
  return `last trade ${(minutes / (24 * 60)).toFixed(1)}d ago`;
};

/**
 * Accumulation Radar: group real pool trades by wallet+token mint (pool
 * fallback) and rank the accumulation/distribution pattern per signal.
 * Only trades already fetched are used; the score and `why` text are
 * estimated analytics over that scanned sample, not a price prediction.
 */
export function accumulationSignals(
  trades: PoolTrade[],
  minNetUsd: number,
  now = Date.now(),
): AccumulationSignal[] {
  const minNet = nonNeg(minNetUsd);
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const map = new Map<string, AccumulationAccumulator>();
  let scannedVolumeUsd = 0;
  for (const raw of trades ?? []) {
    const t = raw as TradeWithMint;
    if (!t || typeof t.wallet !== 'string' || !t.wallet) continue;
    if (t.kind !== 'buy' && t.kind !== 'sell') continue;
    const volumeUsd = nonNeg(t.volumeUsd);
    scannedVolumeUsd += volumeUsd;
    const mint = tradeMint(t);
    const poolAddress = typeof t.poolAddress === 'string' ? t.poolAddress : '';
    const baseSymbol = typeof t.baseSymbol === 'string' && t.baseSymbol ? t.baseSymbol : '?';
    // Mint is the identity; symbol alone merges impostor tokens. Pool address
    // is the fallback identity until trades carry a mint.
    const tokenKey = mint ?? (poolAddress || baseSymbol);
    const key = `${t.wallet}|${tokenKey}`;
    const cur = map.get(key) ?? {
      wallet: t.wallet, baseSymbol, mint, poolAddress,
      buyUsd: 0, sellUsd: 0, trades: 0, buyCount: 0, sellCount: 0, lastTradeMs: null,
    };
    if (t.kind === 'buy') { cur.buyUsd += volumeUsd; cur.buyCount++; }
    else { cur.sellUsd += volumeUsd; cur.sellCount++; }
    cur.trades++;
    const ts = typeof t.blockTimestamp === 'string' ? Date.parse(t.blockTimestamp) : NaN;
    if (Number.isFinite(ts)) {
      cur.lastTradeMs = cur.lastTradeMs == null ? ts : Math.max(cur.lastTradeMs, ts);
    }
    map.set(key, cur);
  }

  const signals: AccumulationSignal[] = [];
  for (const a of map.values()) {
    const netUsd = a.buyUsd - a.sellUsd;
    if (!Number.isFinite(netUsd) || Math.abs(netUsd) < minNet) continue;
    const direction: AccumulationSignal['direction'] = netUsd >= 0 ? 'accumulating' : 'distributing';
    const grossUsd = a.buyUsd + a.sellUsd;
    const sharePct = scannedVolumeUsd > 0 ? (grossUsd / scannedVolumeUsd) * 100 : 0;
    const recencyMinutes = a.lastTradeMs == null
      ? null
      : Math.max(0, (nowMs - a.lastTradeMs) / 60_000);
    const dominantCount = direction === 'accumulating' ? a.buyCount : a.sellCount;
    const dominantShare = a.trades > 0 ? dominantCount / a.trades : 0;

    const netPoints = (logScale(Math.abs(netUsd), 100, 250_000) / 100) * 35;
    const repeatPoints = clamp(((dominantCount - 1) / 5) * 100) * 0.2;
    const ratioPoints = clamp((dominantShare - 0.5) * 200) * 0.2;
    const sharePoints = clamp((sharePct / 10) * 100) * 0.15;
    const recencyPoints = recencyMinutes == null
      ? 0
      : clamp(100 - (Math.log10(Math.max(recencyMinutes, 15) / 15) / Math.log10((24 * 60) / 15)) * 100) * 0.1;
    const factors: ScoreFactor[] = [
      { label: 'Net size', points: Math.round(netPoints), detail: `Net ${direction === 'accumulating' ? 'bought' : 'sold'} ${fmtUsd(Math.abs(netUsd))} (log scale $100→$250K, weight 35)` },
      { label: 'Repeat trades', points: Math.round(repeatPoints), detail: `${dominantCount} ${direction === 'accumulating' ? 'buy' : 'sell'} trades (1 = 0 pts, 6+ saturates, weight 20)` },
      { label: 'Count ratio', points: Math.round(ratioPoints), detail: `${a.buyCount} buys / ${a.sellCount} sells (dominant side ${(dominantShare * 100).toFixed(0)}% of trades, weight 20)` },
      { label: 'Volume share', points: Math.round(sharePoints), detail: `${sharePct.toFixed(1)}% of scanned volume ${fmtUsd(scannedVolumeUsd)} (10% saturates, weight 15)` },
      { label: 'Recency', points: Math.round(recencyPoints), detail: `${recencyText(recencyMinutes)} (full ≤15m, decays to 0 at 24h, weight 10)` },
    ];
    const score = Math.round(clamp(netPoints + repeatPoints + ratioPoints + sharePoints + recencyPoints));
    const why =
      `Net ${direction === 'accumulating' ? 'bought' : 'sold'} ${fmtUsd(Math.abs(netUsd))} of ${a.baseSymbol} ` +
      `across ${a.buyCount} buy${a.buyCount === 1 ? '' : 's'} vs ${a.sellCount} sell${a.sellCount === 1 ? '' : 's'} ` +
      `(buys ${fmtUsd(a.buyUsd)}, sells ${fmtUsd(a.sellUsd)}), ` +
      `${sharePct.toFixed(1)}% of scanned volume, ${recencyText(recencyMinutes)}. ` +
      'Estimated analytics from scanned pool trades — a pattern, not a price prediction.';
    signals.push({
      wallet: a.wallet, baseSymbol: a.baseSymbol, mint: a.mint, poolAddress: a.poolAddress,
      buyUsd: a.buyUsd, sellUsd: a.sellUsd, netUsd, trades: a.trades,
      buyCount: a.buyCount, sellCount: a.sellCount,
      buySellRatio: Math.min(99, a.buyCount / Math.max(1, a.sellCount)),
      shareOfScannedVolumePct: sharePct,
      recencyMinutes, direction, score, factors, why,
    });
  }
  // Accumulators first (the radar's question), each group ranked by score,
  // net size as tiebreak.
  return signals.sort((x, y) =>
    (x.direction === y.direction ? 0 : x.direction === 'accumulating' ? -1 : 1) ||
    y.score - x.score ||
    Math.abs(y.netUsd) - Math.abs(x.netUsd));
}

export function unusualFlags(pool: Pool, now = Date.now()): string[] {
  const flags: string[] = [];
  const liq = nonNeg(pool.reserveUsd);
  const vol24 = nonNeg(pool.volumeUsd?.h24);
  const vol1 = nonNeg(pool.volumeUsd?.h1);
  const fdv = nonNeg(pool.fdvUsd ?? pool.marketCapUsd);
  const ageH = poolAgeHours(pool.createdAt, now);
  const ch1 = pct(pool.priceChangePct?.h1);
  const ch24 = pct(pool.priceChangePct?.h24);
  if (liq > 0 && vol24 / liq > 3) flags.push('VOL>3×LIQ');
  if (fdv > 0 && vol24 / fdv > 1) flags.push('VOL>FDV');
  if (vol1 > 0 && vol24 > 0 && vol1 * 24 > vol24 * 3) flags.push('VOL SPIKE');
  if (ch1 > 30) flags.push('+30% 1H');
  if (ch1 < -30) flags.push('-30% 1H');
  if (ch24 <= -40) flags.push('DUMP 24H');
  if (ageH != null && ageH < 6) flags.push('NEW <6H');
  const b = nonNeg(pool.txns24h?.buys);
  const s = nonNeg(pool.txns24h?.sells);
  if (b + s > 100 && b / (b + s) > 0.75) flags.push('BUY PRESSURE');
  return dedupe(flags);
}
