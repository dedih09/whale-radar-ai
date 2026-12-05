import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { C } from './src/components/ui';
import Analyst from './src/screens/Analyst';
import Gems from './src/screens/Gems';
import Radar from './src/screens/Radar';
import WalletSettings from './src/screens/WalletSettings';
import Whales from './src/screens/Whales';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { SettingsProvider } from './src/store/settings';
import type { Selection } from './src/types';

type Tab = 'radar' | 'whales' | 'gems' | 'analyst' | 'wallet';

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'radar', label: 'Radar', icon: '◎' },
  { key: 'whales', label: 'Whales', icon: '🐋' },
  { key: 'gems', label: 'Gems', icon: '◆' },
  { key: 'analyst', label: 'Analyst', icon: '✦' },
  { key: 'wallet', label: 'Wallet', icon: '⬡' },
];

function Shell() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>(() => {
    // Web preview deep link (also used for screenshots): ?tab=gems etc.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && TABS.some((x) => x.key === t)) return t as Tab;
    }
    return 'radar';
  });
  const [selection, setSelection] = useState<Selection | null>(null);

  const selectAndAnalyze = (s: Selection) => {
    setSelection(s);
    setTab('analyst');
  };

  return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <StatusBar style="light" />
        <View style={{ flex: 1 }}>
          {tab === 'radar' && <Radar onSelect={selectAndAnalyze} />}
          {tab === 'whales' && <Whales />}
          {tab === 'gems' && <Gems onSelect={selectAndAnalyze} />}
          {tab === 'analyst' && (
          <Analyst selection={selection} onSelect={selectAndAnalyze} onOpenGems={() => setTab('gems')} />
        )}
          {tab === 'wallet' && <WalletSettings />}
        </View>
        <View style={[styles.tabBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          {TABS.map((t) => (
            <Pressable
            key={t.key}
            style={styles.tab}
            onPress={() => setTab(t.key)}
            accessibilityRole="tab"
            accessibilityLabel={`${t.label} tab`}
            accessibilityState={{ selected: tab === t.key }}
          >
              <Text style={{ fontSize: 18, color: tab === t.key ? C.accent : C.muted }}>{t.icon}</Text>
              <Text style={{ fontSize: 11, fontWeight: '700', color: tab === t.key ? C.accent : C.muted }}>
                {t.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <SettingsProvider>
        <Shell />
      </SettingsProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#0A1220',
    borderTopColor: C.border,
    borderTopWidth: 1,
    paddingTop: 8,
  },
  tab: { flex: 1, alignItems: 'center', gap: 2, minHeight: 44, justifyContent: 'center' },
});
