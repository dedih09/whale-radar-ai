import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { fetchWhaleFeed } from '../api/client';
import { accumulationSignals } from '../analytics/scoring';
import {
  Badge, C, Card, Chip, EmptyState, ErrorState, Loading, SectionTitle, SourceLine, openExternal, styles,
} from '../components/ui';
import { useFetch } from '../components/useFetch';
import { getSolBalance, getWalletHistory } from '../solana/rpc';
import { useSettings } from '../store/settings';
import type { FetchResult, PoolTrade, WalletTx } from '../types';
import { dedupeBy, finiteOr, fmtNum, fmtUsd, isSolanaAddress, shortAddr, timeAgo } from '../utils/format';

const THRESHOLDS = [250, 1000, 5000, 25000];

function errDetail(err: unknown): string {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err).slice(0, 160);
  } catch {
    return String(err);
  }
}

export default function Whales() {
  const { apiConfig, settings, update } = useSettings();
  const threshold = settings.whaleThresholdUsd;
  const [linkError, setLinkError] = useState('');

  const whaleFeed = useFetch<PoolTrade[]>(
    // Partial-result tolerant: per-pool failures keep already-fetched
    // trades and are labeled via result.partial / partialErrors.
    (force) => fetchWhaleFeed(apiConfig, force),
    [apiConfig.apiKey, apiConfig.keyType],
  );

  const trades = whaleFeed.result?.data ?? [];
  const whaleTrades = trades.filter((t) => finiteOr(t.volumeUsd, 0) >= threshold).slice(0, 30);
  const signals = accumulationSignals(trades, threshold).slice(0, 10);
  const feedResult = whaleFeed.result;
  const isPartial = Boolean(feedResult?.partial || feedResult?.partialErrors?.length);

  const [addrInput, setAddrInput] = useState('');
  const [addrError, setAddrError] = useState('');
  const [history, setHistory] = useState<Record<string, { balance: number | null; txs: WalletTx[]; error?: string }>>({});
  const [histLoading, setHistLoading] = useState<string | null>(null);
  const [histError, setHistError] = useState('');
  const histSeq = useRef<Record<string, number>>({});

  const loadHistory = useCallback(async (addr: string) => {
    const seq = (histSeq.current[addr] ?? 0) + 1;
    histSeq.current[addr] = seq;
    setHistLoading(addr);
    setHistError('');
    const [bal, hist] = await Promise.allSettled([
      getSolBalance(settings.rpcUrl, addr),
      getWalletHistory(settings.rpcUrl, addr, 12),
    ]);
    if (histSeq.current[addr] !== seq) return; // a newer load for this wallet owns state
    const errors: string[] = [];
    if (bal.status === 'rejected') errors.push(`Balance: ${bal.reason instanceof Error ? bal.reason.message : String(bal.reason)}`);
    if (hist.status === 'rejected') errors.push(`History: ${hist.reason instanceof Error ? hist.reason.message : String(hist.reason)}`);
    setHistory((h) => ({
      ...h,
      [addr]: {
        balance: bal.status === 'fulfilled' ? bal.value : h[addr]?.balance ?? null,
        txs: hist.status === 'fulfilled' ? hist.value : h[addr]?.txs ?? [],
        error: errors.length ? errors.join(' · ') : undefined,
      },
    }));
    if (errors.length) setHistError(errors.join(' · '));
    setHistLoading((cur) => (cur === addr ? null : cur));
  }, [settings.rpcUrl]);

  useEffect(() => {
    if (settings.connectedWallet && !settings.watchedWallets.includes(settings.connectedWallet)) {
      update({ watchedWallets: [settings.connectedWallet, ...settings.watchedWallets] }).catch((e) => setHistError(`Could not save wallet: ${e instanceof Error ? e.message : String(e)}`));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.connectedWallet]);

  const addWallet = () => {
    const a = addrInput.trim();
    if (!isSolanaAddress(a)) {
      setAddrError('Not a valid Solana address (base58, 32–44 chars).');
      return;
    }
    setAddrError('');
    setAddrInput('');
    if (!settings.watchedWallets.includes(a)) {
      update({ watchedWallets: [a, ...settings.watchedWallets] }).catch((e) => setAddrError(`Could not save wallet: ${e instanceof Error ? e.message : String(e)}`));
    }
    loadHistory(a);
  };

  const watchedWallets = [...new Set(settings.watchedWallets)];

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={whaleFeed.refreshing} onRefresh={() => { whaleFeed.refresh(); }} tintColor={C.accent} />}
    >
      <Text style={styles.h1}>Whale Tracker</Text>
      <Text style={styles.sub}>
        Large real trades from the top trending Solana pools (CoinGecko onchain / GeckoTerminal).
        Wallet history below is actual on-chain data from Solana RPC.
      </Text>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        {THRESHOLDS.map((t) => (
          <Chip
            key={t}
            label={`≥ ${fmtUsd(t)}`}
            active={threshold === t}
            onPress={() => { update({ whaleThresholdUsd: t }).catch(() => {}); }}
          />
        ))}
      </View>

      {isPartial && feedResult ? (
        <Card style={{ borderColor: C.amber, marginTop: 12 }}>
          <Text style={{ color: C.amber, fontWeight: '700' }}>
            ⚠ Partial data
            {feedResult.failedCount != null && feedResult.totalCount != null
              ? ` — ${feedResult.totalCount - feedResult.failedCount} of ${feedResult.totalCount} pools loaded`
              : ''}
          </Text>
          {(feedResult.partialErrors ?? []).map((e, i) => (
            <Text key={`${i}-${e}`} style={styles.sub}>{e}</Text>
          ))}
          <Text style={styles.sub}>Signals and large trades below cover only the pools that loaded.</Text>
        </Card>
      ) : null}
      {linkError ? <Text style={{ color: C.red, fontSize: 12, marginTop: 8 }}>{linkError}</Text> : null}

      <SectionTitle
        title="Accumulation Radar*"
        sub="*Estimated analytics, ranked by pattern score (net size, repeat buys, buy/sell count ratio, share of scanned volume, recency). A pattern in scanned trades — not a price prediction."
      />
      {signals.length === 0 && !whaleFeed.loading ? (
        <EmptyState message={`No wallet netted ≥ ${fmtUsd(threshold)} in scanned trades. Lower the threshold or pull to refresh.`} />
      ) : null}
      {signals.map((s, i) => (
        <Card key={`${s.wallet}|${s.mint ?? s.poolAddress}|${s.baseSymbol}`}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.mono}>#{i + 1} · {shortAddr(s.wallet, 6)}</Text>
              <Text style={styles.sub}>
                {s.baseSymbol}
                {s.mint ? ` · mint ${shortAddr(s.mint, 6)}` : s.poolAddress ? ` · pool ${shortAddr(s.poolAddress, 6)}` : ''}
                {' '}· {s.buyCount} buys / {s.sellCount} sells · {s.shareOfScannedVolumePct.toFixed(1)}% of scanned volume
              </Text>
            </View>
            <Badge
              label={`${s.direction === 'accumulating' ? 'ACCUMULATING +' : 'DISTRIBUTING '}${fmtUsd(s.netUsd)} · ${s.score}/100`}
              color={s.direction === 'accumulating' ? C.green : C.red}
            />
          </View>
          <Text style={[styles.sub, { marginTop: 6 }]}>{s.why}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Watch wallet ${shortAddr(s.wallet, 6)}`}
            onPress={() => { if (!settings.watchedWallets.includes(s.wallet)) update({ watchedWallets: [s.wallet, ...settings.watchedWallets] }).catch(() => {}); loadHistory(s.wallet); }}
          >
            <Text style={{ color: C.accent, fontSize: 12, marginTop: 6 }}>Watch this wallet ↓</Text>
          </Pressable>
        </Card>
      ))}

      <SectionTitle title={`Large trades ≥ ${fmtUsd(threshold)}`} sub="Actual pool trades reported by the onchain data source." />
      {whaleFeed.loading && !whaleFeed.result ? <Loading label="Scanning pool trades…" /> : null}
      {whaleFeed.error && !whaleFeed.result ? <ErrorState message={whaleFeed.error} onRetry={whaleFeed.refresh} /> : null}
      {whaleTrades.length === 0 && !whaleFeed.loading && whaleFeed.result ? (
        <EmptyState message={`No trades ≥ ${fmtUsd(threshold)} in the scanned pools right now (largest scanned: ${fmtUsd(trades[0]?.volumeUsd)}).`} />
      ) : null}
      {whaleTrades.map((t, i) => (
        <Pressable
          key={`${t.txHash}|${t.poolAddress}|${t.wallet}|${i}`}
          accessibilityRole="button"
          accessibilityLabel={`Open ${t.kind} ${t.baseSymbol} transaction on Solscan`}
          onPress={() => openExternal(`https://solscan.io/tx/${encodeURIComponent(t.txHash)}`, setLinkError)}
        >
          <Card>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: C.text, fontWeight: '700' }}>
                  {t.kind.toUpperCase()} {t.baseSymbol} · {fmtUsd(t.volumeUsd)}
                </Text>
                <Text style={styles.mono}>{shortAddr(t.wallet, 6)} · {t.poolName} · {timeAgo(t.blockTimestamp)}</Text>
                {t.isAnomalous ? <Badge label="ANOMALOUS (source flag)" color={C.amber} /> : null}
              </View>
              <Text style={{ color: t.kind === 'buy' ? C.green : C.red, fontSize: 18 }}>
                {t.kind === 'buy' ? '▲' : '▼'}
              </Text>
            </View>
          </Card>
        </Pressable>
      ))}
      {whaleFeed.result ? <SourceLine {...whaleFeed.result} /> : null}

      <SectionTitle title="Watched wallets" sub="Read-only on-chain history via Solana RPC. Never enter a seed phrase or private key — address only." />
      <TextInput
        style={styles.input}
        placeholder="Paste Solana wallet address"
        placeholderTextColor={C.muted}
        value={addrInput}
        onChangeText={setAddrInput}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel="Solana wallet address to watch"
      />
      {addrError ? <Text style={{ color: C.red, fontSize: 12, marginTop: 4 }}>{addrError}</Text> : null}
      <Pressable style={styles.btn} onPress={addWallet} accessibilityRole="button" accessibilityLabel="Watch wallet">
        <Text style={styles.btnText}>Watch wallet</Text>
      </Pressable>
      {histError ? <Text style={{ color: C.red, fontSize: 12, marginTop: 8 }}>{histError}</Text> : null}

      {watchedWallets.length === 0 ? (
        <EmptyState message="No wallets watched yet. Add an address above, connect via Mobile Wallet Adapter in Wallet tab, or tap “Watch this wallet” on a signal." />
      ) : null}
      {watchedWallets.map((addr) => {
        const h = history[addr];
        return (
          <Card key={addr}>
            <View style={styles.row}>
              <Text style={[styles.mono, { flex: 1 }]}>{shortAddr(addr, 8)}</Text>
              {h?.balance != null ? <Text style={{ color: C.text, fontWeight: '700' }}>{fmtNum(h.balance)} SOL</Text> : null}
            </View>
            {h?.error ? <Text style={{ color: C.amber, fontSize: 12, marginTop: 4 }}>⚠ {h.error}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 14, marginTop: 6 }}>
              <Pressable
                onPress={() => loadHistory(addr)}
                accessibilityRole="button"
                accessibilityLabel={`Load history for ${shortAddr(addr, 6)}`}
              >
                <Text style={{ color: C.accent, fontSize: 12 }}>{histLoading === addr ? 'Loading…' : 'Load history'}</Text>
              </Pressable>
              <Pressable
                onPress={() => openExternal(`https://solscan.io/account/${encodeURIComponent(addr)}`, setLinkError)}
                accessibilityRole="button"
                accessibilityLabel={`Open ${shortAddr(addr, 6)} on Solscan`}
              >
                <Text style={{ color: C.accent, fontSize: 12 }}>Solscan ↗</Text>
              </Pressable>
              <Pressable
                onPress={() => { update({ watchedWallets: settings.watchedWallets.filter((w) => w !== addr) }).catch((e) => setHistError(`Could not remove wallet: ${e instanceof Error ? e.message : String(e)}`)); }}
                accessibilityRole="button"
                accessibilityLabel={`Remove watched wallet ${shortAddr(addr, 6)}`}
              >
                <Text style={{ color: C.red, fontSize: 12 }}>Remove</Text>
              </Pressable>
            </View>
            {h?.txs.map((tx, txIndex) => {
              // fetchError = this entry could not be loaded from RPC;
              // err = the transaction itself failed on-chain.
              const fetchError = (tx as WalletTx & { fetchError?: string }).fetchError;
              return (
                <View key={`${tx.signature}-${txIndex}`} style={{ marginTop: 8, borderTopColor: C.border, borderTopWidth: 1, paddingTop: 6 }}>
                  <Text style={styles.mono}>
                    {shortAddr(tx.signature, 6)} · slot {tx.slot}
                    {tx.blockTime ? ` · ${timeAgo(tx.blockTime * 1000)}` : ''}
                    {tx.err ? ' · FAILED' : ''}
                  </Text>
                  {fetchError ? (
                    <Text style={{ color: C.amber, fontSize: 12 }}>⚠ History unavailable for this tx: {fetchError}</Text>
                  ) : null}
                  {tx.err ? (
                    <Text style={{ color: C.red, fontSize: 12 }}>On-chain error: {errDetail(tx.err)}</Text>
                  ) : null}
                  {tx.solDelta != null && tx.solDelta !== 0 && Number.isFinite(tx.solDelta) ? (
                    <Text style={{ color: tx.solDelta > 0 ? C.green : C.red, fontSize: 12 }}>
                      {tx.solDelta > 0 ? '+' : ''}{tx.solDelta.toFixed(6)} SOL
                    </Text>
                  ) : null}
                  {tx.tokenDeltas.map((d, di) => (
                    <Text key={`${d.mint}-${di}`} style={{ color: d.delta > 0 ? C.green : C.red, fontSize: 12 }}>
                      {d.delta > 0 ? '+' : ''}{fmtNum(d.delta)} · {shortAddr(d.mint, 6)}
                    </Text>
                  ))}
                </View>
              );
            })}
          </Card>
        );
      })}
    </ScrollView>
  );
}
