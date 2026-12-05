import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { fetchSolanaMarkets, fetchTrendingPools } from '../api/client';
import { analyzeMarketCoin, analyzePool, unusualFlags } from '../analytics/scoring';
import {
  Badge, C, Card, Chip, EmptyState, ErrorState, Loading, ScorePill, SectionTitle, SourceLine,
  openExternal, styles,
} from '../components/ui';
import { useFetch } from '../components/useFetch';
import { useSettings } from '../store/settings';
import type { FetchResult, MarketCoin, Pool, Selection } from '../types';
import { dedupeBy, finiteOr, fmtPct, fmtUsd, shortAddr, timeAgo } from '../utils/format';

const selectionKey = (s: Selection | null): string =>
  s == null ? 'none' : s.kind === 'pool' ? `pool:${s.pool.address}` : `coin:${s.coin.id}`;

export default function Analyst({ selection, onBrowse, onSelect, onOpenGems }: {
  selection: Selection | null;
  /** Optional tab navigation supplied by App; without it the empty-state
   *  button opens the in-screen picker instead. */
  onBrowse?: () => void;
  /** Lift picker selections to App so tab state stays in sync. */
  onSelect?: (s: Selection) => void;
  onOpenGems?: () => void;
}) {
  const { apiConfig } = useSettings();
  const markets = useFetch((f) => fetchSolanaMarkets(apiConfig, f), [apiConfig.apiKey, apiConfig.keyType]);
  const pools = useFetch((f) => fetchTrendingPools(apiConfig, f), [apiConfig.apiKey, apiConfig.keyType]);
  const [picked, setPicked] = useState<Selection | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [generatedAt, setGeneratedAt] = useState(() => Date.now());
  const [refreshNote, setRefreshNote] = useState('');
  const [linkError, setLinkError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const propKey = selectionKey(selection);
  useEffect(() => {
    // A new selection passed from Radar/Gems wins over a local pick.
    setPicked(null);
    setRefreshNote('');
    setGeneratedAt(Date.now());
  }, [propKey]);

  const effective = picked ?? selection;

  const pick = (s: Selection) => {
    onSelect?.(s);
    setPicked(s);
    setPickerOpen(false);
    setRefreshNote('');
    setGeneratedAt(Date.now());
  };

  const refresh = async () => {
    setRefreshing(true);
    setRefreshNote('');
    try {
      const [m, p] = await Promise.all([markets.refresh(), pools.refresh()]);
      let found = false;
      if (effective?.kind === 'coin' && m) {
        const coin = m.data.find((c) => c.id === effective.coin.id);
        if (coin) { setPicked({ kind: 'coin', coin }); found = true; }
      }
      if (effective?.kind === 'pool' && p) {
        const pool = p.data.find((x) => x.address === effective.pool.address);
        if (pool) { setPicked({ kind: 'pool', pool }); found = true; }
      }
      setGeneratedAt(Date.now());
      setRefreshNote(
        !effective
          ? 'Picker data refreshed.'
          : found
            ? 'Refreshed from the live source lists.'
            : 'Lists refreshed, but this asset is not in the latest top lists — showing the previous snapshot.',
      );
    } finally {
      setRefreshing(false);
    }
  };

  const picker = pickerOpen ? (
    <Picker markets={markets} pools={pools} onPick={pick} />
  ) : null;

  const controls = (
    <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
      <Chip
        label={pickerOpen ? 'Hide token picker' : 'Change token'}
        active={pickerOpen}
        onPress={() => setPickerOpen((v) => !v)}
      />
      <Chip label={refreshing ? 'Refreshing…' : 'Refresh data'} active={false} onPress={refresh} />
    </View>
  );

  if (!effective) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Text style={styles.h1}>AI Analyst</Text>
        <Text style={styles.sub}>
          Transparent on-device scoring over real CoinGecko / GeckoTerminal data. Every factor shows its formula.
        </Text>
        {controls}
        {picker}
        <View style={{ marginTop: 16 }}>
          <EmptyState
            message="Select a token or pool from Radar / Gems, or pick one here, to generate its analysis report."
            actionLabel={onOpenGems ? 'Browse gems' : onBrowse ? 'Browse on Radar' : 'Browse tokens here'}
            onAction={onOpenGems ?? onBrowse ?? (() => setPickerOpen(true))}
          />
        </View>
        {refreshNote ? <Text style={[styles.sub, { marginTop: 8 }]}>{refreshNote}</Text> : null}
      </ScrollView>
    );
  }

  const isPool = effective.kind === 'pool';
  const pool = isPool ? effective.pool : null;
  const coin = !isPool ? effective.coin : null;
  const a = pool ? analyzePool(pool) : analyzeMarketCoin(coin!);
  const flags = pool ? [...new Set(unusualFlags(pool))] : [];
  const sourceResult = pool ? pools.result : markets.result;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>{pool ? pool.name : `${coin!.name} (${coin!.symbol.toUpperCase()})`}</Text>
      <Text style={styles.sub}>
        {pool
          ? `${pool.dexName ?? ''} pool · ${shortAddr(pool.address, 6)}`
          : 'CoinGecko Solana ecosystem market'}
      </Text>
      <Text style={styles.sub}>
        Analysis generated {new Date(generatedAt).toLocaleTimeString()} ({timeAgo(generatedAt)})
        {coin?.lastUpdated ? ` · source last updated ${timeAgo(coin.lastUpdated)}` : ''}
        {pool ? ' · pool snapshot has no source timestamp; Refresh reloads live lists' : ''}
      </Text>
      {sourceResult ? (
        <Text style={styles.sub}>Picker/list data:</Text>
      ) : null}
      {sourceResult ? <SourceLine {...sourceResult} /> : null}
      {controls}
      {picker}
      {refreshNote ? <Text style={[styles.sub, { marginTop: 8 }]}>{refreshNote}</Text> : null}

      <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
        <Card style={{ flex: 1, alignItems: 'center' }}>
          <ScorePill score={a.opportunity} label="OPPORTUNITY*" />
          <Text style={[styles.sub, { marginTop: 6 }]}>{a.verdict}</Text>
        </Card>
        <Card style={{ flex: 1, alignItems: 'center' }}>
          <ScorePill score={a.risk} label="RISK*" invert />
          <Text style={[styles.sub, { marginTop: 6 }]}>{a.risk >= 65 ? 'High risk' : a.risk >= 40 ? 'Moderate risk' : 'Lower risk'}</Text>
        </Card>
      </View>

      {flags.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {flags.map((f) => <Badge key={f} label={f} color={C.amber} />)}
        </View>
      ) : null}

      <SectionTitle title="Market snapshot" sub="Actual data reported by the source." />
      <Card>
        {pool ? (
          <>
            <Row k="Price" v={fmtUsd(pool.priceUsd)} />
            <Row k="Liquidity (reserve)" v={fmtUsd(pool.reserveUsd)} />
            <Row k="Volume 1h / 24h" v={`${fmtUsd(pool.volumeUsd.h1)} / ${fmtUsd(pool.volumeUsd.h24)}`} />
            <Row k="Change 1h / 24h" v={`${fmtPct(pool.priceChangePct.h1)} / ${fmtPct(pool.priceChangePct.h24)}`} />
            <Row k="Market cap / FDV" v={`${fmtUsd(pool.marketCapUsd)} / ${fmtUsd(pool.fdvUsd)}`} />
            <Row k="Txns 24h (buy/sell)" v={pool.txns24h ? `${pool.txns24h.buys} / ${pool.txns24h.sells}` : '—'} />
            <Row k="Pool created" v={pool.createdAt ?? '—'} />
            {pool.baseAddress ? <Row k="Token mint" v={shortAddr(pool.baseAddress, 8)} /> : null}
          </>
        ) : (
          <>
            <Row k="Price" v={fmtUsd(coin!.priceUsd)} />
            <Row k="Market cap" v={fmtUsd(coin!.marketCapUsd)} />
            <Row k="Volume 24h" v={fmtUsd(coin!.volume24hUsd)} />
            <Row k="Change 24h" v={fmtPct(coin!.change24hPct)} />
            <Row k="Source updated" v={coin!.lastUpdated ? `${timeAgo(coin!.lastUpdated)} · ${coin!.lastUpdated}` : '—'} />
          </>
        )}
      </Card>

      <SectionTitle title="Score breakdown*" sub="*Estimated analytics. Points are the exact model contributions." />
      {a.factors.map((f, i) => {
        const negative = f.points < 0;
        return (
          <Card key={`${f.label}-${i}`}>
            <View style={styles.row}>
              <Text style={{ color: C.text, fontWeight: '700' }}>{f.label}</Text>
              <Text style={{ color: negative ? C.red : C.accent, fontWeight: '800' }}>
                {negative ? '' : '+'}{f.points}
              </Text>
            </View>
            <Text style={styles.sub}>{f.detail}</Text>
            <View style={{ height: 6, backgroundColor: C.cardAlt, borderRadius: 3, marginTop: 8 }}>
              <View
                style={{
                  height: 6, borderRadius: 3,
                  backgroundColor: negative ? C.red : C.accent,
                  width: `${Math.min(100, Math.abs(finiteOr(f.points, 0)) * 3)}%`,
                }}
              />
            </View>
          </Card>
        );
      })}

      <SectionTitle title="Risk flags" />
      {a.riskFlags.length === 0 ? (
        <EmptyState message="No risk flags triggered by the model for this asset." />
      ) : (
        a.riskFlags.map((r, i) => (
          <Card key={`${i}-${r}`} style={{ borderColor: C.amber }}>
            <Text style={{ color: C.text, fontSize: 13 }}>⚠ {r}</Text>
          </Card>
        ))
      )}

      <SectionTitle title="Analyst report*" />
      <Card>
        <Text style={{ color: C.text, fontSize: 14, lineHeight: 21 }}>{a.report}</Text>
      </Card>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        {pool ? (
          <Pressable
            style={[styles.btnGhost, { flex: 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Open pool on GeckoTerminal"
            onPress={() => openExternal(
              `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(pool.address)}`,
              setLinkError,
            )}
          >
            <Text style={styles.btnGhostText}>GeckoTerminal ↗</Text>
          </Pressable>
        ) : null}
        {coin || pool?.coingeckoCoinId ? (
          <Pressable
            style={[styles.btnGhost, { flex: 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Open coin on CoinGecko"
            onPress={() => openExternal(
              `https://www.coingecko.com/en/coins/${encodeURIComponent(coin?.id ?? pool!.coingeckoCoinId!)}`,
              setLinkError,
            )}
          >
            <Text style={styles.btnGhostText}>CoinGecko ↗</Text>
          </Pressable>
        ) : null}
        {pool ? (
          <Pressable
            style={[styles.btnGhost, { flex: 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Open pool account on Solscan"
            onPress={() => openExternal(
              `https://solscan.io/account/${encodeURIComponent(pool.address)}`,
              setLinkError,
            )}
          >
            <Text style={styles.btnGhostText}>Solscan ↗</Text>
          </Pressable>
        ) : null}
      </View>
      {linkError ? <Text style={{ color: C.red, fontSize: 12, marginTop: 8 }}>{linkError}</Text> : null}
      <Text style={[styles.sub, { marginTop: 12 }]}>
        Scores and reports are estimated analytics generated on-device from market data. They are not
        on-chain facts and not financial advice. Always verify contract addresses before trading.
      </Text>
    </ScrollView>
  );
}

function Picker({ markets, pools, onPick }: {
  markets: { result: FetchResult<MarketCoin[]> | null; error: string | null; loading: boolean; refresh: () => Promise<unknown> };
  pools: { result: FetchResult<Pool[]> | null; error: string | null; loading: boolean; refresh: () => Promise<unknown> };
  onPick: (s: Selection) => void;
}) {
  const coins = dedupeBy(markets.result?.data ?? [], (c) => c.id)
    .sort((a, b) => finiteOr(b.marketCapUsd, -Infinity) - finiteOr(a.marketCapUsd, -Infinity))
    .slice(0, 10);
  const poolList = dedupeBy(pools.result?.data ?? [], (p) => p.address)
    .sort((a, b) => finiteOr(b.volumeUsd.h24, -Infinity) - finiteOr(a.volumeUsd.h24, -Infinity))
    .slice(0, 10);
  return (
    <View style={{ marginTop: 10 }}>
      <SectionTitle title="Pick a coin" sub="Solana ecosystem markets (stablecoins included; their verdict is capped)." />
      {markets.loading && !markets.result ? <Loading label="Loading coins…" /> : null}
      {markets.error && !markets.result ? <ErrorState message={markets.error} onRetry={() => { markets.refresh(); }} /> : null}
      {coins.map((c) => (
        <Pressable
          key={c.id}
          onPress={() => onPick({ kind: 'coin', coin: c })}
          accessibilityRole="button"
          accessibilityLabel={`Analyze ${c.name}`}
        >
          <Card>
            <View style={styles.row}>
              <Text style={{ color: C.text, fontWeight: '700', flex: 1 }}>
                {c.name} <Text style={styles.sub}>{c.symbol.toUpperCase()}</Text>
              </Text>
              <Text style={styles.sub}>{fmtUsd(c.priceUsd)} · {fmtPct(c.change24hPct)}</Text>
            </View>
          </Card>
        </Pressable>
      ))}
      {markets.result ? <SourceLine {...markets.result} /> : null}

      <SectionTitle title="Pick a pool" sub="Trending Solana pools by 24h volume." />
      {pools.loading && !pools.result ? <Loading label="Loading pools…" /> : null}
      {pools.error && !pools.result ? <ErrorState message={pools.error} onRetry={() => { pools.refresh(); }} /> : null}
      {poolList.map((p) => (
        <Pressable
          key={p.address}
          onPress={() => onPick({ kind: 'pool', pool: p })}
          accessibilityRole="button"
          accessibilityLabel={`Analyze pool ${p.name}`}
        >
          <Card>
            <View style={styles.row}>
              <Text style={{ color: C.text, fontWeight: '700', flex: 1 }}>{p.name}</Text>
              <Text style={styles.sub}>liq {fmtUsd(p.reserveUsd)} · vol {fmtUsd(p.volumeUsd.h24)}</Text>
            </View>
          </Card>
        </Pressable>
      ))}
      {pools.result ? <SourceLine {...pools.result} /> : null}
    </View>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <View style={[styles.row, { paddingVertical: 4 }]}>
      <Text style={styles.sub}>{k}</Text>
      <Text style={{ color: C.text, fontWeight: '600', fontSize: 13 }}>{v}</Text>
    </View>
  );
}
