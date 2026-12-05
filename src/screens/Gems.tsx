import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { fetchNewPools, fetchTrendingPools } from '../api/client';
import { analyzePool, unusualFlags } from '../analytics/scoring';
import {
  Badge, C, Card, Chip, EmptyState, ErrorState, Loading, ScorePill, SectionTitle, SourceLine, styles,
} from '../components/ui';
import { useFetch } from '../components/useFetch';
import { useSettings } from '../store/settings';
import type { Pool, Selection } from '../types';
import { dedupeBy, finiteOr, fmtPct, fmtUsd, poolAgeHours } from '../utils/format';

type SortKey = 'score' | 'volume' | 'liquidity' | 'momentum' | 'newest';

const NEW_POOL_MAX_AGE_H = 48;

export default function Gems({ onSelect }: { onSelect: (s: Selection) => void }) {
  const { apiConfig } = useSettings();
  const [tab, setTab] = useState<'trending' | 'new'>('trending');
  const [sort, setSort] = useState<SortKey>('score');
  const [minLiq, setMinLiq] = useState(0);

  // Lazy: only the active tab fetches. The inactive hook stays disabled
  // (its previous result, if any, is kept for instant switch-back).
  const trending = useFetch(
    (f) => fetchTrendingPools(apiConfig, f),
    [apiConfig.apiKey, apiConfig.keyType],
    { enabled: tab === 'trending' },
  );
  const fresh = useFetch(
    (f) => fetchNewPools(apiConfig, f),
    [apiConfig.apiKey, apiConfig.keyType],
    { enabled: tab === 'new' },
  );
  const active = tab === 'trending' ? trending : fresh;

  const fetched = dedupeBy(active.result?.data ?? [], (p) => p.address);
  // Client-side ≤48h enforcement for the new-pools tab: the endpoint can
  // return older pools, and unknown-age pools cannot be verified as new.
  const inWindow = tab === 'new'
    ? fetched.filter((p) => {
        const ageH = poolAgeHours(p.createdAt);
        return ageH != null && ageH <= NEW_POOL_MAX_AGE_H;
      })
    : fetched;
  const excludedOld = fetched.length - inWindow.length;

  const pools = inWindow
    .filter((p) => finiteOr(p.reserveUsd, 0) >= minLiq)
    .sort((a, b) => {
      switch (sort) {
        case 'volume': return finiteOr(b.volumeUsd.h24, -Infinity) - finiteOr(a.volumeUsd.h24, -Infinity);
        case 'liquidity': return finiteOr(b.reserveUsd, -Infinity) - finiteOr(a.reserveUsd, -Infinity);
        case 'momentum': return finiteOr(b.priceChangePct.h1, -Infinity) - finiteOr(a.priceChangePct.h1, -Infinity);
        case 'newest': {
          const tb = Date.parse(b.createdAt ?? '');
          const ta = Date.parse(a.createdAt ?? '');
          return finiteOr(tb, -Infinity) - finiteOr(ta, -Infinity);
        }
        default: return analyzePool(b).opportunity - analyzePool(a).opportunity;
      }
    });

  const renderPool = (p: Pool) => {
    const a = analyzePool(p);
    const flags = unusualFlags(p);
    const ageH = poolAgeHours(p.createdAt);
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
                {p.dexName ?? ''} · {fmtUsd(p.priceUsd)} · liq {fmtUsd(p.reserveUsd)} · vol24h {fmtUsd(p.volumeUsd.h24)}
              </Text>
              <Text style={styles.sub}>
                mcap {fmtUsd(p.marketCapUsd ?? p.fdvUsd)} · 1h {fmtPct(p.priceChangePct.h1)} · 24h {fmtPct(p.priceChangePct.h24)}
                {ageH != null ? ` · age ${ageH < 48 ? `${ageH.toFixed(1)}h` : `${(ageH / 24).toFixed(0)}d`}` : ''}
              </Text>
              {flags.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {flags.map((f) => <Badge key={f} label={f} color={C.amber} />)}
                </View>
              ) : null}
            </View>
            <View style={{ gap: 6 }}>
              <ScorePill score={a.opportunity} label="OPPORTUNITY*" />
              <ScorePill score={a.risk} label="RISK*" invert />
            </View>
          </View>
        </Card>
      </Pressable>
    );
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={active.refreshing} onRefresh={() => { active.refresh(); }} tintColor={C.accent} />}
    >
      <Text style={styles.h1}>Gem Scanner</Text>
      <Text style={styles.sub}>Emerging Solana DEX pools. Flags use stated formulas (volume/liquidity, spikes, age, buy pressure).</Text>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <Chip label="Trending" active={tab === 'trending'} onPress={() => setTab('trending')} />
        <Chip label="New pools" active={tab === 'new'} onPress={() => setTab('new')} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {(['score', 'volume', 'liquidity', 'momentum', 'newest'] as SortKey[]).map((s) => (
          <Chip
            key={s}
            label={s[0].toUpperCase() + s.slice(1)}
            active={sort === s}
            onPress={() => setSort(s)}
          />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        {[0, 10_000, 50_000, 250_000].map((v) => (
          <Chip
            key={v}
            label={v === 0 ? 'Any liquidity' : `Liq ≥ ${fmtUsd(v)}`}
            active={minLiq === v}
            onPress={() => setMinLiq(v)}
          />
        ))}
      </View>

      <SectionTitle
        title={tab === 'trending' ? 'Trending pools' : 'New pools (≤48h)'}
        sub={tab === 'new' && excludedOld > 0
          ? `${excludedOld} pool(s) older than 48h or with unknown age hidden by the client-side filter.`
          : undefined}
      />
      {active.loading && !active.result ? <Loading label="Scanning pools…" /> : null}
      {active.error && !active.result ? <ErrorState message={active.error} onRetry={active.refresh} /> : null}
      {pools.length === 0 && !active.loading && active.result ? (
        <EmptyState message={tab === 'new'
          ? 'No pools ≤48h old match the liquidity filter.'
          : 'No pools match the liquidity filter.'} />
      ) : null}
      {pools.map(renderPool)}
      {active.result ? <SourceLine {...active.result} /> : null}
      <Text style={[styles.sub, { marginTop: 8 }]}>* Estimated analytics, not financial advice. New pools are high risk.</Text>
    </ScrollView>
  );
}
