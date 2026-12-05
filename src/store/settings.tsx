import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ApiConfig, KeyType } from '../api/client';
import { DEFAULT_RPC } from '../solana/rpc';

export interface Settings {
  apiKey: string;
  keyType: KeyType;
  rpcUrl: string;
  whaleThresholdUsd: number;
  watchedWallets: string[];
  watchlistCoins: string[]; // CoinGecko ids
  connectedWallet: string | null; // via Mobile Wallet Adapter (read-only)
}

const DEFAULTS: Settings = {
  apiKey: '',
  keyType: 'none',
  rpcUrl: DEFAULT_RPC,
  whaleThresholdUsd: 1000,
  watchedWallets: [],
  watchlistCoins: [],
  connectedWallet: null,
};

const KEY_STORE = 'coingecko_api_key';
/** RPC URLs often embed a provider API key, so the URL lives in SecureStore. */
const RPC_STORE = 'solana_rpc_url';
const SETTINGS_STORE = 'whale_radar_settings_v1';

interface Ctx {
  settings: Settings;
  apiConfig: ApiConfig;
  /** True once persisted settings have loaded. Writes before that queue behind the load. */
  ready: boolean;
  /** Alias of `ready`. */
  loaded: boolean;
  /** Non-fatal load/migration problem, if any (defaults may be in use). */
  loadError: string | null;
  /**
   * Apply + persist a patch. Awaited: resolves only after storage writes
   * complete, and throws on failure (in-memory settings then stay unchanged)
   * so callers can show an honest save error instead of a false "saved".
   */
  update: (patch: Partial<Settings>) => Promise<void>;
  /** Persist connectedWallet=null (awaited, throws on storage failure). */
  removeConnectedWallet: () => Promise<void>;
}

const SettingsCtx = createContext<Ctx>({
  settings: DEFAULTS,
  apiConfig: { apiKey: '', keyType: 'none' },
  ready: false,
  loaded: false,
  loadError: null,
  update: async () => {},
  removeConnectedWallet: async () => {},
});

function sanitizeLoaded(parsed: Record<string, unknown>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (parsed.keyType === 'none' || parsed.keyType === 'demo' || parsed.keyType === 'pro') {
    out.keyType = parsed.keyType;
  }
  if (typeof parsed.whaleThresholdUsd === 'number' &&
      Number.isFinite(parsed.whaleThresholdUsd) && parsed.whaleThresholdUsd > 0) {
    out.whaleThresholdUsd = parsed.whaleThresholdUsd;
  }
  if (Array.isArray(parsed.watchedWallets)) {
    out.watchedWallets = parsed.watchedWallets.filter((w): w is string => typeof w === 'string');
  }
  if (Array.isArray(parsed.watchlistCoins)) {
    out.watchlistCoins = parsed.watchlistCoins.filter((c): c is string => typeof c === 'string');
  }
  if (typeof parsed.connectedWallet === 'string' || parsed.connectedWallet === null) {
    out.connectedWallet = parsed.connectedWallet;
  }
  return out;
}

