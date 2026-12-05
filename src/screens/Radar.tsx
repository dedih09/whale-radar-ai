import React, { useState } from 'react';
import { Image, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { fetchSolanaMarkets, fetchTrendingPools } from '../api/client';
import { analyzePool } from '../analytics/scoring';
import {
  Badge, C, Card, Chip, EmptyState, ErrorState, Loading, Pct, ScorePill, SectionTitle,
  SourceLine, SparkBars, styles,
} from '../components/ui';
import { useFetch } from '../components/useFetch';
import { useSettings } from '../store/settings';
import type { Selection } from '../types';
import { dedupeBy, finiteOr, fmtUsd } from '../utils/format';

const STABLES = new Set(['usdt', 'usdc', 'dai', 'usds', 'usde', 'pyusd', 'eurc']);

export default function Radar({ onSelect }: { onSelect: (s: Selection) => void }) {
  const { apiConfig, settings, update } = useSettings();
  const [view, setView] = useState<'all' | 'watchlist'>('all');
  const markets = useFetch((f) => fetchSolanaMarkets(apiConfig, f), [apiConfig.apiKey, apiConfig.keyType]);
  const pools = useFetch((f) => fetchTrendingPools(apiConfig, f), [apiConfig.apiKey, apiConfig.keyType]);

  const allCoins = dedupeBy(markets.result?.data ?? [], (c) => c.id);
  const coins = allCoins.filter((c) => !STABLES.has(c.symbol.toLowerCase()));
  const sol = allCoins.find((c) => c.id === 'solana');
  const totalMcap = coins.reduce((s, c) => s + finiteOr(c.marketCapUsd, 0), 0);
  const totalVol = coins.reduce((s, c) => s + finiteOr(c.volume24hUsd, 0), 0);
  const watchlist = allCoins.filter((c) => settings.watchlistCoins.includes(c.id));
  const movers = view === 'watchlist'
    ? [...watchlist].sort((a, b) => finiteOr(b.change24hPct, -Infinity) - finiteOr(a.change24hPct, -Infinity))
    : [...coins]
        .sort((a, b) => finiteOr(b.change24hPct, -Infinity) - finiteOr(a.change24hPct, -Infinity))
        .slice(0, 5);
  const topPools = dedupeBy(pools.result?.data ?? [], (p) => p.address)
    .sort((a, b) => finiteOr(b.volumeUsd.h24, -Infinity) - finiteOr(a.volumeUsd.h24, -Infinity))
    .slice(0, 5);

  const toggleWatch = (id: string) => {
    const cur = settings.watchlistCoins;
    update({ watchlistCoins: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] }).catch(() => {});
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={markets.refreshing || pools.refreshing}
          onRefresh={() => { markets.refresh(); pools.refresh(); }}
          tintColor={C.accent}
        />
      }
    >
      <Text style={styles.h1}>🐋 Whale Radar AI</Text>
      <Text style={styles.sub}>Solana market + onchain intelligence · CoinGecko core data</Text>

      {markets.loading && !markets.result ? <Loading /> : null}
      {markets.error && !markets.result ? <ErrorState message={markets.error} onRetry={markets.refresh} /> : null}

      {markets.result ? (
        <>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
            <Card style={{ flex: 1 }}>
              <Text style={styles.sub}>SOL price</Text>
              <Text style={{ color: C.text, fontSize: 20, fontWeight: '800' }}>{fmtUsd(sol?.priceUsd)}</Text>
              <Pct v={sol?.change24hPct ?? null} />
            </Card>
            <Card style={{ flex: 1 }}>
              <Text style={styles.sub}>Solana eco mcap (top 50)</Text>
              <Text style={{ color: C.text, fontSize: 20, fontWeight: '800' }}>{fmtUsd(totalMcap)}</Text>
              <Text style={styles.sub}>24h vol {fmtUsd(totalVol)}</Text>
            </Card>
          </View>
          <SourceLine {...markets.result} />
        </>
      ) : null}

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
        <Chip label="All movers" active={view === 'all'} onPress={() => setView('all')} />
        <Chip
          label={`★ Watchlist (${settings.watchlistCoins.length})`}
          active={view === 'watchlist'}
          onPress={() => setView('watchlist')}
        />
      </View>

      <SectionTitle
        title={view === 'watchlist' ? 'Watchlist' : 'Top movers · Solana ecosystem'}
        sub={view === 'watchlist'
          ? 'Your starred coins from the Solana ecosystem top 50. Tap ★ to remove, tap row for AI analysis.'
          : 'CoinGecko markets, stablecoins excluded. Tap ☆ to watchlist, tap row for AI analysis.'}
      />
      {movers.length === 0 && !markets.loading ? (
        <EmptyState
          message={view === 'watchlist'
            ? settings.watchlistCoins.length === 0
              ? 'Watchlist is empty. Tap ☆ on any coin to add it here.'
              : 'None of your watchlisted coins are in the current Solana ecosystem top 50.'
            : 'No market data yet. Pull to refresh.'}
          actionLabel={view === 'watchlist' ? 'Show all movers' : undefined}
          onAction={view === 'watchlist' ? () => setView('all') : undefined}
        />
      ) : null}
      {movers.map((c) => {
        const watched = settings.watchlistCoins.includes(c.id);
        return (
          <Pressable
            key={c.id}
            onPress={() => onSelect({ kind: 'coin', coin: c })}
            accessibilityRole="button"
            accessibilityLabel={`Analyze ${c.name}`}
          >
            <Card>
              <View style={styles.row}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                  {c.image ? <Image source={{ uri: c.image }} style={{ width: 32, height: 32, borderRadius: 16 }} /> : null}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: C.text, fontWeight: '700' }}>{c.name}</Text>
                    <Text numberOfLines={1} style={styles.sub}>{c.symbol.toUpperCase()} · mcap {fmtUsd(c.marketCapUsd)}</Text>
                  </View>
                </View>
                <SparkBars data={c.sparkline7d} />
                <View style={{ alignItems: 'flex-end', marginLeft: 10 }}>
                  <Text style={{ color: C.text, fontWeight: '700' }}>{fmtUsd(c.priceUsd)}</Text>
                  <Pct v={c.change24hPct} />
                </View>
                <Pressable
                  onPress={() => toggleWatch(c.id)}
                  hitSlop={10}
                  style={{ marginLeft: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={watched ? `Remove ${c.name} from watchlist` : `Add ${c.name} to watchlist`}
                  accessibilityState={{ selected: watched }}
                >
                  <Text style={{ fontSize: 18, color: watched ? C.amber : C.muted }}>
                    {watched ? '★' : '☆'}
                  </Text>
                </Pressable>
              </View>
            </Card>
          </Pressable>
        );
      })}

      <SectionTitle title="Trending Solana pools" sub="Onchain DEX pools ranked by 24h volume. Score = estimated analytics." />
      {pools.loading && !pools.result ? <Loading label="Loading onchain pools…" /> : null}
      {pools.error && !pools.result ? <ErrorState message={pools.error} onRetry={pools.refresh} /> : null}
      {topPools.map((p) => {
        const a = analyzePool(p);
        return (
          <Pressable
            key={p.address}
            onPress={() => onSelect({ kind: 'pool', pool: p })}
            accessibilityRole="button"
            accessibilityLabel={`Analyze pool ${p.name}`}
          >
            <Card>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: C.text, fontWeight: '700' }}>{p.name}</Text>
                  <Text style={styles.sub}>
                    {p.dexName ?? ''} · liq {fmtUsd(p.reserveUsd)} · vol24h {fmtUsd(p.volumeUsd.h24)}
                  </Text>
                  <View style={{ flexDirection: 'row' }}>
                    <Badge label={`1H ${p.priceChangePct.h1?.toFixed(1) ?? '—'}%`} color={finiteOr(p.priceChangePct.h1, 0) >= 0 ? C.green : C.red} />
                    <Badge label={`24H ${p.priceChangePct.h24?.toFixed(1) ?? '—'}%`} color={finiteOr(p.priceChangePct.h24, 0) >= 0 ? C.green : C.red} />
                  </View>
                </View>
                <ScorePill score={a.opportunity} label="OPPORTUNITY*" />
              </View>
            </Card>
          </Pressable>
        );
      })}
      {pools.result ? <SourceLine {...pools.result} /> : null}
      <Text style={[styles.sub, { marginTop: 8 }]}>* Scores are estimated analytics from real market data, not financial advice.</Text>
    </ScrollView>
  );
}
