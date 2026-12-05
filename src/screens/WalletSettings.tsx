import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { validateApiKey, type KeyType } from '../api/client';
import { C, Card, SectionTitle, styles } from '../components/ui';
import { connectWalletReadOnly, disconnectWallet } from '../solana/mwa';
import { DEFAULT_RPC, getSlot, getSolBalance, getTokenHoldings, type TokenHolding } from '../solana/rpc';
import { useSettings } from '../store/settings';
import { fmtNum, isValidRpcUrl, shortAddr } from '../utils/format';

export default function WalletSettings() {
  const { settings, update, removeConnectedWallet } = useSettings();
  const [keyInput, setKeyInput] = useState('');
  const [rpcInput, setRpcInput] = useState(settings.rpcUrl);
  const [msg, setMsg] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [slot, setSlot] = useState<number | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [holdings, setHoldings] = useState<TokenHolding[]>([]);
  const [rpcError, setRpcError] = useState('');

  useEffect(() => { setRpcInput(settings.rpcUrl); }, [settings.rpcUrl]);

  useEffect(() => {
    let cancelled = false; // ignore stale RPC/wallet responses
    getSlot(settings.rpcUrl)
      .then((v) => { if (!cancelled) setSlot(v); })
      .catch(() => { if (!cancelled) setSlot(null); });
    if (settings.connectedWallet) {
      getSolBalance(settings.rpcUrl, settings.connectedWallet)
        .then((v) => { if (!cancelled) setBalance(v); })
        .catch(() => { if (!cancelled) setBalance(null); });
      getTokenHoldings(settings.rpcUrl, settings.connectedWallet)
        .then((v) => { if (!cancelled) setHoldings(v); })
        .catch(() => { if (!cancelled) setHoldings([]); });
    } else {
      setBalance(null);
      setHoldings([]);
    }
    return () => { cancelled = true; };
  }, [settings.rpcUrl, settings.connectedWallet]);

  const connect = async () => {
    setConnecting(true);
    setMsg('');
    try {
      const addr = await connectWalletReadOnly();
      await update({ connectedWallet: addr });
      setMsg(`Connected (read-only): ${shortAddr(addr, 6)}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  };

  const saveKey = async (keyType: KeyType) => {
    const key = keyInput.trim();
    if (!key) {
      try {
        await update({ apiKey: '', keyType: 'none' });
        setMsg('Key cleared; using keyless mode.');
      } catch (e) {
        setMsg(`Could not clear key: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    setMsg('Validating key with CoinGecko…');
    const v = await validateApiKey(key, keyType);
    if (!v.valid) {
      // Invalid/mismatch: do not save. Inconclusive (429/network): also do
      // not save, but say plainly the key was not proven invalid.
      setMsg(v.message);
      return;
    }
    try {
      await update({ apiKey: key, keyType });
      setKeyInput('');
      setMsg(`CoinGecko ${keyType} key validated and saved to secure storage on this device.`);
    } catch (e) {
      setMsg(`Key validated but could not be saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const disconnect = async () => {
    try {
      const r = await disconnectWallet();
      await removeConnectedWallet();
      setMsg(r.message);
    } catch (e) {
      // Deauthorize failed (token kept for retry); still allow local removal.
      try {
        await removeConnectedWallet();
        setMsg(`${e instanceof Error ? e.message : String(e)} Wallet removed locally.`);
      } catch (e2) {
        setMsg(`Could not disconnect: ${e2 instanceof Error ? e2.message : String(e2)}`);
      }
    }
  };

  const saveRpc = async () => {
    const url = rpcInput.trim();
    if (!isValidRpcUrl(url)) {
      setRpcError('Enter a valid RPC URL, e.g. https://api.mainnet-beta.solana.com (HTTPS required except localhost).');
      return;
    }
    setRpcError('');
    try {
      await update({ rpcUrl: url });
      setMsg('RPC URL saved.');
    } catch (e) {
      setRpcError(`Could not save RPC URL: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const resetRpc = async () => {
    setRpcInput(DEFAULT_RPC);
    setRpcError('');
    try {
      await update({ rpcUrl: DEFAULT_RPC });
      setMsg('RPC reset to the public mainnet default.');
    } catch (e) {
      setRpcError(`Could not reset RPC URL: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // Aggregate duplicate mint rows (multiple token accounts) for unique keys.
  const holdingsByMint = [...holdings.reduce((map, h) => {
    const cur = map.get(h.mint);
    if (cur) cur.amount += Number.isFinite(h.amount) ? h.amount : 0;
    else map.set(h.mint, { ...h, amount: Number.isFinite(h.amount) ? h.amount : 0 });
    return map;
  }, new Map<string, TokenHolding>()).values()];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Wallet & Settings</Text>
      <Text style={styles.sub}>Read-only only. This app never requests seed phrases or private keys and never signs transactions.</Text>

      <SectionTitle title="Solana wallet (Mobile Wallet Adapter)" sub="Android / Seeker development or production build required. Authorization only — no signing." />
      <Card>
        {settings.connectedWallet ? (
          <>
            <Text style={styles.mono}>{settings.connectedWallet}</Text>
            <Text style={[styles.sub, { marginTop: 6 }]}>
              Balance: {balance != null ? `${fmtNum(balance)} SOL` : '…'} · {holdings.length} SPL token accounts with balance
            </Text>
            {holdingsByMint.slice(0, 8).map((h) => (
              <Text key={h.mint} style={styles.mono}>{shortAddr(h.mint, 6)} · {fmtNum(h.amount)}</Text>
            ))}
            <Pressable style={styles.btnGhost} onPress={disconnect} accessibilityRole="button" accessibilityLabel="Disconnect wallet">
              <Text style={styles.btnGhostText}>Disconnect</Text>
            </Pressable>
          </>
        ) : (
          <Pressable style={styles.btn} onPress={connect} disabled={connecting} accessibilityRole="button" accessibilityLabel="Connect wallet read-only" accessibilityState={{ disabled: connecting }}>
            <Text style={styles.btnText}>{connecting ? 'Waiting for wallet…' : 'Connect wallet (read-only)'}</Text>
          </Pressable>
        )}
      </Card>

      <SectionTitle title="CoinGecko API key" sub="Optional. Keyless mode works with ~5 calls/min shared limits. A Demo or Analyst (pro) key raises limits and unlocks unified onchain endpoints." />
      <Card>
        <Text style={styles.sub}>
          Current mode: {settings.apiKey ? `${settings.keyType} key saved` : 'keyless'}
        </Text>
        <TextInput
          style={styles.input}
          placeholder="Paste CoinGecko API key"
          placeholderTextColor={C.muted}
          value={keyInput}
          onChangeText={setKeyInput}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          accessibilityLabel="CoinGecko API key"
        />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable style={[styles.btn, { flex: 1 }]} onPress={() => saveKey('demo')} accessibilityRole="button" accessibilityLabel="Save API key as Demo">
            <Text style={styles.btnText}>Save as Demo</Text>
          </Pressable>
          <Pressable style={[styles.btn, { flex: 1 }]} onPress={() => saveKey('pro')} accessibilityRole="button" accessibilityLabel="Save API key as Analyst or Pro">
            <Text style={styles.btnText}>Save as Analyst/Pro</Text>
          </Pressable>
        </View>
        {settings.apiKey ? (
          <Pressable style={styles.btnGhost} accessibilityRole="button" accessibilityLabel="Remove API key" onPress={async () => { setKeyInput(''); try { await update({ apiKey: '', keyType: 'none' }); setMsg('Key removed from device.'); } catch (e) { setMsg(`Could not remove key: ${e instanceof Error ? e.message : String(e)}`); } }}>
            <Text style={styles.btnGhostText}>Remove key</Text>
          </Pressable>
        ) : null}
        <Text style={[styles.sub, { marginTop: 10 }]}>
          Stored in device secure storage (expo-secure-store), never committed to the repo.
          Warning: any key shipped inside an APK (e.g. EXPO_PUBLIC_*) can be extracted — production
          builds should proxy CoinGecko through a backend instead of embedding a key.
        </Text>
      </Card>

      <SectionTitle title="Solana RPC" sub={`Current slot: ${slot ?? 'unreachable'}. Public mainnet RPC is rate-limited; a dedicated RPC improves wallet history.`} />
      <Card>
        <TextInput
          style={styles.input}
          value={rpcInput}
          onChangeText={(v) => { setRpcInput(v); if (rpcError) setRpcError(''); }}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://api.mainnet-beta.solana.com"
          placeholderTextColor={C.muted}
          accessibilityLabel="Solana RPC URL"
          keyboardType="url"
        />
        {rpcError ? <Text style={{ color: C.red, fontSize: 12, marginTop: 4 }}>{rpcError}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable style={[styles.btn, { flex: 1 }]} onPress={saveRpc} accessibilityRole="button" accessibilityLabel="Save RPC URL">
            <Text style={styles.btnText}>Save RPC URL</Text>
          </Pressable>
          <Pressable style={[styles.btnGhost, { flex: 1 }]} onPress={resetRpc} accessibilityRole="button" accessibilityLabel="Reset RPC URL to default">
            <Text style={styles.btnGhostText}>Reset to default</Text>
          </Pressable>
        </View>
        <Text style={[styles.sub, { marginTop: 8 }]}>Default: {DEFAULT_RPC}</Text>
      </Card>

      {msg ? <Text style={{ color: C.accent, marginTop: 12, fontSize: 13 }}>{msg}</Text> : null}

      <SectionTitle title="About data" />
      <Card>
        <Text style={styles.sub}>
          Market data: CoinGecko API (Solana ecosystem category). Onchain pools/trades: CoinGecko
          unified onchain API with a key, otherwise GeckoTerminal (CoinGecko's onchain product)
          keyless. Wallet history: Solana JSON-RPC. Scores, accumulation signals and reports are
          estimated analytics computed on-device from that data — labeled with * — and are not
          financial advice.
        </Text>
      </Card>
    </ScrollView>
  );
}
