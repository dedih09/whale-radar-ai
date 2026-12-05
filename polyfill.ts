// Crypto/Buffer polyfill required by Solana Mobile Wallet Adapter libs.
// Must load before any Solana import. In Expo Go the native module is
// absent, so failure here is non-fatal (MWA connect reports it clearly).
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { install } = require('react-native-quick-crypto');
  install();
} catch {
  // Expo Go / web: MWA unavailable, manual address watch still works.
}
