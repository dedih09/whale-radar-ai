# Hackathon submission — Whale Radar AI

**Event:** Superteam x CoinGecko Long Tail Hackathon 2026 · **Track:** Solana Seeker / mobile
**Deadlines:** complimentary CoinGecko Analyst key claim by 12 Dec 2026 23:59 UTC;
submissions close 15 Dec 2026 23:59 UTC.

## One-liner

Whale Radar AI turns CoinGecko market + onchain data into a mobile Solana
intelligence terminal: track whale trades and accumulation, scan emerging pools,
and get a transparent AI-style opportunity/risk report for any token — read-only,
on Seeker.

## Problem

Solana traders on mobile juggle a price app, a DEX explorer, and a block explorer,
and still can't answer: *who is accumulating this, is this new pool real, and what
are the risks?* Whale Radar answers all three in one dark, thumb-friendly dashboard.

## How CoinGecko is core (not decorative)

- **Markets:** `/coins/markets?category=solana-ecosystem` powers Radar (SOL price,
  ecosystem mcap/volume, top movers, 7d sparklines).
- **Onchain:** trending/new Solana pools and pool trades power Gem Scanner and the
  Whale Tracker feed. With an Analyst key the app uses CoinGecko's unified onchain
  API (`pro-api.coingecko.com`, `x-cg-pro-api-key`); keyless it falls back to
  GeckoTerminal direct (verified: unified trending returns 401 keyless).
- **Analytics inputs:** reserve, volume windows, price-change windows, tx buy/sell
  splits, FDV/mcap, and pool age feed the scoring engine directly.

## Solana integration

- Mobile Wallet Adapter read-only `authorize()` (chain `solana:mainnet`) for
  Seeker/Android wallets — address only, never signing.
- Solana JSON-RPC wallet history: signatures, parsed transactions, SOL/SPL
  balance deltas, token holdings; configurable RPC endpoint.
- Solscan/GeckoTerminal/CoinGecko deep links for verification.

## AI analyst (honest version)

A transparent on-device scoring engine — not a black-box LLM and not fabricated
output. Six weighted factors with visible formulas produce opportunity + risk
scores, risk flags, and a plain-language report. Everything derived is labeled
"estimated analytics" in-app.

## What's verified

- Live smoke test 8/8: CoinGecko categories/markets, onchain trending/new pools,
  pool trades (300 trades), Solana RPC slot/signatures/balance.
- TypeScript strict typecheck clean; 30/30 unit tests; Android Metro bundle exports;
  expo-doctor 20/20.
- EAS preview APK built (package `ai.whaleradar.app`, v1.0.0, signature verified),
  installed on device 2026-12-05; Mobile Wallet Adapter connect verified working
  on the phone.
- Complimentary CoinGecko Analyst key claimed and saved in-app as Analyst/Pro
  2026-12-05; Radar verified live on device showing CoinGecko API data.

## Roadmap before deadline

1. ~~Claim complimentary Analyst key, paste into app settings~~ — done 2026-12-05.
2. ~~EAS preview APK → install → verify MWA connect~~ — done 2026-12-05;
   record demo video (see DEMO_SCRIPT.md).
3. Publish repo, submit with demo video before 15 Dec 2026 23:59 UTC.