/** Settings persisted to AsyncStorage: never the API key, never the RPC URL. */
function asyncPayload(settings: Settings): string {
  const { apiKey: _apiKey, rpcUrl: _rpcUrl, ...rest } = settings;
  return JSON.stringify(rest);
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const settingsRef = useRef<Settings>(DEFAULTS);
  const loadStartedRef = useRef(false);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (loadStartedRef.current) return; // load once; a re-run must not overwrite newer writes
    loadStartedRef.current = true;
    loadPromiseRef.current = (async () => {
      try {
        const [raw, key, secureRpc] = await Promise.all([
          AsyncStorage.getItem(SETTINGS_STORE),
          SecureStore.getItemAsync(KEY_STORE),
          SecureStore.getItemAsync(RPC_STORE),
        ]);
        const parsed: Record<string, unknown> = raw ? JSON.parse(raw) : {};
        const loaded: Settings = { ...DEFAULTS, ...sanitizeLoaded(parsed) };

        // API key: SecureStore is authoritative; migrate a legacy AsyncStorage copy.
        // A failed migration keeps the value in memory and leaves the legacy
        // copy in place (retry next launch) instead of losing it.
        loaded.apiKey = key ?? '';
        let needsAsyncRewrite = false;
        const migrationErrors: string[] = [];
        if (!key && typeof parsed.apiKey === 'string' && parsed.apiKey) {
          loaded.apiKey = parsed.apiKey;
          try {
            await SecureStore.setItemAsync(KEY_STORE, parsed.apiKey);
            needsAsyncRewrite = true;
          } catch (e) {
            migrationErrors.push(e instanceof Error ? e.message : String(e));
          }
        } else if ('apiKey' in parsed) {
          needsAsyncRewrite = true;
        }

        // RPC URL: SecureStore is authoritative; migrate a legacy AsyncStorage
        // copy (it may contain a provider key) and strip it from AsyncStorage.
        if (secureRpc) {
          loaded.rpcUrl = secureRpc;
          if ('rpcUrl' in parsed) needsAsyncRewrite = true;
        } else if (typeof parsed.rpcUrl === 'string' && parsed.rpcUrl && parsed.rpcUrl !== DEFAULT_RPC) {
          loaded.rpcUrl = parsed.rpcUrl;
          try {
            await SecureStore.setItemAsync(RPC_STORE, parsed.rpcUrl);
            needsAsyncRewrite = true;
          } catch (e) {
            migrationErrors.push(e instanceof Error ? e.message : String(e));
          }
        } else if ('rpcUrl' in parsed) {
          needsAsyncRewrite = true;
        }

        settingsRef.current = loaded;
        setSettings(loaded);
        if (needsAsyncRewrite) {
          try {
            await AsyncStorage.setItem(SETTINGS_STORE, asyncPayload(loaded));
          } catch (e) {
            migrationErrors.push(e instanceof Error ? e.message : String(e));
          }
        }
        if (migrationErrors.length > 0) {
          setLoadError(
            `Saved settings loaded, but moving secrets to secure storage failed (${migrationErrors[0]}). It will retry next launch.`,
          );
        }
      } catch (e) {
        // Keep defaults, but say so instead of silently pretending a load happened.
        setLoadError(
          `Could not load saved settings (${e instanceof Error ? e.message : String(e)}). Defaults are in use; saving may overwrite stored values.`,
        );
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const update = useCallback((patch: Partial<Settings>): Promise<void> => {
    const run = async () => {
      // Never write defaults over stored values: queue behind the initial load.
      if (loadPromiseRef.current) await loadPromiseRef.current;
      const next: Settings = { ...settingsRef.current, ...patch };
      if (patch.rpcUrl !== undefined && !patch.rpcUrl.trim()) next.rpcUrl = DEFAULT_RPC;

      // Persist first; only commit to state once every write succeeded.
      try {
        if (patch.apiKey !== undefined) {
          if (patch.apiKey) await SecureStore.setItemAsync(KEY_STORE, patch.apiKey);
          else await SecureStore.deleteItemAsync(KEY_STORE);
        }
        if (patch.rpcUrl !== undefined) {
          if (next.rpcUrl && next.rpcUrl !== DEFAULT_RPC) {
            await SecureStore.setItemAsync(RPC_STORE, next.rpcUrl);
          } else {
            await SecureStore.deleteItemAsync(RPC_STORE);
          }
        }
        await AsyncStorage.setItem(SETTINGS_STORE, asyncPayload(next));
      } catch (e) {
        throw new Error(
          `Failed to save settings: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      settingsRef.current = next;
      setSettings(next);
    };
    // Serialize writes so concurrent patches can't clobber each other.
    const result = writeQueueRef.current.then(run, run);
    writeQueueRef.current = result.catch(() => {});
    return result;
  }, []);

  const removeConnectedWallet = useCallback(
    () => update({ connectedWallet: null }),
    [update],
  );

  return (
    <SettingsCtx.Provider
      value={{
        settings,
        apiConfig: { apiKey: settings.apiKey, keyType: settings.keyType },
        ready,
        loaded: ready,
        loadError,
        update,
        removeConnectedWallet,
      }}
    >
      {children}
    </SettingsCtx.Provider>
  );
}

export const useSettings = () => useContext(SettingsCtx);
