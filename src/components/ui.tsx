import React from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { fmtPct, timeAgo } from '../utils/format';

/** Open an external URL, swallowing/reporting failures instead of crashing. */
export function openExternal(url: string, onError?: (message: string) => void): void {
  Linking.openURL(url).catch((e) => {
    onError?.(e instanceof Error ? e.message : 'Could not open link.');
  });
}

export const C = {
  bg: '#070B14',
  card: '#0E1626',
  cardAlt: '#121E33',
  border: '#1E2C47',
  text: '#E8EEF9',
  muted: '#8FA3C4',
  accent: '#22D3EE',
  violet: '#8B5CF6',
  green: '#34D399',
  red: '#F87171',
  amber: '#FBBF24',
};

export function Card({ children, style }: { children: React.ReactNode; style?: object }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <View style={{ marginTop: 18, marginBottom: 8 }}>
      <Text style={styles.section}>{title}</Text>
      {sub ? <Text style={styles.sub}>{sub}</Text> : null}
    </View>
  );
}

export function Badge({ label, color = C.accent }: { label: string; color?: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

export function Pct({ v }: { v: number | null }) {
  const color = v == null || !Number.isFinite(v) ? C.muted : v >= 0 ? C.green : C.red;
  return <Text style={{ color, fontWeight: '700', fontSize: 13 }}>{fmtPct(v)}</Text>;
}

/**
 * Score pill. Opportunity: high = green. Risk (`invert`, or a RISK label):
 * high = red/dangerous, low = green — never reuse opportunity colors for risk.
 */
export function ScorePill({ score, label, invert }: { score: number; label: string; invert?: boolean }) {
  const isRisk = invert ?? /risk/i.test(label);
  const safe = Number.isFinite(score) ? Math.round(score) : null;
  const color = safe == null
    ? C.muted
    : isRisk
      ? safe >= 65 ? C.red : safe >= 40 ? C.amber : C.green
      : safe >= 65 ? C.green : safe >= 45 ? C.amber : C.red;
  return (
    <View
      style={[styles.scorePill, { borderColor: color }]}
      accessible
      accessibilityLabel={`${label.replace('*', '')} score ${safe ?? 'unknown'} out of 100`}
    >
      <Text style={{ color, fontWeight: '800', fontSize: 16 }}>{safe ?? '—'}</Text>
      <Text style={{ color: C.muted, fontSize: 9 }}>{label}</Text>
    </View>
  );
}

export function SparkBars({ data }: { data: number[] }) {
  const clean = (data ?? []).filter((v) => Number.isFinite(v));
  if (!clean.length) return null;
  const sample = clean.filter((_, i) => i % Math.ceil(clean.length / 16) === 0).slice(0, 16);
  const min = Math.min(...sample);
  const max = Math.max(...sample);
  const range = max - min || 1;
  const up = sample[sample.length - 1] >= sample[0];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 28, gap: 2 }}>
      {sample.map((v, i) => (
        <View
          key={i}
          style={{
            width: 3,
            height: 4 + ((v - min) / range) * 24,
            borderRadius: 1,
            backgroundColor: up ? C.green : C.red,
            opacity: 0.45 + (i / sample.length) * 0.55,
          }}
        />
      ))}
    </View>
  );
}

export function Loading({ label = 'Loading live data…' }: { label?: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={C.accent} size="large" />
      <Text style={styles.sub}>{label}</Text>
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Card style={{ borderColor: C.red }}>
      <Text style={{ color: C.red, fontWeight: '700', marginBottom: 6 }}>Data unavailable</Text>
      <Text style={styles.sub}>{message}</Text>
      <Pressable onPress={onRetry} style={styles.btn} accessibilityRole="button" accessibilityLabel="Retry loading data">
        <Text style={styles.btnText}>Retry</Text>
      </Pressable>
    </Card>
  );
}

export function EmptyState({ message, actionLabel, onAction }: {
  message: string; actionLabel?: string; onAction?: () => void;
}) {
  return (
    <Card>
      <Text style={styles.sub}>{message}</Text>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          style={styles.btn}
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
        >
          <Text style={styles.btnText}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

/** Selectable filter/tab chip with proper selected state for screen readers. */
export function Chip({ label, active, onPress }: {
  label: string; active: boolean; onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={{
        borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6,
        borderColor: active ? C.accent : C.border,
        backgroundColor: active ? C.cardAlt : 'transparent',
      }}
    >
      <Text style={{ color: active ? C.accent : C.muted, fontWeight: '700', fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

export function SourceLine({ source, fetchedAt, stale, error }: {
  source: string; fetchedAt: number; stale: boolean; error?: string;
}) {
  const label =
    source === 'coingecko' ? 'CoinGecko API' :
    source === 'geckoterminal' ? 'GeckoTerminal (CoinGecko onchain)' : 'Solana RPC';
  const validAt = Number.isFinite(fetchedAt) && fetchedAt > 0;
  return (
    <Text style={[styles.sub, stale && { color: C.amber }]}>
      {stale ? '⚠ Stale cache — ' : 'Live · '}{label}
      {validAt ? ` · ${new Date(fetchedAt).toLocaleTimeString()} (${timeAgo(fetchedAt)})` : ' · fetch time unknown'}
      {stale && error ? ` · ${error}` : ''}
    </Text>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  content: { padding: 16, paddingBottom: 32 },
  h1: { color: C.text, fontSize: 26, fontWeight: '800' },
  section: { color: C.text, fontSize: 17, fontWeight: '700' },
  sub: { color: C.muted, fontSize: 12, lineHeight: 17 },
  card: {
    backgroundColor: C.card,
    borderColor: C.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2, marginRight: 6, marginTop: 4 },
  badgeText: { fontSize: 9, fontWeight: '700' },
  scorePill: {
    borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4,
    alignItems: 'center', minWidth: 56,
  },
  center: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  btn: {
    backgroundColor: C.accent, borderRadius: 10, paddingVertical: 10,
    paddingHorizontal: 16, alignItems: 'center', marginTop: 10,
  },
  btnText: { color: '#04202B', fontWeight: '800' },
  btnGhost: {
    borderColor: C.border, borderWidth: 1, borderRadius: 10, paddingVertical: 10,
    paddingHorizontal: 16, alignItems: 'center', marginTop: 10,
  },
  btnGhostText: { color: C.text, fontWeight: '700' },
  input: {
    backgroundColor: C.cardAlt, borderColor: C.border, borderWidth: 1, borderRadius: 10,
    color: C.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, marginTop: 8,
  },
  mono: { color: C.muted, fontSize: 11, fontFamily: 'monospace' },
});
