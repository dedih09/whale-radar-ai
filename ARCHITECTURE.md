# Architecture

Expo SDK 58 · React Native 0.88 · TypeScript (strict) · Android-first (`ai.whaleradar.app`)

```
App.tsx                  tab shell (Radar / Whales / Gems / Analyst / Wallet)
polyfill.ts              react-native-quick-crypto install (MWA requirement)
src/
  types.ts               MarketCoin, Pool, PoolTrade, WalletTx, Selection
  api/client.ts          CoinGecko markets + onchain pools/trades
                         - key modes: none / demo (x-cg-demo-api-key) /
                           pro-Analyst (x-cg-pro-api-key, pro-api base)
                         - keyless onchain falls back to GeckoTerminal direct
                         - 60s in-memory cache, stale-on-error with labeling,
                           explicit 401/429 messages
  solana/rpc.ts          plain JSON-RPC client (no web3.js dependency):
                         getSlot, getBalance, getTokenAccountsByOwner,
                         getSignaturesForAddress + getTransaction (jsonParsed)
                         parseWalletTx() = pure, unit-tested delta extractor
  solana/mwa.ts          Mobile Wallet Adapter read-only authorize()
                         chain solana:mainnet, base64 -> base58 conversion,
                         dynamic require so Expo Go fails gracefully
  analytics/scoring.ts   transparent scoring engine (pure, unit-tested):
                         analyzePool / analyzeMarketCoin / unusualFlags /
                         accumulationSignals — stated formulas, risk flags,
                         plain-language report, "estimated analytics" labeling
  store/settings.tsx     settings context; API key in expo-secure-store,
                         watchlist/wallets/threshold/RPC in AsyncStorage
  components/            dark premium UI kit + useFetch hook
                         (loading / error / empty / stale states)
  screens/               Radar, Whales, Gems, Analyst, WalletSettings
scripts/smoke.mjs        live endpoint smoke test (8 checks)
tests/unit.test.mjs      node:test over compiled pure modules (9 tests)
```

## Data flow

1. Radar/Gems fetch CoinGecko markets + onchain pools (cached, source-labeled).
2. Whales scans trades of the top-3 trending pools, filters by USD threshold,
   groups by wallet for accumulation signals; watched wallets load RPC history.
3. Selecting a coin/pool opens Analyst, which runs the on-device scoring engine
   over the already-fetched real inputs — no extra network call, no LLM.

## Trust boundaries

- Actual data (prices, reserves, trades, tx deltas) is shown as reported by
  CoinGecko/GeckoTerminal/Solana RPC with source + fetch time.
- Derived values (scores, signals, flags, reports) are marked `*` and described
  as estimated analytics with formulas visible.
- No keys in repo; user key only in device secure storage; `.env*` gitignored
  except `.env.example`. Wallet access is read-only authorization; the app never
  signs or sends transactions and never handles seed/private keys.
