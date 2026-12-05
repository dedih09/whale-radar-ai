# Whale Radar AI — Technical Audit

Audit + fix pass: 2026-12-05. Baseline commit `bcb6b35`; fixes committed on top
(see git log). Nothing here is claimed without a test, a live response, or a
file on disk. Screenshots are **web-preview** captures (phone viewport,
headless Chromium, live API data) — not Android/Seeker captures.

## Verdicts

| # | Question | Verdict | Evidence |
|---|----------|---------|----------|
| 1 | Android application actually built? | **PARTIAL** | Source + Android Hermes bundle build (`expo export --platform android`, 857 modules, 3.2 MB). No installable APK/AAB exists (see #8). |
| 2 | CoinGecko Analyst API works with real data? | **UNVERIFIED** | No Analyst key available. Keyless markets = HTTP 200 live (50 Solana-ecosystem coins). Unified onchain keyless = 401, so keyless mode falls back to GeckoTerminal (source-labeled in UI). With-key path, key validation, and 401/403 fallback are implemented + unit-tested with mocks, never against a real key. |
| 3 | Solana wallet integration functional? | **UNVERIFIED on device** | MWA read-only `authorize()` + `deauthorize()` code follows protocol v3.0.2 types; friendly error mapping; `solana-wallet` queries intent in manifest. Never run on Seeker/emulator. Manual address watch is fully functional via RPC. |
| 4 | Whale Tracker retrieves real on-chain transactions? | **PASS** | Live pool trades (300/pool, real wallets/hashes/timestamps), accumulation math unit-tested, wallet history via Solana RPC signatures + parsed txs. Public RPC verified accepting `maxSupportedTransactionVersion: 1` (returned a real version-1 tx). |
| 5 | AI Analyst actually analyzes market data? | **PASS (estimated analytics)** | Transparent on-device scoring over live inputs, factor breakdown + formulas shown, verdict caps by risk/flags/stablecoin/dump/churn. Not an LLM, not financial advice; labeled as estimated analytics everywhere. |
| 6 | All buttons/features functional? | **PARTIAL** | Every control is wired (tabs, filters, sorts, watchlist, picker, refresh, retry, save/validate key, RPC save/reset, watch/remove wallet, external links with error handling, accessibility roles/labels). Verified by typecheck, unit tests, and web-preview interaction (tab deep links, Analyst picker click → live SOL report). Not device-tested; MWA connect button cannot succeed in web/Expo Go. |
| 7 | Can it run on Solana Seeker? | **UNVERIFIED** | Config compatible: package `ai.whaleradar.app`, minSdk 24, arm64, MWA + queries intent, safe-area insets, portrait. No device/emulator run, no APK to install yet. |
| 8 | Working Android APK generated? | **FAIL — blocked** | Toolchain fully installed under `~/workspace/tools` (JDK 17, SDK platform 37, build-tools 37.0.0, NDK 27.1.12297006, CMake 3.30.5, Gradle 9.4.1). Build dies before compiling: this environment's network guard blocks **all TCP from Java processes, including loopback**, so the Gradle daemon cannot start (`Could not dispatch a message to the daemon`, reproduced 2026-12-05). Fix: Muse settings → Permissions → Direct network protocols → `other_tcp` Deny→Ask, then run the documented command in `~/workspace/tools/whale-radar-toolchain.md`. Alternative: EAS cloud build (needs Expo account). |

## Completed features

- Radar: SOL price, ecosystem mcap/volume, top movers + sparklines, watchlist
  view/filter, trending pools with scores, source + age labeling, stale cache.
- Whale Tracker: partial-result-tolerant feed (per-pool try/catch, stagger,
  Retry-After backoff, partial banner), accumulation grouped by token mint,
  watched-wallet RPC history (SOL + SPL + Token-2022, per-tx fetch errors
  labeled, v1 transactions supported).
- Gem Scanner: trending/new (≤48h client-filtered), lazy tab fetch, sorts,
  liquidity filters, unusual-activity flags (incl. dump + volume-churn).
- AI Analyst: picker, refresh, generated/source timestamps, empty-state
  navigation, verdict caps (risk/flags/stablecoin/dump), negative factors,
  NaN/Infinity guards.
- Wallet/Settings: MWA connect/disconnect (deauthorize), API-key validation
  before save (invalid vs inconclusive vs demo/pro mismatch), RPC URL in
  SecureStore with validation + reset, settings load-race fixed, awaited
  writes with honest errors, cache keys hashed (never raw key).
- Android hardening: backup disabled, excess permissions removed
  (storage/system-alert/vibrate), `solana-wallet` queries intent — verified
  in generated manifest after prebuild.
- Web preview: react-native-web + polyfill split, `?tab=` deep links,
  screenshot script (`npm run screenshots`).

## Incomplete / unverified

- Analyst-key live path (needs user key; claim by 12 Dec 23:59 UTC).
- MWA connect/deauthorize on Seeker (needs APK + device).
- APK/AAB (network guard, see #8; or EAS account).
- No lint setup in repo (no eslint config); typecheck is the static gate.
- Keyless rate limits (~5 calls/min shared IP) can throttle heavy use;
  cache + stale labeling mitigate.

## Bugs found and fixed in this pass

HIGH: wallet history rejected v1 txs and hid fetch failures as empty rows;
whale feed blanked entirely if one pool failed/429'd.
MEDIUM: inverted risk-pill colors; verdict could be Constructive at risk 100
and Strong for stablecoins; accumulation grouped by symbol (impostor tokens
merged); unvalidated API key saved blindly; no fallback when unified onchain
401s with a key; settings load race could overwrite stored values; save
errors swallowed; raw API key inside cache keys; Token-2022 holdings missing;
RPC URL (may embed a key) in plain AsyncStorage with backup enabled; MWA
disconnect never deauthorized; connected-wallet removal not persisted.
LOW: no watchlist view; Analyst had no picker/refresh/timestamps; duplicate
React keys; stale fetch responses could overwrite newer ones; Gems fetched
both tabs; new pools not age-filtered client-side; NaN-unsafe sorts; weak
address validation (now exact 32-byte base58); unencoded external-link ids
and uncaught openURL; excess Android permissions; missing accessibility
labels; hardcoded safe-area padding; report spacing; NaN/Infinity in scoring;
negative factors rendered as positive; Radar sparkline overlapped mcap text
(found in screenshots, fixed + recaptured).

## Verification results (2026-12-05, after fixes)

- `npx tsc --noEmit` — clean.
- `npm test` — **30/30 pass** (scoring caps/stablecoin/dump/churn/mint
  grouping/NaN guards; tx version + error entries; partial feed; Retry-After;
  key-validation classification/mismatch; cache-hash secrecy; address
  validation; Token-2022 parsing).
- `npm run smoke` — **8/8 live** (CoinGecko categories/markets, onchain
  trending/new pools, pool trades, Solana RPC slot/signatures/balance).
- `npx expo-doctor` — **20/20**.
- `expo export --platform android` — bundle OK (3.2 MB Hermes).
- `expo export --platform web` — OK; screenshots captured + visually
  inspected (live data; one layout bug found and fixed).
- Secret audit — no `.env`, no keys/private keys in repo.

## Screenshots (web preview, live data, 412×915)

- [Radar](docs/screenshots/radar-web-preview.png)
- [Whales](docs/screenshots/whales-web-preview.png)
- [Gems](docs/screenshots/gems-web-preview.png)
- [Analyst](docs/screenshots/analyst-web-preview.png)
- [Wallet](docs/screenshots/wallet-web-preview.png)

## Next steps

1. User: claim CoinGecko Analyst key by 12 Dec 23:59 UTC; enter in app
   (Wallet → Save as Analyst/Pro) — validation will confirm it live.
2. User: allow `other_tcp` (Ask) in Muse permissions **or** provide
   Expo/EAS account → build preview APK → install on Seeker → verify MWA.
3. Push to GitHub, record ≤3-min demo, submit by 15 Dec 23:59 UTC.
