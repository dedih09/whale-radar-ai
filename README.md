# Whale Radar AI

Solana whale tracker, gem scanner, and AI analyst for Android (Solana Seeker ready),
built for the **Superteam x CoinGecko Long Tail Hackathon 2026**.

Real data only. Market/onchain data comes from CoinGecko; wallet history comes from
Solana RPC. Scores and reports are transparent on-device analytics over that data and
are labeled as estimated analytics in the UI — not financial advice.

## Features

- **Radar** — SOL price, Solana-ecosystem market cap/volume, top movers with 7d
  sparklines (CoinGecko `/coins/markets?category=solana-ecosystem`), trending Solana
  DEX pools with opportunity scores.
- **Whale Tracker** — large real pool trades (configurable USD threshold) from the top
  trending pools, per-wallet accumulation/distribution signals, and watched-wallet
  history (SOL + SPL balance deltas per transaction) via Solana JSON-RPC.
- **Gem Scanner** — trending and new (≤48h) Solana pools ranked by score / volume /
  liquidity / momentum / age, liquidity filters, unusual-activity flags with stated
  formulas (volume>3×liquidity, volume spike, ±30% 1h, new <6h, buy pressure).
- **AI Analyst** — opportunity + risk scores (0–100) with full factor breakdown
  (liquidity depth, volume intensity, momentum, buy pressure, pool maturity,
  FDV vs liquidity), risk flags, and a plain-language report. Every formula is shown.
- **Wallet & Settings** — read-only Mobile Wallet Adapter connect (Android/Seeker,
  dev/production build), optional CoinGecko Demo/Analyst key in secure storage,
  configurable Solana RPC URL.

## Data sources & keys

| Data | With user key | Keyless |
|---|---|---|
| Markets | CoinGecko API (Demo: `api.coingecko.com`, Analyst/Pro: `pro-api.coingecko.com`) | CoinGecko keyless (~5 calls/min shared) |
| Onchain pools/trades | CoinGecko unified onchain API | GeckoTerminal direct API (CoinGecko's onchain product) |
| Wallet history | Solana JSON-RPC (configurable) | same |

Verified live 2026-12-05: unified onchain `trending_pools` returns **401 without a
key**, while GeckoTerminal direct trending/new/trades work keyless — hence the
fallback above. Responses are cached 60s; on error/429 the app shows labeled stale
cache instead of fabricating data.

**Key security:** the app never ships a key. Users paste their own key in
Wallet / Settings; it is stored with `expo-secure-store` on-device only. Any key
embedded in an APK (e.g. `EXPO_PUBLIC_*`) can be extracted — production should proxy
CoinGecko through a backend. See `.env.example`.

## Run

```bash
npm install
npm start            # Expo dev server (Expo Go works except MWA connect)
npm run typecheck
npm test             # unit tests: scoring, formatters, RPC parser
npm run smoke        # live API smoke test (CoinGecko/GeckoTerminal + Solana RPC)
npm run export:android
```

Android package: `ai.whaleradar.app`. EAS profiles are in `eas.json`
(development/preview APK, production AAB):

```bash
npx eas-cli@latest build --platform android --profile preview
```

Mobile Wallet Adapter needs a development/production build (native module) and an
MWA wallet on the device (Seeker Seed Vault, Phantom, Solflare…). In Expo Go the
connect button reports this clearly; manual address watch works everywhere.

## Safety

Read-only by design: no seed phrases, no private keys, no signing, no transactions.
Verify token contract addresses before trading; new pools are high risk.

## Audit & screenshots

See [AUDIT.md](AUDIT.md) for the 2026-12-05 technical audit: per-question
verdicts, bugs fixed, verification results, APK status, and web-preview
screenshots in [docs/screenshots](docs/screenshots).

## Install the APK

Latest preview APK (Android, package `ai.whaleradar.app`):
https://expo.dev/accounts/dedi09s-team/projects/whale-radar-ai/builds/1b22b204-7c29-4529-acd5-5fca09d589c0

## How Coingecko API is used

CoinGecko is the core data source. Markets (`/coins/markets?category=solana-ecosystem`)
power Radar; the unified onchain API (trending/new Solana pools, pool trades) powers
Gem Scanner, the Whale Tracker feed, and the Accumulation Radar ranking. Pool reserve,
volume windows, price-change windows, buy/sell splits, FDV/mcap, and pool age feed the
transparent on-device scoring engine. With a user-supplied Analyst key the app calls
`pro-api.coingecko.com`; keyless it falls back to GeckoTerminal direct (CoinGecko's
onchain product), source-labeled in the UI. No API key is bundled in the APK or repo:
users paste their own key in Wallet / Settings, stored on-device with expo-secure-store.
Data shown in the app is attributed to CoinGecko in the source line on each screen.

## How Solana Mobile is used

Native Android app (Expo / React Native) built for Solana Seeker. Wallet connect uses
Mobile Wallet Adapter read-only `authorize()` on `solana:mainnet` — address only, never
signing or transactions. Watched-wallet history and holdings come from Solana JSON-RPC
(configurable endpoint). Verified on device 2026-12-05: APK installed, MWA connect
working, Radar live with CoinGecko Analyst data.
